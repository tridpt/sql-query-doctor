/**
 * 🧪 QueryRay Doctor — End-to-End Smoke & Performance Benchmark Test
 */

'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const { server, labState } = require('../server');

function reqJson(baseUrl, pathname, { method = 'GET', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const buf = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request(
      url,
      {
        method,
        headers: buf ? { 'Content-Type': 'application/json', 'Content-Length': buf.length } : {}
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const txt = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: JSON.parse(txt) });
        });
      }
    );
    req.on('error', reject);
    if (buf) req.write(buf);
    req.end();
  });
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(`🚀 QueryRay Smoke Server listening on ${baseUrl}`);

  try {
    // 1. Bootstrap & 4-Axis Schema Audit
    const boot = await reqJson(baseUrl, '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.json.schema.tableCount, 4);
    assert.ok(
      boot.json.schema.auditFindings.some((f) => f.id.startsWith('UNINDEXED_FK_')),
      'Schema Auditor phải phát hiện Khóa ngoại thiếu Index'
    );
    assert.ok(
      boot.json.schema.auditFindings.some((f) => f.id.startsWith('REDUNDANT_IDX_')),
      'Schema Auditor phải phát hiện Index trùng tiền tố dư thừa'
    );
    console.log('✅ [1/6] Bootstrap, ER Introspection & 4-Axis Schema Auditor OK');

    // 2. High-Speed VN Seeder (250.000 đơn hàng chính = ~390.000 bản ghi tổng!)
    const seedRes = await reqJson(baseUrl, '/api/seed', {
      method: 'POST',
      body: { domainId: 'vn_ecommerce', rowCount: 250000 }
    });
    assert.equal(seedRes.status, 200);
    assert.equal(seedRes.json.seedStats.primaryRowCount, 250000);
    console.log(
      `✅ [2/6] VN High-Speed Seeder OK: ${seedRes.json.seedStats.totalRowsAcrossTables.toLocaleString(
        'vi-VN'
      )} dòng trong ${seedRes.json.seedStats.elapsedMs}ms (~${seedRes.json.seedStats.rowsPerSec.toLocaleString(
        'vi-VN'
      )} rows/s)`
    );

    // 3. Anti-Pattern Detector & SARGable Auto-Rewrite
    const nonSargSql = `SELECT channel, COUNT(*) AS cnt FROM orders WHERE substr(created_at, 1, 7) = '2026-10' GROUP BY channel;`;
    const diag2 = await reqJson(baseUrl, '/api/diagnose', {
      method: 'POST',
      body: { sql: nonSargSql }
    });
    assert.equal(diag2.json.diagnosis.antiPatterns.hasAutoRewrite, true);
    assert.ok(
      diag2.json.diagnosis.antiPatterns.rewrittenSql.includes("created_at >= '2026-10-01'"),
      'Auto-Rewriter phải đổi substr sang khoảng ngày SARGable'
    );
    console.log('✅ [3/6] SARGability Anti-Pattern Detector & Auto-Rewriter OK');

    // 4. ESR Composite Index Recommender & Sub-ms Race Benchmark on 250k Orders
    const slowSql = boot.json.cases[0].sql;
    const diag1 = await reqJson(baseUrl, '/api/diagnose', {
      method: 'POST',
      body: { sql: slowSql }
    });
    const candidates = diag1.json.diagnosis.indexCandidates;
    assert.ok(candidates.length >= 1, 'Phải đề xuất ít nhất 1 Index chuẩn ESR / Covering');

    const chosenDdl = candidates[candidates.length - 1].ddl; // Lấy Covering Index để tối đa tốc độ
    const benchRes = await reqJson(baseUrl, '/api/benchmark', {
      method: 'POST',
      body: {
        originalSql: slowSql,
        indexDdl: chosenDdl,
        keepIndexApplied: false,
        iterations: 3
      }
    });
    const b = benchRes.json.benchmark;
    assert.equal(b.rowCountParity, true, 'Số dòng trả về Trước và Sau Index phải khớp 100%');
    assert.ok(b.speedupFactor > 3, `Tốc độ sau Index phải nhanh hơn rõ rệt (đạt ${b.speedupFactor}x)`);
    console.log(
      `✅ [4/6] Hypothetical Index Benchmark OK: ${b.before.medianMs}ms ➔ ${b.after.medianMs}ms (⚡ ${b.speedupFactor}x NHANH HƠN)`
    );

    // 5. Custom .SQL Upload Test
    const customSqlDump = `
      CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT, email TEXT);
      CREATE TABLE posts (id INTEGER PRIMARY KEY, author_id INTEGER, title TEXT, FOREIGN KEY(author_id) REFERENCES authors(id));
      INSERT INTO authors VALUES (1, 'Nguyen Du', 'du@lit.vn');
      INSERT INTO posts VALUES (10, 1, 'Truyen Kieu');
    `;
    const upRes = await reqJson(baseUrl, '/api/upload-db', {
      method: 'POST',
      body: {
        fileName: 'blog_dump.sql',
        base64Data: Buffer.from(customSqlDump, 'utf8').toString('base64')
      }
    });
    assert.equal(upRes.status, 200);
    assert.equal(upRes.json.schema.tableCount, 2);
    assert.equal(upRes.json.schema.edges.length, 1);
    console.log('✅ [5/6] Custom .SQL / .SQLITE Upload & ER Graph Builder OK');

    // 6. Zero-Downtime Migration Generator (PostgreSQL + MySQL) + Restore Default 120k VN Lab
    const migPg = await reqJson(baseUrl, '/api/migration', {
      method: 'POST',
      body: { indexDdl: chosenDdl, dialect: 'postgres' }
    });
    assert.ok(migPg.json.migration.combinedSql.includes('CREATE INDEX CONCURRENTLY'));

    const migMy = await reqJson(baseUrl, '/api/migration', {
      method: 'POST',
      body: { indexDdl: chosenDdl, dialect: 'mysql' }
    });
    assert.ok(migMy.json.migration.combinedSql.includes('ALGORITHM=INPLACE, LOCK=NONE'));

    await reqJson(baseUrl, '/api/seed', {
      method: 'POST',
      body: { domainId: 'vn_ecommerce', rowCount: 120000 }
    });
    console.log('✅ [6/6] Zero-Downtime Migration (Postgres CONCURRENTLY & MySQL INPLACE) OK');

    console.log('\n🎉 TẤT CẢ 6/6 BÀI KIỂM ĐỊNH QUERYRAY DOCTOR ĐỀU PASS TUYỆT ĐỐI!');
  } finally {
    try {
      labState.db?.close();
    } catch (_) {}
    server.close();
  }
})();
