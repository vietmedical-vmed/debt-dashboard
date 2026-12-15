-- Chuyển hóa đơn sang người giải trình khác khi file kế toán ghi nhầm tên sale (2026-12-15).
--
-- Admin chọn hóa đơn trong popup giải trình → debt-api action "chuyen_hd":
--   - cong_no.ten_nv đổi sang sale mới, tên kế toán giữ ở cong_no.ten_nv_goc (cột có từ sql/08);
--   - giải trình đã lưu của sale cũ: bỏ HĐ đã chuyển khỏi tích chọn, trừ số nợ / tiền dự kiến thu (vẫn "đã giải trình");
--   - mỗi lần chuyển ghi 1 dòng vào app_debt.chuyen_hd để NẠP LẠI CÙNG KỲ vẫn giữ (trigger bên dưới).
-- Khoá hóa đơn: kỳ × mã KH × ngành × số HĐ (T10, T11: mỗi khoá đúng 1 dòng công nợ).
-- Trigger chỉ đổi tên khi file nạp lại vẫn ghi đúng tên cũ (tu_nv): kế toán đã sửa file thì để nguyên file.
-- Chạy file này trước, rồi deploy debt-api.
begin;

create table if not exists app_debt.chuyen_hd (
  id          serial primary key,
  ky          text not null check (ky ~ '^\d{4}-\d{2}$'),
  ma_kh       text not null,
  nganh_hang  text not null,
  so_hd       text not null,
  tu_nv       text not null,          -- tên sale trước lần chuyển đầu tiên (sau quy tắc gan_sale nếu có)
  den_nv      text not null,          -- tên sale nhận hóa đơn, đúng như dm_ps.ten_ps
  ly_do       text,
  nguoi       text not null,
  luc         timestamptz not null default now(),
  unique (ky, ma_kh, nganh_hang, so_hd)
);
alter table app_debt.chuyen_hd enable row level security;
revoke all on app_debt.chuyen_hd from public, anon, authenticated;
grant all on app_debt.chuyen_hd to service_role;
grant usage, select on all sequences in schema app_debt to service_role;

create or replace function app_debt.tg_cong_no_chuyen_hd()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  select c.den_nv into v
  from app_debt.chuyen_hd c
  where c.ky = new.ky and c.ma_kh = new.ma_kh and c.nganh_hang = new.nganh_hang and c.so_hd = new.so_hd
    and lower(regexp_replace(trim(c.tu_nv), '\s+', ' ', 'g')) = lower(regexp_replace(trim(new.ten_nv), '\s+', ' ', 'g'));
  if v is not null and v is distinct from new.ten_nv then
    new.ten_nv_goc := coalesce(new.ten_nv_goc, new.ten_nv);
    new.ten_nv := v;
  end if;
  return new;
end $$;
revoke all on function app_debt.tg_cong_no_chuyen_hd() from public, anon, authenticated;

-- Tên trigger bắt đầu "cong_no_zz_" để chạy SAU cong_no_gan_sale (Postgres chạy trigger theo thứ tự tên):
-- chuyển tay của admin thắng quy tắc theo nhóm sản phẩm.
drop trigger if exists cong_no_zz_chuyen_hd on app_debt.cong_no;
create trigger cong_no_zz_chuyen_hd before insert on app_debt.cong_no
  for each row execute function app_debt.tg_cong_no_chuyen_hd();

commit;

-- Kiểm tra: các hóa đơn đã chuyển tay
-- select ky, ma_kh, nganh_hang, so_hd, tu_nv, den_nv, ly_do, nguoi, luc from app_debt.chuyen_hd order by luc desc;
