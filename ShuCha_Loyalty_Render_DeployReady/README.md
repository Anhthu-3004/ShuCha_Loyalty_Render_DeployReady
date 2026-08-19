# ShūChá Loyalty — Render Deploy Ready

## 1. Deploy nhanh bằng Render Blueprint

1. Đưa toàn bộ thư mục này lên một GitHub repository mới.
2. Vào Render và chọn **New → Blueprint**.
3. Chọn repository.
4. Render đọc `render.yaml` và tạo:
   - Web Service: `shucha-loyalty`
   - PostgreSQL: `shucha-loyalty-db`
5. Chờ build xong.
6. Mở URL HTTPS mà Render cấp.

> `render.yaml` đã cấu hình `DATABASE_URL`, `STAFF_PASSWORD`, `ADMIN_PASSWORD`.

## 2. Tài khoản nhân viên / quản trị

Mật khẩu được Render tự sinh và lưu trong Environment Variables.

- `STAFF_PASSWORD`: dùng cho màn Nhân viên.
- `ADMIN_PASSWORD`: dùng cho màn Quản trị.

Để xem mật khẩu: Render → Service → Environment.

## 3. QR cho khách

Sau khi deploy, mở:

`https://TEN-MIEN-RENDER-CUA-BAN/qr.png`

Đây là QR động trỏ tới trang chủ. Có thể tải ảnh QR đó để in tại quầy.

## 4. Quy tắc tích điểm

Mặc định:

`10.000đ = 1 điểm`

Số điểm = `floor(tổng tiền / 10.000)`.

## 5. Dữ liệu

Dữ liệu nằm trong PostgreSQL, không nằm trong filesystem của web service. Vì vậy restart/redeploy web không làm mất dữ liệu.

## 6. Lưu ý trước khi dùng thật

- Đổi mật khẩu nhân viên/quản trị sau khi deploy.
- Không chia sẻ `STAFF_PASSWORD` hoặc `ADMIN_PASSWORD` cho khách.
- Nên thêm đăng nhập tài khoản nhân viên riêng cho từng nhân viên trước khi triển khai quy mô lớn.
- Nếu cần tên miền riêng, có thể gắn custom domain trong Render.
