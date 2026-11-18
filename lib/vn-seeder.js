/**
 * 🇻🇳 QueryRay High-Speed Vietnamese Synthetic Data Seeder
 * Bơm từ 50.000 đến 500.000 dòng dữ liệu phân phối lệch thực tế Việt Nam (Zipf/Pareto)
 * trong < 1.2 giây bằng kỹ thuật Multi-Row Prepared Batching trên node:sqlite C++.
 */

'use strict';

const VN_LAST_NAMES = [
  'Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Huỳnh', 'Phan', 'Vũ', 'Võ', 'Đặng', 'Bùi', 'Đỗ', 'Hồ', 'Ngô', 'Dương', 'Lý'
];
const VN_MIDDLE_NAMES = [
  'Minh', 'Hoàng', 'Thị', 'Ngọc', ' Gia', ' Quốc', ' Thanh', ' Đức', ' Thu', ' Phương', ' Anh', ' Bảo', ' Tuấn', ' Khánh'
];
const VN_FIRST_NAMES = [
  'Quân', 'Lan', 'Hùng', 'Hương', 'Nam', 'Linh', 'Huy', 'Trang', 'Dũng', 'ảo', 'Tâm', 'Phúc', 'Vy', 'Khoa', 'Châu', 'Kiệt', 'Ngân', 'Thảo'
];

// Phân phối Pareto theo mật độ đơn hàng thực tế tại Việt Nam (TP.HCM & Hà Nội chiếm tỷ trọng lớn)
const VN_PROVINCES_WEIGHTED = [
  'TP. Hồ Chí Minh', 'TP. Hồ Chí Minh', 'TP. Hồ Chí Minh', 'TP. Hồ Chí Minh', 'TP. Hồ Chí Minh',
  'Hà Nội', 'Hà Nội', 'Hà Nội', 'Hà Nội',
  'Đà Nẵng', 'Đà Nẵng',
  'Hải Phòng', 'Bình Dương', 'Đồng Nai', 'Cần Thơ', 'Khánh Hòa', 'Quảng Ninh', 'Bắc Ninh', 'Nghệ An', 'Thanh Hóa'
];

const CHANNELS_WEIGHTED = [
  'Shopee Mall', 'Shopee Mall', 'Shopee Mall', 'Shopee Mall',
  'TikTok Shop', 'TikTok Shop', 'TikTok Shop',
  'Website D2C', 'Website D2C',
  'Lazada Mall', 'Cửa hàng POS'
];

const ORDER_STATUS_WEIGHTED = [
  'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED',
  'CANCELLED', 'RETURNED', 'PENDING_SHIP', 'VIP_PRIORITY'
];

const PAYMENT_METHODS = ['VIETQR', 'COD', 'MOMO', 'VNPAY', 'CREDIT_CARD'];
const PHONE_PREFIXES = ['090', '091', '098', '097', '038', '039', '079', '083', '086'];
const VN_BANKS = ['VCB', 'TCB', 'MBB', 'ACB', 'BIDV', 'VPB', 'CTG', 'TPB'];

// PRNG Xorshift32 tốc độ cực cao & tái lập chính xác (deterministic)
function createFastRng(seed = 20261118) {
  let x = seed | 0 || 123456789;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

const DOMAIN_PRESETS = [
  {
    id: 'vn_ecommerce',
    name: '🛒 Thương Mại Điện Tử Đa Kênh VN (customers · products · orders · order_items)',
    badge: '4 Bảng · Chuẩn E-Commerce VN',
    defaultRows: 120000,
    description:
      'Mô hình đơn hàng đa kênh Shopee/TikTok/POS với phân phối lệch Pareto theo tỉnh thành, trạng thái đơn, mã giảm giá và chi tiết mặt hàng (cố tình để thiếu Index thực chiến để bạn khám bệnh).'
  },
  {
    id: 'vn_fintech',
    name: '🏦 Ngân Hàng Số & Giao Dịch Chuyển Khoản VietQR (accounts · vietqr_txns · risk_flags)',
    badge: '3 Bảng · Core FinTech',
    defaultRows: 150000,
    description:
      'Sổ cái giao dịch chuyển tiền nhanh Napas 247 / VietQR giữa các ngân hàng VCB, TCB, MBB kèm điểm rủi ro AML/Fraud và cảnh báo thiết bị lạ.'
  }
];

// 8 Ca bệnh SQL kinh điển để Demo & Học sâu tối ưu DB
const PRESET_DIAGNOSTIC_CASES = [
  {
    id: 'case_ composite_esr',
    domain: 'vn_ecommerce',
    title: '🔥 Ca 1: Lọc Kênh + Trạng Thái + Sắp Xếp Doanh Thu (Thiếu Composite Index chuẩn ESR)',
    badge: 'Full Scan + Temp B-Tree Sort',
    description:
      'Câu truy vấn phổ biến nhất trên Dashboard vận hành: lọc tỉnh + trạng thái + khoảng ngày rồi ORDER BY total_amount DESC. Khi chưa có Index gộp theo quy tắc Equality ➔ Sort ➔ Range, SQLite phải quét toàn bộ bảng và tạo B-Tree tạm để sắp xếp!',
    sql: `SELECT id, customer_id, channel, province, status, total_amount, created_at
FROM orders
WHERE status = 'VIP_PRIORITY'
  AND province = 'TP. Hồ Chí Minh'
  AND created_at >= '2026-06-01'
ORDER BY total_amount DESC
LIMIT 50;`
  },
  {
    id: 'case_non_sargable_date',
    domain: 'vn_ecommerce',
    title: '⚠️ Ca 2: Bọc Hàm substr/strftime Quanh Cột Ngày Làm "Mù" Hoàn Toàn Index (Non-SARGable)',
    badge: 'SARGability Killer',
    description:
      'Rất nhiều dev viết substr(created_at, 1, 7) = "2026-10" hoặc strftime("%Y", created_at) = "2026". Dù cột created_at có gắn Index thì Engine vẫn buộc phải tính hàm trên từng dòng một!',
    sql: `SELECT channel, COUNT(*) AS order_cnt, SUM(total_amount) AS gross_rev
FROM orders
WHERE substr(created_at, 1, 7) = '2026-10'
  AND status = 'COMPLETED'
GROUP BY channel
ORDER BY gross_rev DESC;`
  },
  {
    id: 'case_select_star_covering',
    domain: 'vn_ecommerce',
    title: '📦 Ca 3: Thói Quen SELECT * Phá Vỡ Covering Index & Gây Đọc Ngẫu Nhiên I/O',
    badge: 'SELECT * + Wide Fetch',
    description:
      'Giao diện danh sách chỉ cần mã đơn, kênh và tổng tiền, nhưng câu SQL lấy SELECT * kéo theo cả ghi chú dài (shipping_note), làm mất khả năng đọc thẳng từ Covering Index.',
    sql: `SELECT *
FROM orders
WHERE channel = 'TikTok Shop'
  AND payment_method = 'VIETQR'
  AND total_amount > 2500000
ORDER BY created_at DESC
LIMIT 100;`
  },
  {
    id: 'case_deep_offset',
    domain: 'vn_ecommerce',
    title: '🐢 Ca 4: Phân Trang Sâu OFFSET 45000 LIMIT 20 (Càng Lật Trang Càng Chậm Cấp Số Nhân)',
    badge: 'Deep OFFSET Trap',
    description:
      'Dùng OFFSET 45000 bắt Database phải đọc, sắp xếp rồi vứt bỏ 45.000 dòng đầu tiên trước khi trả về 20 dòng! Giải pháp chuẩn Senior là Keyset / Seek Pagination.',
    sql: `SELECT id, customer_id, channel, total_amount, created_at
FROM orders
WHERE status = 'COMPLETED'
ORDER BY id DESC
LIMIT 20 OFFSET 45000;`
  },
  {
    id: 'case_unindexed_fk_join',
    domain: 'vn_ecommerce',
    title: '🔗 Ca 5: JOIN Bảng Lớn Thiếu Index Trên Khóa Ngoại (Unindexed Foreign Key)',
    badge: 'Join Scan Bottleneck',
    description:
      'SQLite và PostgreSQL KHÔNG tự động đánh Index cho cột khóa ngoại (Foreign Key)! Khi JOIN customers với orders theo customer_id mà thiếu Index, mỗi truy vấn thành thảm họa quét toàn bảng.',
    sql: `SELECT c.id, c.full_name, c.phone, c.tier, COUNT(o.id) AS total_orders, SUM(o.total_amount) AS ltv_vnd
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE c.tier = 'DIAMOND'
  AND c.province = 'Hà Nội'
GROUP BY c.id, c.full_name, c.phone, c.tier
ORDER BY ltv_vnd DESC
LIMIT 30;`
  },
  {
    id: 'case_correlated_subquery',
    domain: 'vn_ecommerce',
    title: '💣 Ca 6: N+1 Ngầm Bằng Correlated Subquery Ngay Trong Mệnh Đề SELECT',
    badge: 'Correlated N+1 SQL',
    description:
      'Đặt câu SELECT con phụ thuộc dòng ngoài ngay trong danh sách cột trả về khiến Engine lặp đi lặp lại truy vấn con cho từng khách hàng thỏa điều kiện.',
    sql: `SELECT c.id,
       c.full_name,
       c.phone,
       (SELECT SUM(o.total_amount) FROM orders o WHERE o.customer_id = c.id AND o.status = 'COMPLETED') AS paid_total
FROM customers c
WHERE c.province = 'Đà Nẵng'
  AND c.tier = 'DIAMOND'
LIMIT 40;`
  },
  {
    id: 'case_leading_wildcard',
    domain: 'vn_ecommerce',
    title: '🔍 Ca 7: Tìm Kiếm Chuỗi LIKE "%0988%" Có Ký Tự Đại Diện Ở Đầu',
    badge: 'Leading Wildcard %',
    description:
      'Dấu % ở đầu chuỗi làm cây B-Tree mất hoàn toàn thứ tự từ điển, buộc phải quét tuần tự từng bản ghi.',
    sql: `SELECT id, full_name, phone, email, province, tier
FROM customers
WHERE phone LIKE '%8889%'
  AND province = 'TP. Hồ Chí Minh'
LIMIT 50;`
  },
  {
    id: 'case_fintech_aml',
    domain: 'vn_fintech',
    title: '🏦 Ca 8 (FinTech): Truy Vết Giao Dịch VietQR Đáng Ngờ Giá Trị Lớn Giữa Đêm',
    badge: 'FinTech VietQR Scan',
    description:
      'Truy vấn rà soát giao dịch chuyển khoản liên ngân hàng có điểm rủi ro cao (risk_score >= 85) và số tiền >= 50 triệu VNĐ.',
    sql: `SELECT id, sender_account_id, receiver_bank, amount_vnd, risk_score, transfer_channel, created_at
FROM vietqr_txns
WHERE receiver_bank = 'TCB'
  AND transfer_channel = 'NAPAS_247'
  AND risk_score >= 85
  AND amount_vnd >= 50000000
ORDER BY amount_vnd DESC
LIMIT 50;`
  }
];

function seedEcommerceDatabase(db, targetOrderRows = 120000) {
  const startMs = performance.now();
  const orderCount = Math.max(5000, Math.min(550000, Number(targetOrderRows) || 120000));
  const customerCount = Math.max(2000, Math.min(60000, Math.round(orderCount / 6)));
  const productCount = 120;
  const itemCount = Math.min(200000, Math.round(orderCount * 0.5));
  const rng = createFastRng(202611);

  db.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS order_items;
    DROP TABLE IF EXISTS orders;
    DROP TABLE IF EXISTS products;
    DROP TABLE IF EXISTS customers;

    CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      cccd_number TEXT NOT NULL,
      province TEXT NOT NULL,
      tier TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      product_name TEXT NOT NULL,
      category TEXT NOT NULL,
      unit_price INTEGER NOT NULL,
      cost_price INTEGER NOT NULL
    );

    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      channel TEXT NOT NULL,
      province TEXT NOT NULL,
      status TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      total_amount INTEGER NOT NULL,
      discount_amount INTEGER NOT NULL,
      shipping_note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );

    CREATE TABLE order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      line_total INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    -- Cố tình gắn 1 cặp Index dư thừa (Redundant Prefix Index) trên customers để Schema Auditor bắt bệnh mẫu!
    CREATE INDEX idx_cust_prov ON customers(province);
    CREATE INDEX idx_cust_prov_tier ON customers(province, tier);
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    // 1. Seed Products (120 SKUs)
    const cats = ['Điện tử', 'Gia dụng', 'Mỹ phẩm', 'Thời trang', 'Thực phẩm sức khỏe', 'Phụ kiện số'];
    const prodStmt = db.prepare(
      'INSERT INTO products (id, sku, product_name, category, unit_price, cost_price) VALUES (?, ?, ?, ?, ?, ?)'
    );
    for (let i = 1; i <= productCount; i++) {
      const cat = cats[i % cats.length];
      const price = (Math.floor(rng() * 38) + 2) * 50000;
      prodStmt.run(
        i,
        `SKU-VN-${String(i).padStart(4, '0')}`,
        `${cat} Cao Cấp #${i}`,
        cat,
        price,
        Math.round(price * 0.62)
      );
    }

    // 2. Seed Customers bằng Batch 100 dòng/lần
    const tiers = ['STANDARD', 'STANDARD', 'STANDARD', 'SILVER', 'SILVER', 'GOLD', 'DIAMOND'];
    const custBatchSize = 100;
    const custPlaceholders = Array.from({ length: custBatchSize }, () => '(?,?,?,?,?,?,?,?)').join(',');
    const custBatchStmt = db.prepare(
      `INSERT INTO customers (id, full_name, phone, email, cccd_number, province, tier, created_at) VALUES ${custPlaceholders}`
    );
    const custSingleStmt = db.prepare(
      'INSERT INTO customers (id, full_name, phone, email, cccd_number, province, tier, created_at) VALUES (?,?,?,?,?,?,?,?)'
    );

    let cParams = [];
    for (let i = 1; i <= customerCount; i++) {
      const ln = VN_LAST_NAMES[(rng() * VN_LAST_NAMES.length) | 0];
      const mn = VN_MIDDLE_NAMES[(rng() * VN_MIDDLE_NAMES.length) | 0].trim();
      const fn = VN_FIRST_NAMES[(rng() * VN_FIRST_NAMES.length) | 0];
      const prefix = PHONE_PREFIXES[(rng() * PHONE_PREFIXES.length) | 0];
      const phone = `${prefix}${String(1000000 + ((rng() * 8999999) | 0))}`;
      const prov = VN_PROVINCES_WEIGHTED[(rng() * VN_PROVINCES_WEIGHTED.length) | 0];
      const tier = tiers[(rng() * tiers.length) | 0];
      const cccd = `07909${String(1000000 + i).slice(-7)}`;
      const mo = String(1 + ((rng() * 11) | 0)).padStart(2, '0');
      const dy = String(1 + ((rng() * 28) | 0)).padStart(2, '0');

      cParams.push(
        i,
        `${ln} ${mn} ${fn}`,
        phone,
        `khach${i}@vnmail.vn`,
        cccd,
        prov,
        tier,
        `2025-${mo}-${dy} 09:00:00`
      );

      if (cParams.length === custBatchSize * 8) {
        custBatchStmt.run(...cParams);
        cParams = [];
      }
    }
    for (let j = 0; j < cParams.length; j += 8) {
      custSingleStmt.run(...cParams.slice(j, j + 8));
    }

    // 3. Seed Orders (50k -> 500k dòng bằng Batch 125 dòng/lần => siêu tốc!)
    const ordBatchSize = 125;
    const ordPlaceholders = Array.from({ length: ordBatchSize }, () => '(?,?,?,?,?,?,?,?,?,?)').join(',');
    const ordBatchStmt = db.prepare(
      `INSERT INTO orders (id, customer_id, channel, province, status, payment_method, total_amount, discount_amount, shipping_note, created_at) VALUES ${ordPlaceholders}`
    );
    const ordSingleStmt = db.prepare(
      'INSERT INTO orders (id, customer_id, channel, province, status, payment_method, total_amount, discount_amount, shipping_note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)'
    );

    let oParams = [];
    for (let i = 1; i <= orderCount; i++) {
      // Zipf skew: 20% khách đầu tạo ra phần lớn đơn hàng
      const custId =
        rng() < 0.65
          ? 1 + ((rng() * Math.max(10, customerCount * 0.2)) | 0)
          : 1 + ((rng() * customerCount) | 0);
      const ch = CHANNELS_WEIGHTED[(rng() * CHANNELS_WEIGHTED.length) | 0];
      const prov = VN_PROVINCES_WEIGHTED[(rng() * VN_PROVINCES_WEIGHTED.length) | 0];
      const st = ORDER_STATUS_WEIGHTED[(rng() * ORDER_STATUS_WEIGHTED.length) | 0];
      const pay = PAYMENT_METHODS[(rng() * PAYMENT_METHODS.length) | 0];
      const amt = (1 + ((rng() * rng() * 95) | 0)) * 55000;
      const disc = rng() < 0.35 ? Math.round(amt * 0.1) : 0;
      const month = String(1 + ((rng() * 11) | 0)).padStart(2, '0');
      const day = String(1 + ((rng() * 28) | 0)).padStart(2, '0');
      const hour = String((rng() * 24) | 0).padStart(2, '0');
      const min = String((rng() * 60) | 0).padStart(2, '0');

      oParams.push(
        i,
        custId,
        ch,
        prov,
        st,
        pay,
        amt,
        disc,
        'Giao giờ hành chính, gọi trước 15 phút',
        `2026-${month}-${day} ${hour}:${min}:00`
      );

      if (oParams.length === ordBatchSize * 10) {
        ordBatchStmt.run(...oParams);
        oParams = [];
      }
    }
    for (let j = 0; j < oParams.length; j += 10) {
      ordSingleStmt.run(...oParams.slice(j, j + 10));
    }

    // 4. Seed Order Items (Batch 200 dòng/lần)
    const itemBatchSize = 200;
    const itemPlaceholders = Array.from({ length: itemBatchSize }, () => '(?,?,?,?,?)').join(',');
    const itemBatchStmt = db.prepare(
      `INSERT INTO order_items (id, order_id, product_id, quantity, line_total) VALUES ${itemPlaceholders}`
    );
    const itemSingleStmt = db.prepare(
      'INSERT INTO order_items (id, order_id, product_id, quantity, line_total) VALUES (?,?,?,?,?)'
    );

    let itParams = [];
    for (let i = 1; i <= itemCount; i++) {
      const ordId = 1 + ((rng() * orderCount) | 0);
      const prodId = 1 + ((rng() * productCount) | 0);
      const qty = 1 + ((rng() * 4) | 0);
      itParams.push(i, ordId, prodId, qty, qty * 250000);
      if (itParams.length === itemBatchSize * 5) {
        itemBatchStmt.run(...itParams);
        itParams = [];
      }
    }
    for (let j = 0; j < itParams.length; j += 5) {
      itemSingleStmt.run(...itParams.slice(j, j + 5));
    }

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    throw err;
  }

  db.exec('PRAGMA foreign_keys = ON;');
  const elapsedMs = Math.round(performance.now() - startMs);
  const totalGenerated = customerCount + productCount + orderCount + itemCount;

  return {
    domainId: 'vn_ecommerce',
    domainName: DOMAIN_PRESETS[0].name,
    primaryTable: 'orders',
    primaryRowCount: orderCount,
    totalRowsAcrossTables: totalGenerated,
    elapsedMs,
    rowsPerSec: Math.round((totalGenerated / Math.max(1, elapsedMs)) * 1000)
  };
}

function seedFintechDatabase(db, targetTxnRows = 150000) {
  const startMs = performance.now();
  const txnCount = Math.max(5000, Math.min(550000, Number(targetTxnRows) || 150000));
  const accountCount = Math.max(3000, Math.min(50000, Math.round(txnCount / 8)));
  const flagCount = Math.min(40000, Math.round(txnCount * 0.08));
  const rng = createFastRng(998877);

  db.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS risk_flags;
    DROP TABLE IF EXISTS vietqr_txns;
    DROP TABLE IF EXISTS accounts;

    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY,
      account_number TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      kyc_level INTEGER NOT NULL,
      home_bank TEXT NOT NULL,
      balance_vnd INTEGER NOT NULL
    );

    CREATE TABLE vietqr_txns (
      id INTEGER PRIMARY KEY,
      sender_account_id INTEGER NOT NULL,
      receiver_bank TEXT NOT NULL,
      transfer_channel TEXT NOT NULL,
      amount_vnd INTEGER NOT NULL,
      risk_score INTEGER NOT NULL,
      device_ip TEXT NOT NULL,
      memo TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (sender_account_id) REFERENCES accounts(id)
    );

    CREATE TABLE risk_flags (
      id INTEGER PRIMARY KEY,
      txn_id INTEGER NOT NULL,
      rule_code TEXT NOT NULL,
      severity TEXT NOT NULL,
      FOREIGN KEY (txn_id) REFERENCES vietqr_txns(id)
    );
  `);

  db.exec('BEGIN IMMEDIATE;');
  try {
    const accBatch = 125;
    const accPl = Array.from({ length: accBatch }, () => '(?,?,?,?,?,?,?)').join(',');
    const accStmt = db.prepare(
      `INSERT INTO accounts (id, account_number, owner_name, phone, kyc_level, home_bank, balance_vnd) VALUES ${accPl}`
    );
    const accOne = db.prepare(
      'INSERT INTO accounts (id, account_number, owner_name, phone, kyc_level, home_bank, balance_vnd) VALUES (?,?,?,?,?,?,?)'
    );

    let aBuf = [];
    for (let i = 1; i <= accountCount; i++) {
      const ln = VN_LAST_NAMES[(rng() * VN_LAST_NAMES.length) | 0];
      const fn = VN_FIRST_NAMES[(rng() * VN_FIRST_NAMES.length) | 0];
      const bank = VN_BANKS[(rng() * VN_BANKS.length) | 0];
      aBuf.push(
        i,
        `1903${String(10000000 + i)}`,
        `${ln} Minh ${fn}`,
        `090${String(1000000 + (i % 8999999))}`,
        1 + ((rng() * 3) | 0),
        bank,
        (5 + ((rng() * 500) | 0)) * 1000000
      );
      if (aBuf.length === accBatch * 7) {
        accStmt.run(...aBuf);
        aBuf = [];
      }
    }
    for (let j = 0; j < aBuf.length; j += 7) accOne.run(...aBuf.slice(j, j + 7));

    const channels = ['NAPAS_247', 'NAPAS_247', 'NAPAS_247', 'CITAD', 'INTERNAL_QR'];
    const txBatch = 125;
    const txPl = Array.from({ length: txBatch }, () => '(?,?,?,?,?,?,?,?,?)').join(',');
    const txStmt = db.prepare(
      `INSERT INTO vietqr_txns (id, sender_account_id, receiver_bank, transfer_channel, amount_vnd, risk_score, device_ip, memo, created_at) VALUES ${txPl}`
    );
    const txOne = db.prepare(
      'INSERT INTO vietqr_txns (id, sender_account_id, receiver_bank, transfer_channel, amount_vnd, risk_score, device_ip, memo, created_at) VALUES (?,?,?,?,?,?,?,?,?)'
    );

    let tBuf = [];
    for (let i = 1; i <= txnCount; i++) {
      const accId = 1 + ((rng() * accountCount) | 0);
      const rBank = VN_BANKS[(rng() * VN_BANKS.length) | 0];
      const ch = channels[(rng() * channels.length) | 0];
      const amt = (1 + ((rng() * rng() * 180) | 0)) * 1000000;
      const risk = rng() < 0.08 ? 80 + ((rng() * 20) | 0) : (rng() * 65) | 0;
      const mo = String(1 + ((rng() * 11) | 0)).padStart(2, '0');
      const dy = String(1 + ((rng() * 28) | 0)).padStart(2, '0');

      tBuf.push(
        i,
        accId,
        rBank,
        ch,
        amt,
        risk,
        `113.161.${(rng() * 250) | 0}.${1 + ((rng() * 250) | 0)}`,
        'Chuyen khoan thanh toan hoa don',
        `2026-${mo}-${dy} 23:15:00`
      );
      if (tBuf.length === txBatch * 9) {
        txStmt.run(...tBuf);
        tBuf = [];
      }
    }
    for (let j = 0; j < tBuf.length; j += 9) txOne.run(...tBuf.slice(j, j + 9));

    const flStmt = db.prepare(
      'INSERT INTO risk_flags (id, txn_id, rule_code, severity) VALUES (?,?,?,?)'
    );
    for (let i = 1; i <= flagCount; i++) {
      flStmt.run(i, 1 + ((rng() * txnCount) | 0), 'NIGHT_SPIKE_VELOCITY', i % 3 === 0 ? 'CRITICAL' : 'HIGH');
    }

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (_) {}
    throw err;
  }

  db.exec('PRAGMA foreign_keys = ON;');
  const elapsedMs = Math.round(performance.now() - startMs);
  const totalGenerated = accountCount + txnCount + flagCount;

  return {
    domainId: 'vn_fintech',
    domainName: DOMAIN_PRESETS[1].name,
    primaryTable: 'vietqr_txns',
    primaryRowCount: txnCount,
    totalRowsAcrossTables: totalGenerated,
    elapsedMs,
    rowsPerSec: Math.round((totalGenerated / Math.max(1, elapsedMs)) * 1000)
  };
}

function seedDomainDatabase(db, domainId = 'vn_ecommerce', rowCount = 120000) {
  if (domainId === 'vn_fintech') {
    return seedFintechDatabase(db, rowCount);
  }
  return seedEcommerceDatabase(db, rowCount);
}

module.exports = {
  DOMAIN_PRESETS,
  PRESET_DIAGNOSTIC_CASES,
  seedDomainDatabase
};
