# 🗄️⚡ QueryRay Doctor — Máy Chụp X-Quang SQL, Sơ Đồ ER & Đua Index 500k Dòng VN (`:4220`)

> **Phòng Khám & Tối Ưu Hóa Hiệu Năng Cơ Sở Dữ Liệu Thực Chiến** — Giải phẫu cây thực thi `EXPLAIN QUERY PLAN`, bắt 10 bẫy Anti-Pattern kèm tự động viết lại câu SQL chuẩn SARGable, giả lập Index ảo theo quy tắc vàng **ESR (`Equality ➔ Sort ➔ Range`)**, bơm **500.000 dòng dữ liệu chuẩn Việt Nam** trong ~1 giây và xuất kịch bản **Zero-Downtime Migration** cho PostgreSQL / MySQL / SQLite.

## 🚀 Khởi chạy nhanh (Zero-Dependency Node.js v22 + C++ `node:sqlite`)

```powershell
cd d:\AI_App\sql-query-doctor
node server.js
# Hoặc click đúp start.bat ➔ Mở http://localhost:4220
```

Chạy kiểm định tự động đầu-cuối:
```powershell
npm test
```

## 🧩 4 Trạm Công Tác Chuyên Sâu

1. **🔬 X-Quang SQL & Đua Tốc Độ Index Ảo (`X-Ray & Benchmark Arena`)**:
   - Cây thực thi `EXPLAIN QUERY PLAN` phân màu trực quan (`FULL TABLE SCAN`, `TEMP B-TREE`, `INDEX SEEK`, `COVERING INDEX`).
   - Tự động phát hiện và viết lại các câu SQL làm "mù" Index (`substr`/`strftime` trên cột ngày, `SELECT *`, `OFFSET` sâu, `LIKE '%...'`, Correlated N+1 Subquery).
   - Đo tốc độ *Trước vs. Sau* độ phân giải nano-giây (`process.hrtime.bigint()`) ở chế độ **What-If an toàn** hoặc áp dụng trực tiếp vào Lab DB.
2. **🕸️ Sơ Đồ ER Tương Tác & Kiểm Toán Schema 4 Trục**:
   - Kéo-thả các bảng có đường nối khóa ngoại Bézier; tự động bắt **Khóa ngoại quên gắn Index**, **Index dư thừa trùng tiền tố bên trái** (kèm nút vá lỗi 1-Click) và **Cột dữ liệu nhạy cảm PII**.
3. **🇻🇳 Máy Bơm 500.000 Dòng Dữ Liệu VN & Nạp Tệp `.SQLITE` / `.DB` / `.SQL`**:
   - Bơm hàng trăm nghìn bản ghi Thương mại điện tử & Ngân hàng số VietQR với phân phối lệch Pareto thực tế trong tích tắc (~400k+ dòng/giây), hoặc kéo-thả trực tiếp file DB từ dự án khác vào khám bệnh.
4. **🛡️ Zero-Downtime Migration Studio**:
   - Sinh mã DDL không khóa bảng cho **PostgreSQL (`CREATE INDEX CONCURRENTLY`)**, **MySQL 8.0 (`ALGORITHM=INPLACE, LOCK=NONE`)** và **SQLite WAL** kèm kịch bản Rollback.
