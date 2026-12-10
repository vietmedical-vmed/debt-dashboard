-- Gán lại sale giải trình theo nhóm sản phẩm của hóa đơn (2026-12-10).
-- Yêu cầu: hóa đơn Khớp UOC, Khớp Zimmer, NSK Arthrex của BV Hữu Nghị Việt Đức (BV0342) và Việt Đức CS2 (BV1843)
-- do PS Phạm Ngọc Tùng (Tùng Phạm) giải trình hết, không chia cho Phạm Văn Tuyên nữa.
--
-- Cách làm: file kế toán ghi tên NV theo người bán; nhóm sản phẩm của hóa đơn lấy từ app_sale.hoa_don_bovattu
-- (so_tai_lieu = cong_no.so_hd, cùng ma_kh). Hóa đơn có ít nhất 1 dòng thuộc nhóm sản phẩm trong app_debt.gan_sale
-- thì cong_no.ten_nv đổi sang sale được gán, tên kế toán giữ ở cong_no.ten_nv_goc.
-- Trigger chạy mỗi lần nạp file (import_rows), nên nạp lại kỳ vẫn giữ quy tắc. Chỉ áp dụng từ kỳ gan_sale.tu_ky.
-- Hóa đơn chưa có trong app_sale.hoa_don_bovattu lúc nạp thì giữ tên kế toán (thường là HĐ mới, nhóm A0).
-- Không cần deploy lại debt-api: debt-api đọc ten_nv như cũ.
begin;

create table if not exists app_debt.gan_sale (
  id            serial primary key,
  ma_kh         text not null,
  nhom_san_pham text not null,          -- app_sale.hoa_don_bovattu.nhom_san_pham
  ten_nv        text not null,          -- tên sale nhận giải trình, đúng như dm_ps.ten_ps / file kế toán
  tu_ky         text not null default '2026-11' check (tu_ky ~ '^\d{4}-\d{2}$'),
  ghi_chu       text,
  unique (ma_kh, nhom_san_pham)
);
alter table app_debt.gan_sale enable row level security;
revoke all on app_debt.gan_sale from public, anon, authenticated;
grant all on app_debt.gan_sale to service_role;
grant usage, select on all sequences in schema app_debt to service_role;

alter table app_debt.cong_no add column if not exists ten_nv_goc text;

insert into app_debt.gan_sale (ma_kh, nhom_san_pham, ten_nv, tu_ky, ghi_chu)
select kh, sp, 'Phạm Ngọc Tùng', '2026-11', 'Việt Đức: Tùng Phạm giải trình hết, không chia cho Tuyên Phạm (2026-12-10)'
from unnest(array['BV0342', 'BV1843']) kh, unnest(array['Khớp UOC', 'Khớp Zimmer', 'NSK Arthrex']) sp
on conflict (ma_kh, nhom_san_pham) do update set ten_nv = excluded.ten_nv, tu_ky = excluded.tu_ky, ghi_chu = excluded.ghi_chu;

-- Sale được gán cho 1 hóa đơn (null = giữ tên kế toán).
create or replace function app_debt.ten_nv_gan(p_ma_kh text, p_ky text, p_so_hd text)
returns text language sql stable security definer set search_path = '' as $$
  select g.ten_nv
  from app_debt.gan_sale g
  where g.ma_kh = p_ma_kh and p_ky >= g.tu_ky and p_so_hd is not null
    and exists (select 1 from app_sale.hoa_don_bovattu h
                where h.so_tai_lieu = p_so_hd and h.ma_kh = p_ma_kh and h.nhom_san_pham = g.nhom_san_pham)
  order by g.id
  limit 1
$$;
revoke all on function app_debt.ten_nv_gan(text, text, text) from public, anon, authenticated;

create or replace function app_debt.tg_cong_no_gan_sale()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  if exists (select 1 from app_debt.gan_sale g where g.ma_kh = new.ma_kh) then
    v := app_debt.ten_nv_gan(new.ma_kh, new.ky, new.so_hd);
    if v is not null and v is distinct from new.ten_nv then
      new.ten_nv_goc := new.ten_nv;
      new.ten_nv := v;
    end if;
  end if;
  return new;
end $$;
revoke all on function app_debt.tg_cong_no_gan_sale() from public, anon, authenticated;

drop trigger if exists cong_no_gan_sale on app_debt.cong_no;
create trigger cong_no_gan_sale before insert on app_debt.cong_no
  for each row execute function app_debt.tg_cong_no_gan_sale();

-- Áp cho dữ liệu đã nạp (kỳ >= tu_ky).
update app_debt.cong_no c
set ten_nv_goc = c.ten_nv, ten_nv = x.v
from (select id, app_debt.ten_nv_gan(ma_kh, ky, so_hd) v
      from app_debt.cong_no where ma_kh in (select ma_kh from app_debt.gan_sale)) x
where x.id = c.id and x.v is not null and x.v is distinct from c.ten_nv;

-- Giải trình đã lưu của sale cũ (vd Cao Văn Mậu mất HĐ 213 Khớp UOC): bỏ HĐ đã chuyển khỏi tích chọn, trừ số nợ
-- và số tiền dự kiến thu, để đơn vị vẫn "đã giải trình" (không bật "Cần cập nhật"). Đơn vị của sale nhận HĐ
-- (Phạm Ngọc Tùng) không sửa: số nợ tăng nên hiện "Cần cập nhật" để sale giải trình phần HĐ mới nhận.
-- Khóa HĐ giống hdKeys trong debt-api: so_hd|ngay_hd|ngay_den_han. Gộp ke_hoach giống buildTheoNhom.
do $$
declare
  g record; m record;
  ks text[]; v_du numeric; v_tn jsonb; sec jsonb; n text; chon jsonb; tien numeric; kh text; v_hd jsonb; v_tien numeric;
begin
  for g in
    select t.* from app_debt.giai_trinh t
    where exists (select 1 from app_debt.cong_no c join app_debt.ky_bao_cao b on b.ky = c.ky and b.import_id = c.import_id
                  where c.ten_nv_goc is not null and not c.loai_tru and c.ky = t.ky and c.ma_kh = t.ma_kh
                    and c.nganh_hang = t.nganh_hang
                    and t.nhom_gt = 'nv:' || lower(regexp_replace(trim(c.ten_nv_goc), '\s+', ' ', 'g')))
  loop
    -- HĐ đã chuyển khỏi đơn vị này (nhóm A1–A4: bắt buộc giải trình từ T11)
    select array_agg(coalesce(c.so_hd, '') || '|' || coalesce(c.ngay_hd::text, '') || '|' || coalesce(c.ngay_den_han::text, '')),
           coalesce(sum(c.con_no), 0)
      into ks, v_du
    from app_debt.cong_no c join app_debt.ky_bao_cao b on b.ky = c.ky and b.import_id = c.import_id
    where c.ten_nv_goc is not null and not c.loai_tru and c.ky = g.ky and c.ma_kh = g.ma_kh and c.nganh_hang = g.nganh_hang
      and g.nhom_gt = 'nv:' || lower(regexp_replace(trim(c.ten_nv_goc), '\s+', ' ', 'g'))
      and c.nhom_no in ('A1', 'A2', 'A3', 'A4');
    if ks is null then continue; end if;

    v_tn := g.theo_nhom;
    if v_tn is not null then
      for n in select unnest(array['A4', 'A3', 'A2', 'A1']) loop
        sec := v_tn -> n;
        if sec is null or jsonb_typeof(sec -> 'hd_chon') <> 'array' then continue; end if;
        select coalesce(jsonb_agg(x), '[]'::jsonb) into chon from jsonb_array_elements_text(sec -> 'hd_chon') x where x <> all (ks);
        select coalesce(sum(c.con_no), 0) into tien
        from app_debt.cong_no c join app_debt.ky_bao_cao b on b.ky = c.ky and b.import_id = c.import_id
        where c.ten_nv_goc is not null and c.ky = g.ky and c.ma_kh = g.ma_kh and c.nganh_hang = g.nganh_hang and c.nhom_no = n
          and (coalesce(c.so_hd, '') || '|' || coalesce(c.ngay_hd::text, '') || '|' || coalesce(c.ngay_den_han::text, ''))
              in (select jsonb_array_elements_text(sec -> 'hd_chon'));
        sec := jsonb_set(sec, '{hd_chon}', case when jsonb_array_length(chon) > 0 then chon else 'null'::jsonb end);
        sec := jsonb_set(sec, '{so_tien}', case when jsonb_array_length(chon) > 0
                 then to_jsonb(coalesce((sec ->> 'so_tien')::numeric, 0) - tien) else 'null'::jsonb end);
        v_tn := jsonb_set(v_tn, array[n], sec);
      end loop;
      -- Gộp lại ke_hoach / hd_chon / so_tien_du_kien như buildTheoNhom
      select string_agg(k || ' (' || coalesce(v_tn -> k ->> 'thang_du_kien', '—')
               || case when jsonb_typeof(v_tn -> k -> 'so_tien') = 'number'
                    then ' · ' || replace((round((v_tn -> k ->> 'so_tien')::numeric / 1e5) / 10)::float8::text, '.', ',') || ' tr'
                    else '' end
               || '): ' || (v_tn -> k ->> 'ke_hoach'), E'\n' order by o)
        into kh
      from unnest(array['A4', 'A3', 'A2', 'A1']) with ordinality u(k, o)
      where v_tn -> k ->> 'ke_hoach' is not null;
      select jsonb_agg(x order by o, i) into v_hd
      from unnest(array['A4', 'A3', 'A2', 'A1']) with ordinality u(k, o),
           jsonb_array_elements_text(case when jsonb_typeof(v_tn -> k -> 'hd_chon') = 'array' then v_tn -> k -> 'hd_chon' else '[]' end) with ordinality e(x, i);
      select sum((v_tn -> k ->> 'so_tien')::numeric) into v_tien
      from unnest(array['A4', 'A3', 'A2', 'A1']) k where jsonb_typeof(v_tn -> k -> 'so_tien') = 'number';
    else
      kh := g.ke_hoach;
      select jsonb_agg(x) into v_hd from jsonb_array_elements_text(coalesce(g.hd_chon, '[]')) x where x <> all (ks);
      v_tien := case when v_hd is null then null else g.so_tien_du_kien - (
        select coalesce(sum(c.con_no), 0) from app_debt.cong_no c join app_debt.ky_bao_cao b on b.ky = c.ky and b.import_id = c.import_id
        where c.ten_nv_goc is not null and c.ky = g.ky and c.ma_kh = g.ma_kh and c.nganh_hang = g.nganh_hang
          and (coalesce(c.so_hd, '') || '|' || coalesce(c.ngay_hd::text, '') || '|' || coalesce(c.ngay_den_han::text, ''))
              in (select jsonb_array_elements_text(coalesce(g.hd_chon, '[]')))) end;
    end if;

    update app_debt.giai_trinh set
      du_no_qua_han = case when du_no_qua_han is null then null else du_no_qua_han - v_du end,
      theo_nhom = v_tn, ke_hoach = kh, hd_chon = v_hd,
      so_tien_du_kien = case when v_hd is null then null else v_tien end
    where id = g.id;
    insert into app_debt.giai_trinh_log (giai_trinh_id, hanh_dong, noi_dung, nguoi)
    values (g.id, 'chuyen_hd', jsonb_build_object('bo_hd', to_jsonb(ks), 'tru_du_no', v_du,
            'ly_do', 'HĐ chuyển sang sale khác theo app_debt.gan_sale (sql/08)'), 'system');
  end loop;
end $$;

commit;

-- Kiểm tra: hóa đơn đã chuyển
-- select ky, ma_kh, ten_nv_goc, ten_nv, so_hd, nhom_no, con_no from app_debt.cong_no where ten_nv_goc is not null order by ky, ma_kh, so_hd;
