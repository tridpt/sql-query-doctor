/**
 * 🩺 QueryRay SQL Doctor Engine
 *  1. Giải phẫu cây thực thi thật (EXPLAIN QUERY PLAN Hierarchy)
 *  2. Bắt bệnh 10 Anti-Patterns kinh điển + Tự động viết lại câu SQL chuẩn (Auto-Rewrite)
 *  3. Thuật toán đề xuất Index chuẩn ESR (Equality ➔ Sort ➔ Range) + Covering Index + Partial Index
 */

'use strict';

function stripSqlComments(sql) {
  return String(sql || '')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
}

// ============================================================================
// 1. GIẢI PHẪU EXPLAIN QUERY PLAN THÀNH CÂY TRỰC QUAN
// ============================================================================

function classifyPlanDetail(detailStr) {
  const d = String(detailStr || '');
  if (/\bSCAN\b/i.test(d) && !/\bUSING COVERING INDEX\b/i.test(d)) {
    if (/\bSUBQUERY\b/i.test(d)) {
      return { badge: 'SUBQUERY SCAN', severity: 'WARN', penalty: 18 };
    }
    return { badge: 'FULL TABLE SCAN', severity: 'CRITICAL', penalty: 42 };
  }
  if (/\bUSE TEMP B-TREE\b/i.test(d)) {
    return { badge: 'TEMP B-TREE (FILESORT)', severity: 'WARN', penalty: 22 };
  }
  if (/\bCORRELATED SCALAR SUBQUERY\b/i.test(d)) {
    return { badge: 'CORRELATED N+1 SUBQUERY', severity: 'CRITICAL', penalty: 35 };
  }
  if (/\bSCALAR SUBQUERY\b/i.test(d)) {
    return { badge: 'SCALAR SUBQUERY', severity: 'INFO', penalty: 8 };
  }
  if (/\bUSING COVERING INDEX\b/i.test(d) || /\bUSING INTEGER PRIMARY KEY\b/i.test(d)) {
    return { badge: 'COVERING / PK SEEK', severity: 'GOLD', penalty: 0 };
  }
  if (/\bSEARCH\b.*\bUSING INDEX\b/i.test(d) || /\bAUTOMATIC COVERING INDEX\b/i.test(d)) {
    if (/\bAUTOMATIC\b/i.test(d)) {
      return { badge: 'AUTO TRANSIENT INDEX', severity: 'WARN', penalty: 20 };
    }
    return { badge: 'INDEX SEEK + HEAP', severity: 'GOOD', penalty: 5 };
  }
  return { badge: 'OPERATION', severity: 'INFO', penalty: 2 };
}

function runExplainQueryPlan(db, sql) {
  const clean = stripSqlComments(sql).replace(/;+\s*$/, '');
  if (!clean) {
    throw new Error('Câu lệnh SQL đang để trống.');
  }
  if (!/^(SELECT|WITH)\b/i.test(clean)) {
    throw new Error('Máy chụp X-Quang chỉ phân tích truy vấn đọc dữ liệu (SELECT / WITH CTE).');
  }

  const rawRows = db.prepare(`EXPLAIN QUERY PLAN ${clean}`).all();
  let penaltySum = 0;
  let hasFullScan = false;
  let hasTempBtree = false;
  let hasCoveringIndex = false;

  const nodeMap = new Map();
  const roots = [];

  for (const r of rawRows) {
    const cls = classifyPlanDetail(r.detail);
    penaltySum += cls.penalty;
    if (cls.badge === 'FULL TABLE SCAN') hasFullScan = true;
    if (cls.badge === 'TEMP B-TREE (FILESORT)') hasTempBtree = true;
    if (cls.badge === 'COVERING / PK SEEK') hasCoveringIndex = true;

    const item = {
      id: r.id,
      parent: r.parent,
      detail: r.detail,
      badge: cls.badge,
      severity: cls.severity,
      children: []
    };
    nodeMap.set(r.id, item);
  }

  for (const item of nodeMap.values()) {
    if (item.parent && nodeMap.has(item.parent)) {
      nodeMap.get(item.parent).children.push(item);
    } else {
      roots.push(item);
    }
  }

  const planScore = Math.max(8, Math.min(100, 100 - penaltySum));
  return {
    planScore,
    hasFullScan,
    hasTempBtree,
    hasCoveringIndex,
    flatSteps: Array.from(nodeMap.values()),
    tree: roots
  };
}

// ============================================================================
// 2. BỘ BẮT BỆNH SQL ANTI-PATTERN & TỰ ĐỘNG VIẾT LẠI (AUTO-REWRITER)
// ============================================================================

function nextMonthIso(ymStr) {
  const [yStr, mStr] = ymStr.split('-');
  let y = Number(yStr);
  let m = Number(mStr) + 1;
  if (m > 12) {
    m = 1;
    y += 1;
  }
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

function detectSqlAntiPatterns(sql, schema, planResult) {
  const issues = [];
  let rewrittenSql = String(sql || '').trim();
  let hasRewrite = false;
  const normalized = stripSqlComments(sql);

  // 1. Non-SARGable substr(col, 1, 7) = 'YYYY-MM'
  const substrYmRegex = /substr\s*\(\s*([a-zA-Z0-9_.]+)\s*,\s*1\s*,\s*7\s*\)\s*=\s*'(\d{4}-\d{2})'/gi;
  let mSub;
  while ((mSub = substrYmRegex.exec(normalized)) !== null) {
    const col = mSub[1];
    const ym = mSub[2];
    const startBound = `${ym}-01`;
    const endBound = nextMonthIso(ym);
    const replacement = `${col} >= '${startBound}' AND ${col} < '${endBound}'`;
    rewrittenSql = rewrittenSql.replace(mSub[0], replacement);
    hasRewrite = true;
    issues.push({
      code: 'NON_SARGABLE_SUBSTR_DATE',
      severity: 'CRITICAL',
      title: `Bọc hàm substr(${col}, 1, 7) làm vô hiệu hóa hoàn toàn B-Tree Index`,
      explanation: `Khi bọc cột ngày vào hàm cắt chuỗi, Database phải tính hàm cho từng dòng một thay vì nhảy nhị phân trên cây Index. Đổi sang phép so sánh khoảng nửa mở (>= đầu tháng và < đầu tháng kế) giúp tận dụng 100% Index!`,
      suggestedFix: replacement
    });
  }

  // 2. Non-SARGable strftime('%Y', col) = 'YYYY'
  const strfYearRegex = /strftime\s*\(\s*'%Y'\s*,\s*([a-zA-Z0-9_.]+)\s*\)\s*=\s*'(\d{4})'/gi;
  let mYr;
  while ((mYr = strfYearRegex.exec(normalized)) !== null) {
    const col = mYr[1];
    const yr = Number(mYr[2]);
    const replacement = `${col} >= '${yr}-01-01' AND ${col} < '${yr + 1}-01-01'`;
    rewrittenSql = rewrittenSql.replace(mYr[0], replacement);
    hasRewrite = true;
    issues.push({
      code: 'NON_SARGABLE_STRFTIME',
      severity: 'CRITICAL',
      title: `Dùng hàm strftime('%Y', ${col}) trong WHERE chặn đứng Index Seek`,
      explanation: `Biến đổi cột sang biểu thức làm mất tính SARGable (Search ARGument ABLE). Viết lại dưới dạng khoảng ngày liên tục để bật lại Index Range Scan.`,
      suggestedFix: replacement
    });
  }

  // 3. Non-SARGable LOWER(col) = '...'
  const lowerRegex = /\bLOWER\s*\(\s*([a-zA-Z0-9_.]+)\s*\)\s*=\s*'([^']+)'/gi;
  let mLow;
  while ((mLow = lowerRegex.exec(normalized)) !== null) {
    issues.push({
      code: 'NON_SARGABLE_LOWER',
      severity: 'HIGH',
      title: `Hàm LOWER(${mLow[1]}) làm mù Index cột văn bản thông thường`,
      explanation: `Trừ khi bạn tạo Expression Index riêng CREATE INDEX ... ON table(LOWER(${mLow[1]})), nếu không Engine sẽ quét toàn bộ bảng. Có thể dùng COLLATE NOCASE hoặc chuẩn hóa chữ thường ngay lúc ghi.`,
      suggestedFix: `${mLow[1]} = '${mLow[2]}' COLLATE NOCASE`
    });
  }

  // 4. SELECT *
  if (/\bSELECT\s+\*\s+FROM\b/i.test(normalized)) {
    const fromMatch = normalized.match(/\bFROM\s+([a-zA-Z0-9_]+)/i);
    const tblName = fromMatch ? fromMatch[1] : null;
    const tblMeta = (schema?.tables || []).find(
      (t) => t.name.toLowerCase() === String(tblName || '').toLowerCase()
    );
    let explicitCols = 'id, created_at';
    if (tblMeta) {
      explicitCols = tblMeta.columns
        .filter((c) => !/note|memo|blob|description/i.test(c.name))
        .slice(0, 6)
        .map((c) => c.name)
        .join(', ');
      rewrittenSql = rewrittenSql.replace(/\bSELECT\s+\*/i, `SELECT ${explicitCols}`);
      hasRewrite = true;
    }
    issues.push({
      code: 'SELECT_STAR_OVERFETCH',
      severity: 'MEDIUM',
      title: 'Dùng SELECT * lấy dư cột rộng & phá vỡ Covering Index',
      explanation:
        'SELECT * kéo cả các cột văn bản dài (shipping_note, memo...) khiến Database bắt buộc phải quay về trang dữ liệu gốc (Table Heap Lookup) thay vì trả kết quả ngay trên lá của Covering Index.',
      suggestedFix: `SELECT ${explicitCols} FROM ...`
    });
  }

  // 5. Deep OFFSET Pagination
  const offsetMatch = normalized.match(/\bLIMIT\s+(\d+)\s+OFFSET\s+(\d+)/i);
  if (offsetMatch && Number(offsetMatch[2]) >= 1000) {
    const limitN = Number(offsetMatch[1]);
    const offsetN = Number(offsetMatch[2]);
    const seekRewrite = rewrittenSql.replace(
      /\bWHERE\b/i,
      `WHERE id < 55000 /* Keyset Cursor thay cho OFFSET ${offsetN} */ AND`
    ).replace(/\bOFFSET\s+\d+/i, '');
    rewrittenSql = seekRewrite;
    hasRewrite = true;
    issues.push({
      code: 'DEEP_OFFSET_TRAP',
      severity: 'CRITICAL',
      title: `Phân trang sâu OFFSET ${offsetN.toLocaleString('vi-VN')} gây lãng phí O(N) CPU & I/O`,
      explanation: `Database vẫn phải quét và đếm qua ${offsetN.toLocaleString('vi-VN')} dòng rồi vứt bỏ trước khi lấy ${limitN} dòng. Chuyển sang Keyset / Cursor Pagination (WHERE id < :last_seen_id LIMIT ${limitN}) giúp tốc độ đạt O(log N) tức thì ở mọi trang!`,
      suggestedFix: `WHERE ... AND id < :last_seen_id ORDER BY id DESC LIMIT ${limitN}`
    });
  }

  // 6. Leading Wildcard LIKE '%...'
  const likeLead = normalized.match(/\b([a-zA-Z0-9_.]+)\s+LIKE\s+'%([^']+)'/i);
  if (likeLead) {
    issues.push({
      code: 'LEADING_WILDCARD_LIKE',
      severity: 'HIGH',
      title: `Tìm kiếm ${likeLead[1]} LIKE '%${likeLead[2]}' có dấu % ở đầu chuỗi`,
      explanation:
        'Cây B-Tree sắp xếp theo thứ tự ký tự từ trái sang phải. Đặt % ở đầu khiến B-Tree vô dụng. Hãy dùng SQLite FTS5 / PostgreSQL pg_trgm GIN Index hoặc đảo chuỗi nếu tìm đuôi số điện thoại!',
      suggestedFix: `-- Dùng bảng chỉ mục toàn văn FTS5 hoặc tìm theo đầu số: ${likeLead[1]} LIKE '098%'`
    });
  }

  // 7. Correlated Subquery trong SELECT
  if (
    planResult?.flatSteps?.some((s) => s.badge === 'CORRELATED N+1 SUBQUERY') ||
    /\bSELECT[\s\S]+?\(\s*SELECT\b[\s\S]+?\bWHERE\b[\s\S]+?=\s*[a-zA-Z0-9_]+\.[a-zA-Z0-9_]+/i.test(normalized)
  ) {
    issues.push({
      code: 'CORRELATED_SUBQUERY_N_PLUS_1',
      severity: 'CRITICAL',
      title: 'Truy vấn con tương quan (Correlated Subquery) gây hiệu ứng N+1 ngay trong SQL',
      explanation:
        'Mỗi dòng của bảng ngoài kích hoạt lại một lượt thực thi câu SELECT bên trong. Nên viết lại thành LEFT JOIN kết hợp GROUP BY hoặc gom nhóm trước trong CTE (WITH) rồi mới JOIN.',
      suggestedFix: 'WITH agg AS (SELECT customer_id, SUM(total_amount) ... GROUP BY customer_id) SELECT ... LEFT JOIN agg ...'
    });
  }

  // 8. NOT IN (SELECT ...)
  if (/\bNOT\s+IN\s*\(\s*SELECT\b/i.test(normalized)) {
    issues.push({
      code: 'NOT_IN_SUBQUERY_NULL_TRAP',
      severity: 'HIGH',
      title: 'Dùng NOT IN (SELECT ...) dễ dính bẫy rỗng khi có NULL & hiệu năng kém',
      explanation:
        'Nếu tập kết quả con có bất kỳ giá trị NULL nào, NOT IN sẽ trả về 0 dòng! Luôn ưu tiên dùng NOT EXISTS (SELECT 1 FROM ... WHERE ...).',
      suggestedFix: 'WHERE NOT EXISTS (SELECT 1 FROM ...)'
    });
  }

  // 9. Cảnh báo từ chính EXPLAIN QUERY PLAN (Full Scan / Temp B-Tree)
  if (planResult?.hasFullScan) {
    issues.push({
      code: 'EXECUTION_FULL_TABLE_SCAN',
      severity: 'CRITICAL',
      title: 'Kế hoạch thực thi đang phải Quét Toàn Bộ Bảng (FULL TABLE SCAN)',
      explanation:
        'Cột lọc trong WHERE hoặc cột nối trong JOIN chưa có Index dẫn đầu phù hợp. Xem ngay mục Đề xuất Index chuẩn ESR bên dưới để triệt tiêu quét bảng.',
      suggestedFix: 'Áp dụng Composite Index theo thứ tự Equality ➔ Sort ➔ Range'
    });
  }

  if (planResult?.hasTempBtree) {
    issues.push({
      code: 'EXECUTION_TEMP_BTREE_SORT',
      severity: 'MEDIUM',
      title: 'Phát sinh bộ nhớ tạm để sắp xếp / gom nhóm (USE TEMP B-TREE)',
      explanation:
        'Thứ tự cột trong Index chưa khớp với mệnh đề ORDER BY / GROUP BY, khiến Engine phải gom kết quả ra cây tạm để sort lại.',
      suggestedFix: 'Đưa cột ORDER BY ngay sau các cột lọc dấu bằng (=) trong Composite Index'
    });
  }

  return {
    issueCount: issues.length,
    issues,
    hasAutoRewrite: hasRewrite && rewrittenSql.trim() !== String(sql || '').trim(),
    rewrittenSql: hasRewrite ? rewrittenSql : null
  };
}

// ============================================================================
// 3. THUẬT TOÁN ĐỀ XUẤT COMPOSITE INDEX CHUẨN ESR (EQUALITY ➔ SORT ➔ RANGE)
// ============================================================================

function parseTableAliases(cleanSql, schemaTables) {
  const knownNames = new Set((schemaTables || []).map((t) => t.name.toLowerCase()));
  const aliasToTable = new Map();
  const referencedTables = [];

  const regex = /\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(?:AS\s+)?([a-zA-Z_][a-zA-Z0-9_*]*))?/gi;
  const reserved = new Set([
    'where', 'join', 'inner', 'left', 'right', 'on', 'group', 'order', 'limit', 'having', 'union'
  ]);

  let m;
  while ((m = regex.exec(cleanSql)) !== null) {
    const tbl = m[1];
    const tblLower = tbl.toLowerCase();
    if (!knownNames.has(tblLower)) continue;
    const realTbl = schemaTables.find((t) => t.name.toLowerCase() === tblLower).name;
    if (!referencedTables.includes(realTbl)) referencedTables.push(realTbl);
    aliasToTable.set(tblLower, realTbl);

    const alias = m[2];
    if (alias && !reserved.has(alias.toLowerCase())) {
      aliasToTable.set(alias.toLowerCase(), realTbl);
    }
  }

  return { referencedTables, aliasToTable };
}

function resolveColumnOwner(rawColRef, referencedTables, aliasToTable, schemaTables) {
  const cleanRef = String(rawColRef || '').trim().replace(/"/g, '');
  if (cleanRef.includes('.')) {
    const [prefix, colName] = cleanRef.split('.');
    const tblName = aliasToTable.get(prefix.toLowerCase());
    if (!tblName) return null;
    const tbl = schemaTables.find((t) => t.name === tblName);
    const col = tbl?.columns.find((c) => c.name.toLowerCase() === colName.toLowerCase());
    return col ? { table: tbl.name, column: col.name, pk: col.pk } : null;
  }

  for (const tName of referencedTables) {
    const tbl = schemaTables.find((t) => t.name === tName);
    const col = tbl?.columns.find((c) => c.name.toLowerCase() === cleanRef.toLowerCase());
    if (col) return { table: tbl.name, column: col.name, pk: col.pk };
  }
  return null;
}

function recommendIndexes(sql, schema) {
  const clean = stripSqlComments(sql);
  const schemaTables = schema?.tables || [];
  const { referencedTables, aliasToTable } = parseTableAliases(clean, schemaTables);
  if (!referencedTables.length) return [];

  const buckets = new Map();
  for (const t of referencedTables) {
    buckets.set(t, {
      equalityCols: [],
      equalityLiterals: new Map(),
      joinCols: [],
      rangeCols: [],
      sortCols: [],
      groupCols: [],
      selectCols: []
    });
  }

  const addUnique = (arr, val) => {
    if (val && !arr.includes(val)) arr.push(val);
  };

  // 1. Trích xuất cột nối JOIN ... ON a.x = b.y
  const joinEqRegex = /\bON\s+([a-zA-Z0-9_.]+)\s*=\s*([a-zA-Z0-9_.]+)/gi;
  let mj;
  while ((mj = joinEqRegex.exec(clean)) !== null) {
    const left = resolveColumnOwner(mj[1], referencedTables, aliasToTable, schemaTables);
    const right = resolveColumnOwner(mj[2], referencedTables, aliasToTable, schemaTables);
    if (left && !left.pk) addUnique(buckets.get(left.table).joinCols, left.column);
    if (right && !right.pk) addUnique(buckets.get(right.table).joinCols, right.column);
  }

  // 2. Tách phần thân WHERE
  const whereMatch = clean.match(/\bWHERE\s+([\s\S]*?)(?:\bGROUP\s+BY\b|\bORDER\s+BY\b|\bLIMIT\b|;|$)/i);
  if (whereMatch) {
    const whereClause = whereMatch[1];

    // Equality: col = 'val' hoặc col = 123
    const eqRegex = /([a-zA-Z0-9_.]+)\s*=\s*('[^']*'|\d+(?:\.\d+)?)/g;
    let me;
    while ((me = eqRegex.exec(whereClause)) !== null) {
      const owner = resolveColumnOwner(me[1], referencedTables, aliasToTable, schemaTables);
      if (owner && !owner.pk) {
        const b = buckets.get(owner.table);
        addUnique(b.equalityCols, owner.column);
        b.equalityLiterals.set(owner.column, me[2]);
      }
    }

    // Range: col >=, <=, >, <, BETWEEN
    const rangeRegex = /([a-zA-Z0-9_.]+)\s*(?:>=|<=|>|<|\bBETWEEN\b)/gi;
    let mr;
    while ((mr = rangeRegex.exec(whereClause)) !== null) {
      const owner = resolveColumnOwner(mr[1], referencedTables, aliasToTable, schemaTables);
      if (owner && !owner.pk) {
        addUnique(buckets.get(owner.table).rangeCols, owner.column);
      }
    }
  }

  // 3. GROUP BY
  const groupMatch = clean.match(/\bGROUP\s+BY\s+([\s\S]*?)(?:\bHAVING\b|\bORDER\s+BY\b|\bLIMIT\b|;|$)/i);
  if (groupMatch) {
    for (const part of groupMatch[1].split(',')) {
      const owner = resolveColumnOwner(part.trim(), referencedTables, aliasToTable, schemaTables);
      if (owner && !owner.pk) {
        addUnique(buckets.get(owner.table).groupCols, owner.column);
      }
    }
  }

  // 4. ORDER BY
  const orderMatch = clean.match(/\bORDER\s+BY\s+([\s\S]*?)(?:\bLIMIT\b|;|$)/i);
  if (orderMatch) {
    for (const part of orderMatch[1].split(',')) {
      const token = part.trim().split(/\s+/)[0];
      const owner = resolveColumnOwner(token, referencedTables, aliasToTable, schemaTables);
      if (owner && !owner.pk) {
        const dir = /\bDESC\b/i.test(part) ? 'DESC' : 'ASC';
        addUnique(buckets.get(owner.table).sortCols, `${owner.column} ${dir}`.trim());
      }
    }
  }

  // 5. SELECT Projection (phục vụ gợi ý Covering Index)
  const selectMatch = clean.match(/^\s*SELECT\s+([\s\S]*?)\s+FROM\b/i);
  if (selectMatch && !selectMatch[1].includes('*')) {
    const rawSelect = selectMatch[1];
    const colTokens = rawSelect.match(/[a-zA-Z_][a-zA-Z0-9_.]*/g) || [];
    for (const tok of colTokens) {
      const owner = resolveColumnOwner(tok, referencedTables, aliasToTable, schemaTables);
      if (owner && !owner.pk) {
        addUnique(buckets.get(owner.table).selectCols, owner.column);
      }
    }
  }

  const recommendations = [];

  for (const [tableName, b] of buckets.entries()) {
    const tblMeta = schemaTables.find((t) => t.name === tableName);
    const existingSigs = new Set(
      (tblMeta?.indexes || []).map((ix) => ix.columns.join(',').toLowerCase())
    );

    // Xây dựng thứ tự vàng ESR: Equality (+ Join) ➔ Sort / Group ➔ Range
    const esrCols = [];
    const pushCol = (c) => {
      const bare = c.split(/\s+/)[0];
      if (!esrCols.some((x) => x.split(/\s+/)[0] === bare)) {
        esrCols.push(c);
      }
    };

    b.joinCols.forEach((c) => pushCol(c));
    b.equalityCols.forEach((c) => pushCol(c));

    // Nếu không có Range hoặc Range nằm sau Sort: đặt Sort ngay sau Equality để khử TEMP B-TREE!
    b.sortCols.forEach((c) => pushCol(c));
    b.groupCols.forEach((c) => pushCol(c));
    b.rangeCols.forEach((c) => pushCol(c));

    if (esrCols.length === 0) continue;

    const bareEsr = esrCols.map((c) => c.split(/\s+/)[0]);
    const sigEsr = bareEsr.join(',').toLowerCase();

    if (!existingSigs.has(sigEsr)) {
      const idxName = `idx_${tableName}_${bareEsr.slice(0, 3).join('_')}_esr`
        .replace(/[^a-zA-Z0-9_]/g, '')
        .slice(0, 52);

      recommendations.push({
        id: idxName,
        strategy: 'ESR_COMPOSITE',
        badge: 'Chuẩn Vàng ESR (Equality ➔ Sort ➔ Range)',
        table: tableName,
        columns: esrCols,
        ddl: `CREATE INDEX IF NOT EXISTS ${idxName} ON ${tableName}(${esrCols.join(', ')});`,
        rationale: `Đặt các cột lọc bằng/JOIN (${[...b.joinCols, ...b.equalityCols].join(', ') || '—'}) lên đầu để thu hẹp nhánh cây B-Tree, nối tiếp cột sắp xếp/gom nhóm (${[...b.sortCols, ...b.groupCols].join(', ') || '—'}) để khử Filesort và đặt cột khoảng (${b.rangeCols.join(', ') || '—'}) ở cuối.`
      });
    }

    // Ứng viên 2: Covering Index (nếu có thêm cột SELECT chưa nằm trong ESR và tổng số cột <= 6)
    const extraCover = b.selectCols.filter((c) => !bareEsr.includes(c));
    if (extraCover.length > 0 && bareEsr.length + extraCover.length <= 6) {
      const coverCols = [...esrCols, ...extraCover];
      const coverSig = coverCols.map((c) => c.split(/\s+/)[0]).join(',').toLowerCase();
      if (!existingSigs.has(coverSig)) {
        const covName = `idx_${tableName}_covering`
          .replace(/[^a-zA-Z0-9_]/g, '');
        recommendations.push({
          id: `${covName}_${bareEsr[0]}`,
          strategy: 'COVERING_INDEX',
          badge: 'Zero-Heap Covering Index (Đọc 100% Từ Lá Index)',
          table: tableName,
          columns: coverCols,
          ddl: `CREATE INDEX IF NOT EXISTS ${covName}_${bareEsr[0]} ON ${tableName}(${coverCols.join(', ')});`,
          rationale: `Đính kèm thêm các cột đầu ra [${extraCover.join(', ')}] vào đuôi Index để SQLite trả kết quả trực tiếp từ bộ nhớ đệm Index (USING COVERING INDEX), bỏ qua hoàn toàn bước đọc ngược về bảng gốc.`
        });
      }
    }
  }

  // Gộp tất cả câu lệnh ESR của các bảng liên quan (đặc biệt hữu ích cho câu lệnh JOIN nhiều bảng!)
  if (recommendations.filter((r) => r.strategy === 'ESR_COMPOSITE').length > 1) {
    const esrBundle = recommendations.filter((r) => r.strategy === 'ESR_COMPOSITE');
    recommendations.unshift({
      id: 'bundle_multi_table_join',
      strategy: 'MULTI_TABLE_BUNDLE',
      badge: '⚡ Gói Combo Tối Ưu Toàn Diện Cho Phép JOIN Đa Bảng',
      table: esrBundle.map((r) => r.table).join(' + '),
      columns: esrBundle.flatMap((r) => r.columns),
      ddl: esrBundle.map((r) => r.ddl).join('\n'),
      rationale: 'Tạo đồng bộ Index cho cả bảng lọc điều kiện ngoài lẫn cột khóa ngoại bảng nối bên trong.'
    });
  }

  return recommendations;
}

function diagnoseQuery(db, sql, schema = null) {
  const plan = runExplainQueryPlan(db, sql);
  const antiPatterns = detectSqlAntiPatterns(sql, schema, plan);
  const indexCandidates = recommendIndexes(
    antiPatterns.rewrittenSql || sql,
    schema
  );

  // Nếu câu gốc viết hàm bọc cột (VD substr), đồng thời tìm gợi ý Index trên câu đã viết lại SARGable!
  const overallHealth = Math.max(
    5,
    Math.round(plan.planScore * 0.65 + Math.max(0, 100 - antiPatterns.issueCount * 16) * 0.35)
  );

  return {
    sql,
    overallHealth,
    plan,
    antiPatterns,
    indexCandidates
  };
}

module.exports = {
  stripSqlComments,
  runExplainQueryPlan,
  detectSqlAntiPatterns,
  recommendIndexes,
  diagnoseQuery
};
