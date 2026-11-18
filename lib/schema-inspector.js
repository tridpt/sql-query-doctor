/**
 * 🕸️ QueryRay Schema Inspector, ER Graph Builder & 4-Axis Schema Auditor
 */

'use strict';

const PII_REGEX = /^(cccd|cmnd|ssn|passport|phone|sdt|mobile|email|account_number|stk|card_number|salary|luong|password|secret|token)/i;

function quoteIdent(name) {
  return `"${String(name || '').replace(/"/g, '""')}"`;
}

function inspectDatabaseSchema(db) {
  const tableRows = db
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name ASC`
    )
    .all();

  const tables = [];
  const edges = [];
  let totalRows = 0;

  tableRows.forEach((tRow, idx) => {
    const tName = tRow.name;
    const colsRaw = db.prepare(`PRAGMA table_info(${quoteIdent(tName)})`).all();
    const fksRaw = db.prepare(`PRAGMA foreign_key_list(${quoteIdent(tName)})`).all();
    const idxListRaw = db.prepare(`PRAGMA index_list(${quoteIdent(tName)})`).all();

    let rowCount = 0;
    try {
      const cnt = db.prepare(`SELECT COUNT(*) AS c FROM ${quoteIdent(tName)}`).get();
      rowCount = Number(cnt?.c || 0);
    } catch (_) {}
    totalRows += rowCount;

    const indexes = idxListRaw.map((ix) => {
      const info = db.prepare(`PRAGMA index_info(${quoteIdent(ix.name)})`).all();
      const sqlRow = db
        .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`)
        .get(ix.name);
      return {
        name: ix.name,
        unique: Boolean(ix.unique),
        origin: ix.origin, // 'c' = CREATE INDEX, 'u' = UNIQUE, 'pk' = PRIMARY KEY
        partial: Boolean(ix.partial),
        columns: info.sort((a, b) => a.seqno - b.seqno).map((c) => c.name),
        sql: sqlRow?.sql || null
      };
    });

    const fkByCol = new Map();
    for (const fk of fksRaw) {
      fkByCol.set(fk.from, {
        refTable: fk.table,
        refColumn: fk.to,
        onDelete: fk.on_delete
      });
      edges.push({
        id: `fk_${tName}_${fk.from}_${fk.table}`,
        fromTable: tName,
        fromColumn: fk.from,
        toTable: fk.table,
        toColumn: fk.to
      });
    }

    const indexedFirstCols = new Set(indexes.map((ix) => ix.columns[0]).filter(Boolean));
    const allIndexedCols = new Set(indexes.flatMap((ix) => ix.columns));

    const columns = colsRaw.map((c) => {
      const fk = fkByCol.get(c.name) || null;
      return {
        name: c.name,
        type: c.type || 'ANY',
        notNull: Boolean(c.notnull),
        pk: c.pk > 0,
        defaultValue: c.dflt_value,
        fk,
        isIndexedLead: Boolean(c.pk > 0 || indexedFirstCols.has(c.name)),
        isIndexedAny: Boolean(c.pk > 0 || allIndexedCols.has(c.name)),
        isPii: PII_REGEX.test(c.name)
      };
    });

    // Bố trí tọa độ mặc định theo lưới 2 cột gọn gàng cho ER Canvas
    const colIdx = idx % 2;
    const rowIdx = Math.floor(idx / 2);
    tables.push({
      name: tName,
      rowCount,
      ddl: tRow.sql || '',
      columns,
      indexes,
      foreignKeys: fksRaw.map((fk) => ({
        from: fk.from,
        toTable: fk.table,
        toColumn: fk.to,
        onDelete: fk.on_delete
      })),
      x: 70 + colIdx * 430,
      y: 55 + rowIdx * 285
    });
  });

  const auditFindings = runSchemaHealthAudit(tables);
  const schemaScore = Math.max(
    15,
    100 -
      auditFindings.reduce(
        (acc, f) => acc + (f.severity === 'CRITICAL' ? 18 : f.severity === 'HIGH' ? 11 : 5),
        0
      )
  );

  return {
    tableCount: tables.length,
    totalRows,
    schemaScore,
    tables,
    edges,
    auditFindings
  };
}

function runSchemaHealthAudit(tables) {
  const findings = [];

  for (const t of tables) {
    // 1. Kiểm tra bảng thiếu Primary Key
    const hasPk = t.columns.some((c) => c.pk);
    if (!hasPk) {
      findings.push({
        id: `NO_PK_${t.name}`,
        severity: 'CRITICAL',
        category: 'INTEGRITY',
        table: t.name,
        title: `Bảng "${t.name}" không có khóa chính (Primary Key)`,
        detail: 'Gây phình RowID ngầm, không thể định danh bản ghi duy nhất khi Replication hoặc Keyset Pagination.',
        fixSql: `-- Cần bổ sung cột khóa chính định danh cho bảng ${t.name}`
      });
    }

    // 2. Kiểm tra Foreign Key chưa có Index dẫn đầu (Unindexed Foreign Key)
    for (const fk of t.foreignKeys) {
      const hasLeadIndex =
        t.columns.find((c) => c.name === fk.from)?.pk ||
        t.indexes.some((ix) => ix.columns[0] === fk.from);

      if (!hasLeadIndex) {
        const idxName = `idx_${t.name}_${fk.from}`;
        findings.push({
          id: `UNINDEXED_FK_${t.name}_${fk.from}`,
          severity: t.rowCount >= 10000 ? 'CRITICAL' : 'HIGH',
          category: 'PERFORMANCE',
          table: t.name,
          title: `Khóa ngoại "${t.name}.${fk.from}" ➔ "${fk.toTable}.${fk.toColumn}" chưa có Index`,
          detail: `Bảng có ${t.rowCount.toLocaleString('vi-VN')} dòng. Mọi lệnh JOIN hoặc DELETE bản ghi cha trên "${fk.toTable}" sẽ phải quét tuần tự toàn bộ "${t.name}".`,
          fixSql: `CREATE INDEX IF NOT EXISTS ${idxName} ON ${t.name}(${fk.from});`
        });
      }
    }

    // 3. Kiểm tra Index dư thừa (Redundant Left-Prefix Index)
    const customIndexes = t.indexes.filter((ix) => ix.columns.length > 0);
    for (let i = 0; i < customIndexes.length; i++) {
      for (let j = 0; j < customIndexes.length; j++) {
        if (i === j) continue;
        const shortIx = customIndexes[i];
        const wideIx = customIndexes[j];
        if (
          !shortIx.unique &&
          !wideIx.partial &&
          shortIx.columns.length < wideIx.columns.length
        ) {
          const isPrefix = shortIx.columns.every((col, idx) => wideIx.columns[idx] === col);
          if (isPrefix) {
            findings.push({
              id: `REDUNDANT_IDX_${shortIx.name}`,
              severity: 'MEDIUM',
              category: 'STORAGE_BLOAT',
              table: t.name,
              title: `Index dư thừa "${shortIx.name}" (${shortIx.columns.join(', ')}) bị bao trùm bởi "${wideIx.name}"`,
              detail: `"${wideIx.name}" (${wideIx.columns.join(', ')}) đã có cùng tiền tố cột bên trái. Giữ "${shortIx.name}" làm chậm mọi lệnh INSERT/UPDATE và tốn RAM bộ đệm.`,
              fixSql: `DROP INDEX IF EXISTS ${shortIx.name};`
            });
            break;
          }
        }
      }
    }

    // 4. Kiểm tra cột PII nhạy cảm lưu dạng thô chưa mã hóa/băm
    const piiCols = t.columns.filter((c) => c.isPii);
    if (piiCols.length > 0) {
      findings.push({
        id: `PII_EXPOSURE_${t.name}`,
        severity: 'MEDIUM',
        category: 'SECURITY_PII',
        table: t.name,
        title: `Phát hiện ${piiCols.length} cột dữ liệu nhạy cảm (PII) trong bảng "${t.name}"`,
        detail: `Các cột [${piiCols.map((c) => c.name).join(', ')}] chứa thông tin định danh cá nhân (Nghị định 13/2023/NĐ-CP). Nên mã hóa tầng ứng dụng + lưu cột Blind Index (HMAC-SHA256) nếu cần tìm kiếm bằng dấu =.`,
        fixSql: `-- Khuyến nghị: Mã hóa AES-256-GCM cho [${piiCols.map((c) => c.name).join(', ')}] khi đưa lên Production`
      });
    }
  }

  return findings;
}

module.exports = {
  inspectDatabaseSchema,
  quoteIdent
};
