/**
 * 🏎️ QueryRay High-Resolution Benchmark Arena & Zero-Downtime Migration Generator
 *  - Đo tốc độ mili-giây độ phân giải nano (process.hrtime.bigint) Trước vs. Sau Index
 *  - Hỗ trợ kiểm thử giả lập (tự động hoàn tác Index thử nghiệm) hoặc Áp dụng thật
 *  - Xuất file Migration chuẩn Production không khóa bảng cho PostgreSQL, MySQL 8.0 & SQLite
 */

'use strict';

const { runExplainQueryPlan, stripSqlComments } = require('./sql-doctor');

function measureQueryExecution(db, sql, iterations = 3) {
  const clean = stripSqlComments(sql).replace(/;+\s*$/, '');
  const stmt = db.prepare(clean);

  const samplesMs = [];
  let rows = [];

  for (let i = 0; i < iterations; i++) {
    const t0 = process.hrtime.bigint();
    const res = stmt.all();
    const t1 = process.hrtime.bigint();
    const ms = Number(t1 - t0) / 1e6;
    samplesMs.push(ms);
    if (i === 0) rows = res;
  }

  samplesMs.sort((a, b) => a - b);
  const medianMs = samplesMs[Math.floor(samplesMs.length / 2)];
  return {
    medianMs: Math.round(medianMs * 1000) / 1000,
    minMs: Math.round(samplesMs[0] * 1000) / 1000,
    maxMs: Math.round(samplesMs[samplesMs.length - 1] * 1000) / 1000,
    rowCount: rows.length,
    sampleRows: rows.slice(0, 25),
    columns: rows.length > 0 ? Object.keys(rows[0]) : []
  };
}

function extractCreatedIndexNames(indexDdl) {
  const names = [];
  const regex = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_"]+)/gi;
  let m;
  while ((m = regex.exec(String(indexDdl || ''))) !== null) {
    names.push(m[1].replace(/"/g, ''));
  }
  return names;
}

function getSqliteFileSizePages(db) {
  try {
    const pc = db.prepare('PRAGMA page_count').get();
    const ps = db.prepare('PRAGMA page_size').get();
    const count = Number(pc?.page_count || 0);
    const size = Number(ps?.page_size || 4096);
    return count * size;
  } catch (_) {
    return 0;
  }
}

function runHypotheticalBenchmark(db, {
  originalSql,
  optimizedSql = null,
  indexDdl = '',
  keepIndexApplied = false,
  iterations = 3
}) {
  const targetAfterSql = (optimizedSql && optimizedSql.trim()) ? optimizedSql : originalSql;
  const createdIdxNames = extractCreatedIndexNames(indexDdl);

  // 1. Đo Baseline (Trước khi tối ưu)
  const planBefore = runExplainQueryPlan(db, originalSql);
  const benchBefore = measureQueryExecution(db, originalSql, iterations);
  const bytesBefore = getSqliteFileSizePages(db);

  // 2. Tạo Index thử nghiệm & chạy ANALYZE
  let indexBuildMs = 0;
  let planAfter = null;
  let benchAfter = null;
  let indexFootprintBytes = 0;

  try {
    if (indexDdl && indexDdl.trim()) {
      const b0 = process.hrtime.bigint();
      db.exec(indexDdl);
      db.exec('ANALYZE;');
      const b1 = process.hrtime.bigint();
      indexBuildMs = Math.round((Number(b1 - b0) / 1e6) * 100) / 100;
    }

    const bytesAfter = getSqliteFileSizePages(db);
    indexFootprintBytes = Math.max(0, bytesAfter - bytesBefore);

    // 3. Đo sau khi có Index + SQL đã viết lại (nếu có)
    planAfter = runExplainQueryPlan(db, targetAfterSql);
    benchAfter = measureQueryExecution(db, targetAfterSql, iterations);
  } finally {
    // Nếu chỉ giả lập What-If (không chọn giữ lại), gỡ sạch các Index vừa thử để Lab giữ nguyên trạng thái gốc!
    if (!keepIndexApplied && createdIdxNames.length > 0) {
      for (const ixName of createdIdxNames) {
        try {
          db.exec(`DROP INDEX IF EXISTS "${ixName}";`);
        } catch (_) {}
      }
    }
  }

  const speedupFactor =
    benchAfter.medianMs > 0
      ? Math.round((benchBefore.medianMs / benchAfter.medianMs) * 100) / 100
      : 1;
  const latencySavedPct =
    benchBefore.medianMs > 0
      ? Math.round(((benchBefore.medianMs - benchAfter.medianMs) / benchBefore.medianMs) * 1000) / 10
      : 0;

  return {
    keepIndexApplied,
    createdIndexNames: createdIdxNames,
    indexBuildMs,
    indexFootprintKb: Math.round((indexFootprintBytes / 1024) * 10) / 10,
    speedupFactor,
    latencySavedPct,
    rowCountParity: benchBefore.rowCount === benchAfter.rowCount,
    before: {
      sql: originalSql,
      ...benchBefore,
      plan: planBefore
    },
    after: {
      sql: targetAfterSql,
      ...benchAfter,
      plan: planAfter
    }
  };
}

// ============================================================================
// 2. TRÌNH SINH FILE ZERO-DOWNTIME MIGRATION & ROLLBACK (3 HỆ QUẢN TRỊ)
// ============================================================================

function parseSingleCreateIndex(stmt) {
  const m = stmt.match(
    /CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+ON\s+([a-zA-Z0-9_]+)\s*\(([^)]+)\)/i
  );
  if (!m) return null;
  return {
    unique: Boolean(m[1]),
    indexName: m[2],
    tableName: m[3],
    columnsExpr: m[4].trim()
  };
}

function generateZeroDowntimeMigration(indexDdlList = [], dialect = 'postgres', note = '') {
  const rawStatements = (Array.isArray(indexDdlList) ? indexDdlList.join('\n') : String(indexDdlList || ''))
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  const parsedItems = rawStatements.map(parseSingleCreateIndex).filter(Boolean);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  if (dialect === 'postgres') {
    const upLines = [
      `-- ============================================================================`,
      `-- 🛡️ PostgreSQL Zero-Downtime Migration (${stamp})`,
      `-- Ghi chú: ${note || 'Tối ưu Index từ QueryRay Doctor'}`,
      `-- QUAN TRỌNG: Tắt Transaction tự động trong Flyway/Liquibase/Prisma vì CONCURRENTLY không chạy trong BEGIN...COMMIT`,
      `-- ============================================================================`,
      `-- migrate:up (disable_ddl_transaction)`,
      `SET lock_timeout = '3s';`,
      `SET statement_timeout = '15min';`,
      ``
    ];
    for (const p of parsedItems) {
      upLines.push(
        `CREATE ${p.unique ? 'UNIQUE ' : ''}INDEX CONCURRENTLY IF NOT EXISTS ${p.indexName}`,
        `  ON ${p.tableName} (${p.columnsExpr});`
      );
      upLines.push(`ANALYZE ${p.tableName};`, ``);
    }

    const downLines = [
      `-- ============================================================================`,
      `-- ↩️ Rollback / Down Migration (Không khóa bảng)`,
      `-- ============================================================================`,
      `-- migrate:down`
    ];
    for (const p of [...parsedItems].reverse()) {
      downLines.push(`DROP INDEX CONCURRENTLY IF EXISTS ${p.indexName};`);
    }

    return {
      dialect: 'PostgreSQL 14+',
      fileName: `${stamp}_optimize_indexes.postgres.sql`,
      upSql: upLines.join('\n'),
      downSql: downLines.join('\n'),
      combinedSql: `${upLines.join('\n')}\n${downLines.join('\n')}\n`
    };
  }

  if (dialect === 'mysql') {
    const upLines = [
      `-- ============================================================================`,
      `-- 🛡️ MySQL 8.0 Online DDL Migration (${stamp})`,
      `-- Sử dụng ALGORITHM=INPLACE, LOCK=NONE để cho phép Đọc/Ghi bình thường trong lúc đánh Index`,
      `-- ============================================================================`,
      ``
    ];
    const downLines = [`-- ↩️ Rollback / Down Migration`];

    for (const p of parsedItems) {
      upLines.push(
        `ALTER TABLE ${p.tableName}`,
        `  ADD ${p.unique ? 'UNIQUE ' : ''}INDEX ${p.indexName} (${p.columnsExpr}),`,
        `  ALGORITHM=INPLACE, LOCK=NONE;`,
        `ANALYZE TABLE ${p.tableName};`,
        ``
      );
      downLines.push(
        `ALTER TABLE ${p.tableName} DROP INDEX ${p.indexName}, ALGORITHM=INPLACE, LOCK=NONE;`
      );
    }

    return {
      dialect: 'MySQL 8.0+ (InnoDB Online DDL)',
      fileName: `${stamp}_optimize_indexes.mysql.sql`,
      upSql: upLines.join('\n'),
      downSql: downLines.join('\n'),
      combinedSql: `${upLines.join('\n')}\n${downLines.join('\n')}\n`
    };
  }

  // Mặc định: SQLite WAL
  const upLines = [
    `-- ============================================================================`,
    `-- 🛡️ SQLite WAL Migration (${stamp})`,
    `-- ============================================================================`,
    `PRAGMA journal_mode = WAL;`,
    `PRAGMA busy_timeout = 5000;`,
    ``
  ];
  const downLines = [`-- ↩️ Rollback / Down Migration`];

  for (const p of parsedItems) {
    upLines.push(
      `CREATE ${p.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${p.indexName} ON ${p.tableName}(${p.columnsExpr});`
    );
    downLines.push(`DROP INDEX IF EXISTS ${p.indexName};`);
  }
  upLines.push(`ANALYZE;`, ``);

  return {
    dialect: 'SQLite 3 (WAL Mode)',
    fileName: `${stamp}_optimize_indexes.sqlite.sql`,
    upSql: upLines.join('\n'),
    downSql: downLines.join('\n'),
    combinedSql: `${upLines.join('\n')}\n${downLines.join('\n')}\n`
  };
}

module.exports = {
  measureQueryExecution,
  runHypotheticalBenchmark,
  generateZeroDowntimeMigration,
  extractCreatedIndexNames
};
