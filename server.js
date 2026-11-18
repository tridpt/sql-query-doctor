/**
 * 🗄️⚡ QueryRay Doctor — SQL X-Ray, ER Architect, Hypothetical Index & 500k VN Benchmark Studio (Port 4220)
 *  - Giải phẫu cây thực thi thật (EXPLAIN QUERY PLAN Visual Tree) & bắt 10 lỗi Anti-Pattern kèm Auto-Rewrite
 *  - Đề xuất Index chuẩn vàng ESR (Equality ➔ Sort ➔ Range) + Covering Index & đua tốc độ Trước/Sau mili-giây
 *  - Bơm 50.000 ➔ 500.000 dòng dữ liệu chuẩn Việt Nam siêu tốc (< 1s) hoặc kéo-thả file .SQLITE / .DB / .SQL bất kỳ
 *  - Tự động dựng Sơ đồ ER tương tác, bắt Khóa ngoại thiếu Index, Index dư thừa & cột PII nhạy cảm
 *  - Xuất kịch bản Zero-Downtime Migration + Rollback cho PostgreSQL (CONCURRENTLY), MySQL 8.0 & SQLite
 */

'use strict';

try {
  require('node:sqlite');
} catch (_) {
  const { spawn } = require('node:child_process');
  const child = spawn(
    process.execPath,
    ['--experimental-sqlite', '--no-warnings', __filename, ...process.argv.slice(2)],
    { stdio: 'inherit', env: process.env }
  );
  child.on('exit', (code) => process.exit(code ?? 0));
  return;
}

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const { DOMAIN_PRESETS, PRESET_DIAGNOSTIC_CASES, seedDomainDatabase } = require('./lib/vn-seeder');
const { inspectDatabaseSchema } = require('./lib/schema-inspector');
const { diagnoseQuery } = require('./lib/sql-doctor');
const {
  measureQueryExecution,
  runHypotheticalBenchmark,
  generateZeroDowntimeMigration
} = require('./lib/benchmark-mig');

const PORT = Number(process.env.PORT || 4220);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');

fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// ============================================================================
// 1. QUẢN LÝ KẾT NỐI DATABASE PHÒNG LAB ĐANG MỞ
// ============================================================================

const DEFAULT_DB_PATH = path.join(DATA_DIR, 'queryray_lab.sqlite');

const labState = {
  db: null,
  dbPath: DEFAULT_DB_PATH,
  sourceType: 'vn_seed',
  domainId: 'vn_ecommerce',
  title: DOMAIN_PRESETS[0].name,
  lastSeedStats: null
};

function openLabDatabase(filePath) {
  if (labState.db) {
    try {
      labState.db.close();
    } catch (_) {}
  }
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;');
  labState.db = db;
  labState.dbPath = filePath;
  return db;
}

// Khởi tạo sẵn 80.000 đơn hàng VN ngay lần bật đầu tiên (~135.000 bản ghi tổng)
(function initDefaultDatabase() {
  const existed = fs.existsSync(DEFAULT_DB_PATH) && fs.statSync(DEFAULT_DB_PATH).size > 32768;
  const db = openLabDatabase(DEFAULT_DB_PATH);
  if (!existed) {
    labState.lastSeedStats = seedDomainDatabase(db, 'vn_ecommerce', 80000);
  } else {
    const schema = inspectDatabaseSchema(db);
    if (schema.tableCount === 0) {
      labState.lastSeedStats = seedDomainDatabase(db, 'vn_ecommerce', 80000);
    }
  }
})();

// ============================================================================
// 2. HTTP HELPERS
// ============================================================================

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.sql': 'text/plain; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length
  });
  res.end(buf);
}

function readRawBody(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Tệp tải lên vượt giới hạn 60MB.'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req);
  const str = buf.toString('utf8').trim();
  if (!str) return {};
  return JSON.parse(str);
}

function serveStaticFile(reqPath, res) {
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(path.resolve(PUBLIC_DIR))) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    return sendJson(res, 404, { error: 'Không tìm thấy trang yêu cầu.' });
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(full).pipe(res);
}

function getLabMeta(schema) {
  let fileSizeMb = 0;
  try {
    if (fs.existsSync(labState.dbPath)) {
      fileSizeMb = Math.round((fs.statSync(labState.dbPath).size / (1024 * 1024)) * 100) / 100;
    }
  } catch (_) {}
  return {
    sourceType: labState.sourceType,
    domainId: labState.domainId,
    title: labState.title,
    fileSizeMb,
    tableCount: schema.tableCount,
    totalRows: schema.totalRows,
    schemaScore: schema.schemaScore,
    lastSeedStats: labState.lastSeedStats
  };
}

// ============================================================================
// 3. API ROUTER
// ============================================================================

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  try {
    // 1. Health check
    if (req.method === 'GET' && pathname === '/api/health') {
      const schema = inspectDatabaseSchema(labState.db);
      return sendJson(res, 200, {
        status: 'ok',
        service: 'sql-query-doctor',
        name: 'QueryRay Doctor',
        port: PORT,
        meta: getLabMeta(schema)
      });
    }

    // 2. Bootstrap Studio
    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const schema = inspectDatabaseSchema(labState.db);
      const defaultSql = PRESET_DIAGNOSTIC_CASES[0].sql;
      let initialDiagnosis = null;
      try {
        initialDiagnosis = diagnoseQuery(labState.db, defaultSql, schema);
      } catch (_) {}

      return sendJson(res, 200, {
        domains: DOMAIN_PRESETS,
        cases: PRESET_DIAGNOSTIC_CASES,
        meta: getLabMeta(schema),
        schema,
        initialDiagnosis
      });
    }

    // 3. Seed 50k -> 500k dòng dữ liệu giả lập chuẩn Việt Nam
    if (req.method === 'POST' && pathname === '/api/seed') {
      const body = await readJsonBody(req);
      const domainId = body.domainId || 'vn_ecommerce';
      const rowCount = Math.max(5000, Math.min(500000, Number(body.rowCount) || 120000));

      const db = openLabDatabase(DEFAULT_DB_PATH);
      const seedStats = seedDomainDatabase(db, domainId, rowCount);

      labState.sourceType = 'vn_seed';
      labState.domainId = domainId;
      labState.title = seedStats.domainName;
      labState.lastSeedStats = seedStats;

      const schema = inspectDatabaseSchema(db);
      const matchingCase =
        PRESET_DIAGNOSTIC_CASES.find((c) => c.domain === domainId) || PRESET_DIAGNOSTIC_CASES[0];
      const diagnosis = diagnoseQuery(db, matchingCase.sql, schema);

      return sendJson(res, 200, {
        ok: true,
        seedStats,
        meta: getLabMeta(schema),
        schema,
        suggestedSql: matchingCase.sql,
        diagnosis
      });
    }

    // 4. Kéo-thả tệp .SQLITE / .DB / .SQL từ máy người dùng vào khám bệnh
    if (req.method === 'POST' && pathname === '/api/upload-db') {
      const body = await readJsonBody(req);
      const fileName = path.basename(String(body.fileName || 'custom.sqlite'));
      const lower = fileName.toLowerCase();
      const base64 = String(body.base64Data || '').replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(base64, 'base64');

      const uploadTarget = path.join(DATA_DIR, `uploaded_${Date.now()}.sqlite`);

      if (lower.endsWith('.sql')) {
        const sqlScript = buf.toString('utf8');
        const newDb = new DatabaseSync(uploadTarget);
        newDb.exec(sqlScript);
        newDb.close();
      } else {
        const headerStr = buf.subarray(0, 15).toString('latin1');
        if (!headerStr.startsWith('SQLite format 3')) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Tệp nhị phân không mang chữ ký chuẩn "SQLite format 3". Vui lòng tải file .sqlite, .db hoặc .sql.'
          });
        }
        fs.writeFileSync(uploadTarget, buf);
      }

      const db = openLabDatabase(uploadTarget);
      labState.sourceType = 'custom_upload';
      labState.domainId = 'custom';
      labState.title = `📂 Tệp tải lên: ${fileName}`;
      labState.lastSeedStats = null;

      const schema = inspectDatabaseSchema(db);
      const firstTable = schema.tables[0]?.name;
      const sampleSql = firstTable ? `SELECT * FROM "${firstTable}" LIMIT 50;` : 'SELECT 1;';
      let diagnosis = null;
      try {
        diagnosis = diagnoseQuery(db, sampleSql, schema);
      } catch (_) {}

      return sendJson(res, 200, {
        ok: true,
        meta: getLabMeta(schema),
        schema,
        suggestedSql: sampleSql,
        diagnosis
      });
    }

    // 5. Chụp X-Quang câu SQL + Xem thử kết quả truy vấn (Query Doctor)
    if (req.method === 'POST' && pathname === '/api/diagnose') {
      const body = await readJsonBody(req);
      const sql = String(body.sql || '').trim();
      const schema = inspectDatabaseSchema(labState.db);
      const diagnosis = diagnoseQuery(labState.db, sql, schema);

      let executionPreview = null;
      if (body.runPreview !== false) {
        executionPreview = measureQueryExecution(labState.db, sql, 1);
      }

      return sendJson(res, 200, {
        ok: true,
        diagnosis,
        executionPreview
      });
    }

    // 6. Đua tốc độ Trước vs. Sau với Giả lập Index Ảo (Hypothetical Benchmark)
    if (req.method === 'POST' && pathname === '/api/benchmark') {
      const body = await readJsonBody(req);
      const originalSql = String(body.originalSql || '').trim();
      const optimizedSql = body.optimizedSql ? String(body.optimizedSql).trim() : null;
      const indexDdl = String(body.indexDdl || '').trim();
      const keepIndexApplied = Boolean(body.keepIndexApplied);
      const iterations = Math.max(1, Math.min(7, Number(body.iterations) || 3));

      const result = runHypotheticalBenchmark(labState.db, {
        originalSql,
        optimizedSql,
        indexDdl,
        keepIndexApplied,
        iterations
      });

      const updatedSchema = keepIndexApplied ? inspectDatabaseSchema(labState.db) : null;
      return sendJson(res, 200, {
        ok: true,
        benchmark: result,
        schema: updatedSchema,
        meta: updatedSchema ? getLabMeta(updatedSchema) : undefined
      });
    }

    // 7. Thực thi sửa lỗi DDL 1-Click trên Schema (CREATE INDEX / DROP INDEX dư thừa)
    if (req.method === 'POST' && pathname === '/api/schema/apply-ddl') {
      const body = await readJsonBody(req);
      const ddl = String(body.ddl || '').trim();
      if (!/^(CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b/i.test(ddl)) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Chỉ cho phép chạy lệnh CREATE INDEX hoặc DROP INDEX từ trình kiểm toán.'
        });
      }
      labState.db.exec(ddl);
      labState.db.exec('ANALYZE;');
      const schema = inspectDatabaseSchema(labState.db);
      return sendJson(res, 200, {
        ok: true,
        schema,
        meta: getLabMeta(schema)
      });
    }

    // 8. Sinh file Zero-Downtime Migration + Rollback (Postgres / MySQL / SQLite)
    if (req.method === 'POST' && pathname === '/api/migration') {
      const body = await readJsonBody(req);
      const mig = generateZeroDowntimeMigration(
        body.indexDdl || '',
        body.dialect || 'postgres',
        body.note || ''
      );
      return sendJson(res, 200, { ok: true, migration: mig });
    }

    return serveStaticFile(pathname, res);
  } catch (err) {
    return sendJson(res, 400, {
      ok: false,
      error: err?.message || 'Lỗi xử lý truy vấn SQL.'
    });
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log('======================================================================');
    console.log(`🗄️⚡ QueryRay Doctor — SQL X-Ray & 500k VN Benchmark Lab đang chạy!`);
    console.log(`🌐 Giao diện điều khiển : http://localhost:${PORT}`);
    console.log('======================================================================');
  });
}

module.exports = { server, labState };
