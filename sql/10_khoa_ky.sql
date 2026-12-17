-- Khoá kỳ báo cáo (2026-12-17): admin khoá kỳ đã chốt → mọi người (kể cả admin) chỉ xem, không cập nhật được.
--
-- debt-api đã chặn save_gt / review_gt / chuyen_hd / nạp file khi ky_bao_cao.khoa = true.
-- File này thêm lớp chặn trong DB để không có đường ghi nào lọt (kể cả gọi thẳng bằng service_role):
--   - giai_trinh: không thêm / sửa / xoá giải trình của kỳ đã khoá;
--   - chuyen_hd: không thêm / sửa / xoá hóa đơn chuyển tay của kỳ đã khoá;
--   - cong_no: không sửa dòng của kỳ đã khoá (chuyển hóa đơn đổi ten_nv).
--     Không chặn insert / delete: file kỳ sau có dòng kỳ trước, nạp lại kỳ sau xoá batch cũ (cascade).
--   - import_batch: không mở lần nạp mới cho kỳ đã khoá.
-- Ghi người khoá / lúc khoá vào ky_bao_cao.khoa_boi / khoa_luc.
-- Muốn sửa: admin mở khoá ở màn Quản trị → sửa → khoá lại.
-- Chạy file này trước, rồi deploy debt-api.
begin;

alter table app_debt.ky_bao_cao add column if not exists khoa_boi text;
alter table app_debt.ky_bao_cao add column if not exists khoa_luc timestamptz;

create or replace function app_debt.ky_da_khoa(p_ky text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select k.khoa from app_debt.ky_bao_cao k where k.ky = p_ky), false);
$$;
revoke all on function app_debt.ky_da_khoa(text) from public, anon, authenticated;

-- Dùng chung cho giai_trinh / chuyen_hd / import_batch (insert, update, delete) và cong_no (update).
create or replace function app_debt.tg_chan_ky_khoa()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and app_debt.ky_da_khoa(old.ky) then
    raise exception 'ky_da_khoa' using errcode = 'P0001';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and app_debt.ky_da_khoa(new.ky) then
    raise exception 'ky_da_khoa' using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function app_debt.tg_chan_ky_khoa() from public, anon, authenticated;

drop trigger if exists giai_trinh_chan_ky_khoa on app_debt.giai_trinh;
create trigger giai_trinh_chan_ky_khoa before insert or update or delete on app_debt.giai_trinh
  for each row execute function app_debt.tg_chan_ky_khoa();

drop trigger if exists chuyen_hd_chan_ky_khoa on app_debt.chuyen_hd;
create trigger chuyen_hd_chan_ky_khoa before insert or update or delete on app_debt.chuyen_hd
  for each row execute function app_debt.tg_chan_ky_khoa();

drop trigger if exists cong_no_chan_ky_khoa on app_debt.cong_no;
create trigger cong_no_chan_ky_khoa before update on app_debt.cong_no
  for each row execute function app_debt.tg_chan_ky_khoa();

drop trigger if exists import_batch_chan_ky_khoa on app_debt.import_batch;
create trigger import_batch_chan_ky_khoa before insert on app_debt.import_batch
  for each row execute function app_debt.tg_chan_ky_khoa();

commit;

-- Kiểm tra: các kỳ đã khoá
-- select ky, khoa, khoa_boi, khoa_luc from app_debt.ky_bao_cao order by ky desc;
