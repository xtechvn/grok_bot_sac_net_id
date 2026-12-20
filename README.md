# Sắc Nét ID

**Ảnh thẻ chuẩn hồ sơ · by Rửa Ảnh Sắc Nét**

Ứng dụng web Phase 1: chuẩn hóa ảnh thẻ nộp cổng DVC / visa — xử lý **100% cục bộ** trên máy bạn (không gọi API AI trả phí), **khóa khuôn mặt 0% chỉnh sửa**, xuất file đúng dung lượng/tên tệp và tờ in 10×15 @ 300 DPI.

Cửa hàng: **Rửa Ảnh Sắc Nét · Số 3 Ao Sen, Hà Đông, Hà Nội · Hotline: 094 206 62 99**

---

## Yêu cầu

- Node.js **18+** (khuyến nghị 20 LTS)
- npm 9+

Thư mục làm việc trên máy Windows của chủ app:

`F:\GROK_PROJECT_SAC_NET_ID\PROJECT_APP\WEB_APP`

---

## Cài đặt & chạy (Windows PowerShell)

```powershell
cd F:\GROK_PROJECT_SAC_NET_ID\PROJECT_APP\WEB_APP

# (Tuỳ chọn) dùng đúng Node 20
# nvm install 20; nvm use 20

npm install
npm run generate:sample
copy .env.example .env

# Chế độ phát triển (API :3780 + Vite :5173)
npm run dev
```

Mở trình duyệt:

- App: http://127.0.0.1:5173  
- API health: http://127.0.0.1:3780/api/health  
- Admin KPI: http://127.0.0.1:5173/admin  

### Chạy production trên Windows

```powershell
cd F:\GROK_PROJECT_SAC_NET_ID\PROJECT_APP\WEB_APP
npm install
npm run generate:sample
npm run build
$env:NODE_ENV = "production"
npm start
```

Mở http://127.0.0.1:3780

---

## Cài đặt & chạy (Linux / macOS)

```bash
cd /path/to/WEB_APP
npm install
npm run generate:sample
cp .env.example .env
npm run dev
```

Production:

```bash
npm run build
NODE_ENV=production npm start
```

---

## Biến môi trường

| Biến | Mô tả |
|------|--------|
| `PORT` | Cổng server (mặc định `3780`) |
| `HMAC_SECRET` | Bí mật ký URL xem/tải ảnh (đổi khi triển khai) |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile — **bỏ trống = bỏ qua** khi chạy local |
| `RATE_LIMIT_MAX` | Số request/phút/IP (mặc định 60) |
| `SESSION_DIR` | Thư mục session tạm (mặc định OS temp) |
| `DATA_DIR` | Lưu KPI + đơn in |

Ảnh session **tự xóa sau 15 phút**. URL xem/tải có chữ ký HMAC, hết hạn sau **10 phút**.

---

## Kiểm thử

Chạy toàn bộ unit + integration tests:

```powershell
# Windows PowerShell
cd F:\GROK_PROJECT_SAC_NET_ID\PROJECT_APP\WEB_APP
npm test
```

```bash
# Linux / macOS
npm test
```

Suite gồm:

1. Magic-byte (chặn SVG/PDF giả JPG) + gỡ EXIF  
2. Signed URL hết hạn / bị sửa → `403`/`404`  
3. Xuất DS-160 `< 240 KB` (600×600) & GPLX `< 700 KB`, tên ≤ 20 ký tự  
4. Tờ in 300 DPI `10×15 cm` = `1181×1772 px`, đúng mm  
5. Chuẩn hóa SĐT `+84` / `84` / `0` + chặn đơn in trùng (idempotency)  
6. Rate limit `429` + KPI giờ Việt Nam (`+07:00`) + báo trả ảnh  
7. Face lock: vùng mặt không đổi pixel sau xử lý nền/áo/ánh sáng  

---

## Luồng người dùng (3 bước)

1. **Tải / Chụp ảnh** — HEIC/JPG/PNG/WEBP, nén phía client, ảnh mẫu thử ngay  
2. **Chuẩn hóa** — preset cổng, trang phục, nền, ánh sáng, checklist 5/5  
3. **Nhận ảnh** — tải file nộp online (miễn phí) + đặt in giao Hà Đông / lấy tại Ao Sen  

**Không** làm đẹp mặt, không sửa tóc, không cổng thanh toán trong Phase 1.

---

## Kiến trúc ngắn

- `server/` — Express API, xử lý ảnh (`sharp`), session TTL, KPI, đơn in  
- `client/` — React + Vite, mobile-first, tiếng Việt  
- `tests/` — Vitest + Supertest  

Mọi xử lý ảnh chạy local trên máy chủ app — **0 chi phí API AI bên ngoài**.


## Cập nhật QA đợt 2 (9 lỗi + Mobile/Performance)

- **AI xử lý ảnh 100% local (ONNX, CPU):** YuNet (khuôn mặt + 5 điểm mốc) và MODNet (tách nền chân dung). Model tự tải về `models/` khi `npm install` (postinstall) hoặc lần chạy đầu, có kiểm tra SHA-256: `npm run models`. Chạy được trên Windows x64 / Linux / macOS (Node ≥ 20.9).
- **Face Lock:** pixel trong elip khuôn mặt luôn giữ nguyên 100% so với ảnh gốc (chỉ cắt/thu phóng).
- **Checklist 5/5 đo thật:** mặt nhìn thẳng (góc nghiêng mắt, lệch mũi), tỷ lệ đầu/mắt theo từng cổng, ánh sáng (độ sáng, tương phản, cân trái/phải, cháy sáng), nền (độ lệch màu, viền), file (kích thước, JPEG, dung lượng, tên tệp). "Tự sửa nhanh" chỉnh thẳng, cắt lại, cân sáng ngoài mặt, thay nền rồi đo lại — không ép 5/5.
- **Tờ in 10×15 cm 300 DPI:** 3×4 xoay 90° (8 ảnh), 4×6 (4 ảnh), 3.5×4.5 (6 ảnh), 5×5 (2 ảnh); lề/khe luôn > 0, metadata density = 300.
- **Admin:** `/admin` có màn hình đăng nhập; `/api/admin/*` trả 401 nếu thiếu cookie HttpOnly (POST `/api/admin/login`) hoặc `Authorization: Bearer <ADMIN_TOKEN>`. Mật khẩu mặc định khi dev: `sacnet-admin-local` — **bắt buộc đặt `ADMIN_PASSWORD` khi chạy thật**. Tờ in của đơn được lưu riêng tại `DATA_DIR/orders/<orderId>/` trong `ORDER_PRINT_TTL_MS` (mặc định 24h); ảnh gốc khách vẫn xóa sau 15 phút.
- **Bảo mật:** `TRUST_PROXY` (mặc định `false`) — rate limit dùng `req.ip`, không tin header `X-Forwarded-For` giả. Turnstile: đặt `TURNSTILE_SECRET_KEY` + `TURNSTILE_SITE_KEY` để hiện widget.
- **Hiệu năng:** model nạp 1 lần (singleton), giới hạn `ONNX_MAX_CONCURRENCY` (mặc định 2), ảnh làm việc tối đa 1800 px; trang admin tách bundle (`React.lazy`); bật gzip (`compression`). `npm run build` in kích thước bundle; `npm test` in thời gian xử lý warm.
