# Công nợ Khối Ngoại khoa — Dashboard & giải trình

Web app thay cho quy trình "kế toán gửi file công nợ → quản lý email yêu cầu sale giải trình".
Kế toán gửi file như cũ; admin nạp file lên web; area manager giải trình từng khách hàng có nợ quá hạn
trên mức an toàn (A2–A4) của khu vực mình; quản lý duyệt hoặc trả lại ngay trên web; sale xem phần của mình.

Hướng dẫn triển khai từng bước: [docs/HUONG_DAN_TRIEN_KHAI.md](docs/HUONG_DAN_TRIEN_KHAI.md).

## Kiến trúc

Cùng chuẩn với ccdc-management, contract, sale-target:

```
Frontend (GitHub Pages)            Backend (Supabase nrfxymnfmjhbsgpipvkb)
┌────────────────────────┐         ┌──────────────────────────────────┐
│ dashboard/ (SPA)       │  HTTPS  │ Edge Functions                   │
│  React 18 + Tailwind   │ ──────► │  • debt-login (shared.users)     │
│  SheetJS đọc file xlsb │         │  • debt-api   (nghiệp vụ, quyền)  │
└────────────────────────┘         │ Postgres: schema app_debt         │
                                   └──────────────────────────────────┘
```

- File `.xlsb` được đọc ngay trên trình duyệt (`importer.js`), đối chiếu với sheet BC rồi mới tải lên.
- Mỗi lần nạp = 1 batch; kỳ báo cáo chỉ chuyển sang batch mới khi tải lên xong. Nạp lại cùng kỳ không làm mất giải trình.
- Mỗi batch chứa cả kỳ báo cáo và kỳ trước của cùng file, nên số so sánh khớp đúng báo cáo kế toán.

## Màn hình

| Tab | Ai dùng | Nội dung |
|---|---|---|
| Tổng quan | Tất cả | KPI, tiến độ giải trình, biến động dư nợ, cơ cấu nhóm nợ / nhóm KH, top 15 KH quá hạn |
| Giải trình | Area manager, quản lý, sale (xem) | Danh sách KH × sale có nợ A2–A4; popup hóa đơn A2–A4, giải trình + tháng dự kiến thu, duyệt / trả lại, lịch sử |
| Tổng hợp A1–A4 | Tất cả (số liệu theo quyền) | Nhóm nợ A4→A1 × KH, cột BU → team (dm_ps), cột giải trình (đã/chưa; từ kỳ T11/2026 bắt buộc cả A1), chi tiết giải trình, tháng dự kiến thu, xuất Excel |
| Theo sale | Tất cả | Dư nợ, tiến độ giải trình, số KH hẹn thu kỳ trước đã có tiền về theo sale |
| Hàng vay chưa xuất HĐ | Tất cả | Theo KH × sale, xem chứng từ, xuất Excel |
| Quản trị | Admin | Nạp file, hạn giải trình, khoá kỳ, xem phân quyền theo dm_ps, gắn tay / người duyệt riêng |

## Phân quyền (theo `shared.users.role` + danh mục PS `shared.dm_ps`)

Tên NV trong file kế toán = `dm_ps.ten_ps`.

| Role | Xem | Giải trình | Duyệt |
|---|---|---|---|
| admin | Tất cả | Mọi KH (thay khi chưa có area manager) | Tất cả · nạp file · cấu hình |
| manager | Tất cả | Mọi KH | Tất cả |
| area_manager | KH của các PS phụ trách: `dm_ps.bu_code` thuộc `users.bu`, `dm_ps.area` thuộc `users.scope` (tên miền; trống thì lấy `users.mien` MB/MN/BOTH). Miền nào BU có > 1 team Active (vd CH&CS Miền Nam) thì chỉ team của AM: team trên dòng `dm_ps` của chính AM, hoặc team trùng tên tài khoản (`CHCS 1 Miền Nam` ↔ `CHCS 1 MN`) | KH của các PS đó (sửa chung với PS) | — |
| product_manager | Ngành hàng theo `users.bu` (chcs/thnk/cttm, `all` = tất cả) | — | — |
| ps (sale) | Chỉ KH của mình: `dm_ps.ps` = `users.scope` (hoặc username), hoặc `dm_ps.ten_ps` = họ tên | KH của mình, sửa chung với area manager (từ 07/12/2026). Từ kỳ T11/2026 mỗi sale 1 đơn vị riêng; kỳ trước, đơn vị có cả KH của sale khác thì PS chỉ thấy hóa đơn của mình, tích chọn hóa đơn của sale khác được giữ nguyên khi lưu | — |
| purchasing | Không vào được | | |

Tài khoản area manager không dùng nữa (hiện: `thnk_manager`) khai báo ở `AM_EXCLUDE` trong `debt-api`.
Màn Quản trị có thể gắn tay tài khoản xem cho tên không có trong `dm_ps`, và chỉ định người duyệt riêng cho từng tên NV.
Số tổng toàn khối (biến động dư nợ, đối chiếu) chỉ trả về cho người xem được tất cả.

## Nội dung giải trình

Đơn vị giải trình: **kỳ × khách hàng × ngành hàng × nhóm**. **Từ kỳ T11/2026 nhóm = từng sale** (`TACH_SALE_TU` trong `debt-api`): KH có nhiều sale thì mỗi sale 1 giải trình riêng, sale và area manager phụ trách đều sửa được. Kỳ trước đó nhóm = area manager phụ trách sale (sale không có AM thì nhóm riêng của sale đó), đơn vị có nợ A2–A4 — mỗi đơn vị giải trình 1 lần: **Giải trình & kế hoạch xử lý** + **Tháng dự kiến thu** (`yyyy-mm`). Area manager phụ trách ít nhất 1 sale trong cặp thì giải trình cho cả cặp, nhưng chỉ thấy tên, số tiền, hóa đơn của sale mình phụ trách (số A2–A4 lúc lưu của cả cặp bị ẩn; cờ "Cần cập nhật" tính ở server). Popup hiện hóa đơn A1–A4. **Từ kỳ T11/2026 bắt buộc giải trình cả A1** (`A1_BAT_BUOC_TU` trong `config.js` và `debt-api`); kỳ trước đó giữ A2–A4.
Luồng phê duyệt **đang tắt** (`PHE_DUYET = false` ở `config.js` và `debt-api`): lưu giải trình = "Đã giải trình", area manager sửa lại được tới khi admin khoá kỳ.
Bật lại thì có: lưu nháp / gửi duyệt → admin hoặc manager duyệt hoặc trả lại (bắt buộc nhận xét).

## Cấu trúc

```
dashboard/                 → deploy GitHub Pages
  index.html
  assets/js/config.js      endpoint, nhóm nợ bắt buộc giải trình
  assets/js/importer.js    đọc file xlsb kế toán (chạy được cả Node để kiểm thử)
  assets/js/mock.js        backend giả cho chế độ demo (?demo=1)
  assets/js/data.js        tải + tổng hợp số liệu kỳ, bộ lọc chung
  assets/js/screens/*.js   tong-quan, giai-trinh, theo-sale, hang-vay, quan-tri
supabase/functions/debt-login, debt-api
sql/01_schema_app_debt.sql, sql/02_thang_du_kien.sql, sql/03_giai_trinh_kh_nganh.sql, sql/04_giai_trinh_nhom.sql … sql/10_khoa_ky.sql (chạy theo thứ tự số; sql/10: khoá kỳ — trigger chặn ghi giải trình / chuyển hóa đơn / nạp file cho kỳ đã khoá, lưu người + lúc khoá; sql/08: bảng app_debt.gan_sale gán lại sale giải trình theo nhóm sản phẩm của hóa đơn; sql/09: bảng app_debt.chuyen_hd lưu các hóa đơn admin chuyển tay sang sale khác khi file kế toán ghi nhầm tên, nạp lại cùng kỳ vẫn giữ)
```

## Chạy thử không cần máy chủ

```bash
python -m http.server 5178 --directory dashboard
```

Mở `http://localhost:5178/?demo=1`, đăng nhập `admin` (mật khẩu bất kỳ), vào **Quản trị** nạp file xlsb.
Sau đó đăng nhập `quanly`, `am_bac` / `am_nam` (area manager, giải trình) hoặc tên sale viết liền không dấu (ví dụ `nguyenthiduyen`, giải trình KH của mình).
Dữ liệu demo chỉ nằm trong IndexedDB của trình duyệt.
