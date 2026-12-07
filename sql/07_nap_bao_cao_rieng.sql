-- Nạp 2 loại file riêng (2026-12-07). Từ T11/2026 kế toán gửi trước file dữ liệu công nợ (chỉ sheet
-- Dulieutong của kỳ báo cáo); hàng vay, thu tiền, mục I biến động lấy từ file báo cáo gửi sau.
--   import_batch.loai = 'cong_no'  : chi tiết hóa đơn (file báo cáo đầy đủ kiểu cũ nạp loại này thì có luôn hàng vay, thu tiền)
--                     = 'bao_cao'  : chỉ hàng vay, thu tiền, mục I, số đối chiếu sheet BC
--   ky_bao_cao.import_bc_id        : batch đang cung cấp hàng vay / thu tiền của kỳ (null = dùng import_id như trước)
-- Kỳ trước để so sánh: file mới không có dòng kỳ trước → debt-api lấy từ batch của chính kỳ trước.
-- Chạy TRƯỚC khi deploy debt-api bản mới.
begin;

alter table app_debt.import_batch add column if not exists loai text not null default 'cong_no';
alter table app_debt.import_batch drop constraint if exists import_batch_loai_check;
alter table app_debt.import_batch add constraint import_batch_loai_check check (loai in ('cong_no', 'bao_cao'));

alter table app_debt.ky_bao_cao add column if not exists import_bc_id uuid references app_debt.import_batch(id);

commit;
