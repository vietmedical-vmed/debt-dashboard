// Supabase Edge Function: debt-api
// Verify token HMAC (do debt-login phát) rồi dispatch theo `action`. Body: { action, token, payload }.
//
// Deploy:
//   supabase functions deploy debt-api --no-verify-jwt --project-ref nrfxymnfmjhbsgpipvkb
//
// Phân quyền (role lấy từ shared.users, nằm trong token). Tên NV trong file kế toán = shared.dm_ps.ten_ps.
//   admin            : xem tất cả, nạp file, cấu hình, duyệt tất cả, sửa giải trình mọi KH
//   manager          : xem tất cả, duyệt tất cả
//   area_manager     : xem + giải trình KH của các PS mình phụ trách
//                      (dm_ps cùng bu_code với users.bu, area thuộc users.scope / users.mien)
//   product_manager  : xem theo ngành hàng (users.bu: chcs/thnk/cttm, "all" = tất cả)
//   ps (và role khác): xem KH của mình — dm_ps.ps = users.scope (hoặc username), hoặc dm_ps.ten_ps = họ tên.
//                      Từ 2026-12-07 sửa được giải trình của mọi đơn vị có KH của mình (cùng đơn vị với area manager).
// Đơn vị giải trình: kỳ × KH × ngành × nhóm. Trước TACH_SALE_TU nhóm = area manager phụ trách ("am:"), từ kỳ đó
// mỗi sale 1 đơn vị riêng ("nv:"), area manager sửa được đơn vị của các sale mình phụ trách.
// sale_map (màn Quản trị) bổ sung: gắn tay tài khoản cho tên NV không có trong dm_ps; chỉ định người duyệt riêng.

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

class HttpError extends Error {
  constructor(public code: string, public status = 400) { super(code); }
}

// ─── Token ─────────────────────────────────────────────────────────────
const enc = new TextEncoder();
function b64urlDecode(s: string) {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function hmac(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
type Session = { username: string; ho_ten: string; role: string; bu: string; mien: string; scope: string; exp: number };
async function verifyToken(token: string, secret: string): Promise<Session | null> {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [p, sig] = token.split(".");
  if (!timingSafeEqual(b64url(await hmac(secret, p)), sig || "")) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as Session;
    return s.exp && s.exp >= Math.floor(Date.now() / 1000) ? s : null;
  } catch { return null; }
}

// ─── Quyền ─────────────────────────────────────────────────────────────
type SaleMap = { ten_nv: string; username: string | null; nguoi_duyet: string | null };
type Perm = {
  role: string;
  all: boolean;               // xem tất cả
  bu: string[] | null;        // ngành hàng được xem (product_manager; null = không theo ngành)
  amNv: Set<string>;          // area_manager: tên PS phụ trách (chuẩn hoá) — xem + giải trình
  myNv: Set<string>;          // tên NV = chính mình (dm_ps hoặc gắn tay ở sale_map)
  selfNv: Set<string>;        // tên NV của mình mà không có area manager phụ trách → tự giải trình
  approveNv: Set<string>;     // tên NV mình là người duyệt (gán ở sale_map)
  canImport: boolean;
  approveAll: boolean;
  noAccess: boolean;
};

const normName = (s: unknown) => String(s ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const MIEN_CODE: Record<string, string[]> = {
  MB: ["Miền Bắc"], MN: ["Miền Nam"], MT: ["Miền Trung"], BOTH: ["Miền Bắc", "Miền Trung", "Miền Nam"], ALL: ["Miền Bắc", "Miền Trung", "Miền Nam"],
};
const MIEN_NAMES = ["Miền Bắc", "Miền Trung", "Miền Nam"];

// Miền area_manager phụ trách: users.scope ("Miền Bắc, Miền Trung"); nếu scope không phải tên miền thì lấy users.mien (MB/MN/BOTH).
function mienOfManager(s: Session): string[] {
  const fromScope = String(s.scope || "").split(/[,;|]/).map((x) => x.normalize("NFC").trim()).filter((x) => MIEN_NAMES.includes(x));
  if (fromScope.length) return fromScope;
  const out = new Set<string>();
  for (const c of String(s.mien || "").split(/[,;|]/).map((x) => x.trim().toUpperCase()).filter(Boolean)) {
    for (const m of MIEN_CODE[c] ?? []) out.add(m);
  }
  return [...out];
}

type PsRow = { ps: string | null; ten_ps: string | null; bu: string | null; bu_code: string | null; team: string | null; area: string | null; trang_thai?: string | null };

// "CHCS 1 Miền Nam" / "CHCS 1 MN" → "chcs1mn" để khớp tên tài khoản với tên team.
const compact = (v: unknown) => normName(v).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d")
  .replace(/mien bac/g, "mb").replace(/mien nam/g, "mn").replace(/mien trung/g, "mt").replace(/[^a-z0-9]/g, "");

type AmUser = { username: string; scope?: string | null; mien?: string | null; bu?: string | null; ho_ten?: string | null };
// PS mà 1 area manager phụ trách (tên đã chuẩn hoá):
//   - dm_ps cùng BU (users.bu) và thuộc miền phụ trách (users.scope / users.mien);
//   - nếu trong miền đó BU có > 1 team đang Active (vd CH&CS Miền Nam: CHCS 1 MN, CHCS 2 MN) thì chỉ lấy team của AM:
//     team trên dòng dm_ps của chính AM, nếu không có thì team trùng tên tài khoản (vd "CHCS 1 Miền Nam" ↔ "CHCS 1 MN").
//     Không xác định được team → không phụ trách PS nào ở miền đó (màn Quản trị báo "Chưa có area manager").
function managedPs(dir: PsRow[], u: AmUser): Set<string> {
  const bus = String(u.bu || "").split(/[,;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const own = psOfUser(dir, { username: u.username, scope: u.scope, ho_ten: u.ho_ten });
  const keys = [compact(u.ho_ten), compact(u.username)].filter(Boolean);
  const out = new Set<string>();
  for (const m of mienOfManager({ scope: u.scope, mien: u.mien } as Session)) {
    const rows = dir.filter((p) => (bus.includes("all") || bus.includes(String(p.bu_code || "").toLowerCase()))
      && String(p.area || "").normalize("NFC").trim() === m);
    const active = rows.filter((p) => String(p.trang_thai || "").toLowerCase() === "active");
    const teams = new Set((active.length ? active : rows).map((p) => String(p.team || "")));
    let allowed: Set<string> | null = null;
    if (teams.size > 1) {
      allowed = new Set(own.filter((p) => rows.includes(p)).map((p) => String(p.team || "")));
      if (!allowed.size) for (const t of teams) if (keys.includes(compact(t))) allowed.add(t);
    }
    for (const p of rows) if (p.ten_ps && (!allowed || allowed.has(String(p.team || "")))) out.add(normName(p.ten_ps));
  }
  return out;
}
// Tài khoản ↔ PS: dm_ps.ps = users.scope (chuẩn sale-target) hoặc = username, hoặc dm_ps.ten_ps = họ tên.
function psOfUser(dir: PsRow[], u: { username: string; scope?: string | null; ho_ten?: string | null }) {
  const keys = new Set([normName(u.scope), normName(u.username)].filter(Boolean));
  const hoTen = normName(u.ho_ten);
  return dir.filter((p) => keys.has(normName(p.ps)) || (!!hoTen && normName(p.ten_ps) === hoTen));
}

// Sale nhận được hóa đơn chuyển: tên PS trong dm_ps (đang Active trước), kèm BU / team để chọn.
function dsSale(dir: PsRow[]) {
  const out = new Map<string, { ten_nv: string; bu: string | null; team: string | null; area: string | null; active: boolean }>();
  for (const p of dir) {
    if (!p.ten_ps || !String(p.ten_ps).trim()) continue;
    const k = normName(p.ten_ps), active = String(p.trang_thai || "").toLowerCase() === "active";
    const cur = out.get(k);
    if (!cur || (active && !cur.active)) out.set(k, { ten_nv: String(p.ten_ps).trim(), bu: p.bu, team: p.team, area: p.area, active });
  }
  return [...out.values()].sort((a, b) => Number(b.active) - Number(a.active) || String(a.bu ?? "").localeCompare(String(b.bu ?? "")) || a.ten_nv.localeCompare(b.ten_nv, "vi"));
}

// Tài khoản area_manager không còn dùng — không tham gia phân quyền giải trình.
const AM_EXCLUDE = new Set(["thnk_manager"]);

type AmRow = { username: string; role: string; bu: string | null; scope: string | null; mien: string | null; ho_va_ten: string | null; active: boolean | null };
async function loadAms(db: SupabaseClient): Promise<AmRow[]> {
  const { data, error } = await db.schema("shared").from("users")
    .select("username, role, bu, scope, mien, ho_va_ten, active").eq("role", "area_manager");
  if (error) throw new Error(error.message);
  return ((data ?? []) as AmRow[]).filter((u) => u.active !== false && !AM_EXCLUDE.has(u.username));
}
// Tên PS (chuẩn hoá) → danh sách AM phụ trách.
function amCoverage(dir: PsRow[], ams: AmRow[]) {
  const cov = new Map<string, string[]>();
  for (const u of ams) {
    for (const k of managedPs(dir, { username: u.username, scope: u.scope, mien: u.mien, bu: u.bu, ho_ten: u.ho_va_ten })) {
      cov.set(k, [...(cov.get(k) ?? []), u.username]);
    }
  }
  return cov;
}

async function getPerm(db: SupabaseClient, s: Session): Promise<{ perm: Perm; map: SaleMap[]; dir: PsRow[]; cov: Map<string, string[]>; ams: AmRow[] }> {
  const [{ data, error }, { data: dirData, error: e2 }] = await Promise.all([
    db.schema("app_debt").from("sale_map").select("ten_nv, username, nguoi_duyet"),
    db.schema("shared").from("dm_ps").select("ps, ten_ps, bu, bu_code, team, area, trang_thai"),
  ]);
  if (error) throw new Error(error.message);
  if (e2) throw new Error(e2.message);
  const map = (data ?? []) as SaleMap[];
  const dir = (dirData ?? []) as PsRow[];
  const role = (s.role || "").toLowerCase();
  const me = s.username;
  const buList = String(s.bu || "").split(/[,;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const perm: Perm = {
    role,
    all: role === "admin" || role === "manager",
    bu: null,
    amNv: new Set(),
    myNv: new Set([
      ...map.filter((m) => m.username === me).map((m) => normName(m.ten_nv)),
      ...psOfUser(dir, { username: me, scope: s.scope, ho_ten: s.ho_ten }).map((p) => normName(p.ten_ps)),
    ].filter(Boolean)),
    approveNv: new Set(map.filter((m) => m.nguoi_duyet === me).map((m) => normName(m.ten_nv))),
    selfNv: new Set(),
    canImport: role === "admin",
    approveAll: role === "admin" || role === "manager",
    noAccess: role === "purchasing",
  };
  if (role === "product_manager") {
    if (!buList.length || buList.includes("all")) perm.all = true;
    else perm.bu = buList;
  }
  if (role === "area_manager" && !AM_EXCLUDE.has(me)) {
    perm.amNv = managedPs(dir, { username: me, scope: s.scope, mien: s.mien, bu: s.bu, ho_ten: s.ho_ten });
  }
  // Phạm vi mọi area manager: dùng để chia nhóm giải trình và xác định sale tự giải trình.
  const ams = await loadAms(db);
  const cov = amCoverage(dir, ams);
  // Sale không có area manager phụ trách (vd CTTM Miền Nam) thì tự giải trình KH của mình.
  for (const n of perm.myNv) if (!cov.has(n)) perm.selfNv.add(n);
  return { perm, map, dir, cov, ams };
}

function canSee(p: Perm, row: { bu?: string | null; ten_nv: string }) {
  if (p.noAccess) return false;
  if (p.all) return true;
  if (p.bu && row.bu && p.bu.includes(row.bu)) return true;
  const n = normName(row.ten_nv);
  return p.amNv.has(n) || p.myNv.has(n) || p.approveNv.has(n);
}


// Người duyệt: admin, manager, hoặc người được chỉ định ở sale_map.
function canApprove(p: Perm, tenNv: string) {
  return p.approveAll || p.approveNv.has(normName(tenNv));
}

// ─── Utils ─────────────────────────────────────────────────────────────
async function fetchAll(build: (from: number, to: number) => any): Promise<any[]> {
  const PAGE = 1000;
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}
const KY_RE = /^\d{4}-\d{2}$/;
const needKy = (ky: unknown) => { if (typeof ky !== "string" || !KY_RE.test(ky)) throw new HttpError("bad_ky"); return ky; };
const str = (v: unknown, max = 2000) => (v == null || v === "" ? null : String(v).slice(0, max));
const dateOrNull = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
// Nhóm nợ bắt buộc giải trình: A2–A4; từ kỳ A1_BAT_BUOC_TU bắt buộc cả A1.
// Phải khớp NHOM_GIAI_TRINH + A1_BAT_BUOC_TU trong dashboard/assets/js/config.js.
const NHOM_GT_GOC = ["A2", "A3", "A4"];
const A1_BAT_BUOC_TU = "2026-11";
// Từ kỳ này mỗi sale 1 đơn vị giải trình riêng, kể cả KH có nhiều sale (quyết định 2026-12-07).
const TACH_SALE_TU = "2026-11";
const nhomGt = (ky: string) => (ky >= A1_BAT_BUOC_TU ? ["A1", ...NHOM_GT_GOC] : NHOM_GT_GOC);
// Hóa đơn hiện trong popup giải trình: A1–A4 (A1 bắt buộc hay không tùy kỳ).
const HD_GT = ["A1", "A2", "A3", "A4"];
const thangOk = (v: unknown) => {
  const t = String(v || "");
  return KY_RE.test(t) && Number(t.slice(5)) >= 1 && Number(t.slice(5)) <= 12 ? t : null;
};
const trText = (v: number) => String(Math.round(v / 1e5) / 10).replace(".", ",") + " tr";
// Giải trình theo nhóm nợ (2026-11-17): mỗi nhóm A1–A4 đang có nợ của đơn vị = 1 phần
// { ke_hoach, thang_du_kien, hd_chon, so_tien }. Nhóm trong nhomGt(kỳ) bắt buộc; còn lại (A1 trước kỳ áp dụng)
// không bắt buộc, trừ khi đơn vị chỉ có A1.
// Trả thêm các cột tổng hợp (ke_hoach gộp, tháng sớm nhất, tổng tiền, mọi hóa đơn) cho màn / báo cáo cũ.
const NHOM_ORDER = ["A4", "A3", "A2", "A1"];
// Giải trình kèm hóa đơn chuyển sang (2026-12-15): sec.kem = [{ tu_nv, ke_hoach, thang_du_kien, hd, hd_chon, so_tien }].
// Hóa đơn chuyển từ sale khác mang theo giải trình + tháng dự kiến thu của sale cũ (hd = mọi HĐ được giải trình,
// hd_chon = HĐ tính tiền thu). Người giải trình mới không sửa phần này; HĐ trong kem không tích được ở phần chính.
const kemOf = (sec: any): any[] => (sec && Array.isArray(sec.kem) ? sec.kem : []);
// Giữ phần kèm còn hợp lệ: chỉ HĐ còn trong nhóm n của đơn vị, tính lại tiền theo còn nợ hiện tại.
function locKem(kem: any[], n: string, hdRows: any[], keys: string[]) {
  const conNo = new Map<string, number>();
  hdRows.forEach((r, i) => { if (r.nhom_no === n) conNo.set(keys[i], Number(r.con_no || 0)); });
  return kem.map((e) => {
    const hd = (Array.isArray(e.hd) ? e.hd : []).filter((k: string) => conNo.has(k));
    const chon = (Array.isArray(e.hd_chon) ? e.hd_chon : []).filter((k: string) => conNo.has(k));
    return { ...e, hd, hd_chon: chon.length ? chon : null, so_tien: chon.length ? chon.reduce((t: number, k: string) => t + (conNo.get(k) ?? 0), 0) : null };
  }).filter((e) => e.hd.length);
}
function buildTheoNhom(hdRows: any[], keys: string[], input: any, QUA_HAN: string[], curTn: any = null) {
  const present = NHOM_ORDER.filter((n) => hdRows.some((r) => r.nhom_no === n && Number(r.con_no || 0) > 0.5));
  const out: Record<string, any> = {};
  const missing: string[] = [];
  // Nhóm mà mọi HĐ còn nợ đều đã có giải trình kèm → phần chính không bắt buộc.
  const phuKin = (n: string, kem: any[]) => {
    const ks = new Set(kem.flatMap((e) => e.hd));
    return kem.length > 0 && hdRows.every((r, i) => r.nhom_no !== n || Number(r.con_no || 0) <= 0.5 || ks.has(keys[i]));
  };
  for (const n of present) {
    const src = input && typeof input === "object" ? input[n] || {} : {};
    const kem = locKem(kemOf(curTn?.[n]), n, hdRows, keys);
    const kemHd = new Set(kem.flatMap((e) => e.hd));
    const want = new Set(Array.isArray(src.hd_chon) ? src.hd_chon.slice(0, 2000).map((x: unknown) => String(x).slice(0, 300)) : []);
    const chon: string[] = [];
    let tien = 0;
    hdRows.forEach((r, i) => { if (r.nhom_no === n && want.has(keys[i]) && !kemHd.has(keys[i])) { chon.push(keys[i]); tien += Number(r.con_no || 0); } });
    const sec: any = { ke_hoach: str(src.ke_hoach), thang_du_kien: thangOk(src.thang_du_kien), hd_chon: chon.length ? chon : null, so_tien: chon.length ? tien : null };
    if (kem.length) sec.kem = kem;
    if (sec.ke_hoach || sec.thang_du_kien || sec.hd_chon || kem.length) out[n] = sec;
    if (QUA_HAN.includes(n) && !phuKin(n, kem)) for (const f of ["ke_hoach", "thang_du_kien"]) if (!sec[f]) missing.push(n + "." + f);
  }
  // Chỉ có A1: phải nhập đủ phần A1.
  if (!present.some((n) => QUA_HAN.includes(n)) && present.includes("A1") && !phuKin("A1", kemOf(out.A1))) {
    for (const f of ["ke_hoach", "thang_du_kien"]) if (!out.A1 || !out.A1[f]) missing.push("A1." + f);
  }
  return { ...mergeTheoNhom(out), missing };
}
// Gộp phần cùng tháng dự kiến thu trong 1 nhóm nợ (quyết định 2026-12-15: cùng tháng, cùng KH thì gộp làm 1):
// các phần kèm cùng tháng gộp với nhau; phần kèm cùng tháng với phần chính gộp vào phần chính (người giải trình sửa được).
const uniqJoin = (list: unknown[], sep: string) => [...new Set(list.map((x) => String(x ?? "").trim()).filter(Boolean))].join(sep) || null;
function gopKem(sec: any) {
  const kem = kemOf(sec);
  if (!kem.length) return sec;
  const byThang = new Map<string, any[]>();
  for (const e of kem) { const t = e.thang_du_kien ?? ""; byThang.set(t, [...(byThang.get(t) ?? []), e]); }
  const out = { ...sec };
  const kemMoi: any[] = [];
  for (const [t, list] of byThang) {
    const chon = [...new Set(list.flatMap((e) => e.hd_chon || []))] as string[];
    const tien = list.reduce((x, e) => x + (e.so_tien != null ? Number(e.so_tien) : 0), 0);
    if (t && t === out.thang_du_kien) {
      const main: string[] = out.hd_chon || [];
      const all = [...main, ...chon.filter((k) => !main.includes(k))];
      out.hd_chon = all.length ? all : null;
      out.so_tien = all.length ? Number(out.so_tien || 0) + tien : null;
      out.ke_hoach = uniqJoin([out.ke_hoach, ...list.map((e) => e.ke_hoach)], "\n");
      continue;
    }
    if (list.length === 1) { kemMoi.push(list[0]); continue; }
    kemMoi.push({
      tu_nv: uniqJoin(list.map((e) => e.tu_nv), ", "), ke_hoach: uniqJoin(list.map((e) => e.ke_hoach), "\n"), thang_du_kien: t || null,
      hd: [...new Set(list.flatMap((e) => e.hd || []))], hd_chon: chon.length ? chon : null, so_tien: chon.length ? tien : null,
    });
  }
  if (kemMoi.length) out.kem = kemMoi; else delete out.kem;
  return out;
}
// Cột tổng hợp từ các phần theo nhóm (kể cả phần kèm): ke_hoach gộp, tháng sớm nhất, mọi hóa đơn đã chọn, tổng tiền.
function mergeTheoNhom(out: Record<string, any>) {
  for (const n of NHOM_ORDER) if (out[n]) out[n] = gopKem(out[n]);
  const secs = NHOM_ORDER.filter((n) => out[n]);
  const parts = secs.flatMap((n) => [{ n, ...out[n] }, ...kemOf(out[n]).map((e) => ({ n, ...e }))]);
  const months = parts.map((x) => x.thang_du_kien).filter(Boolean).sort();
  const allChon = parts.flatMap((x) => x.hd_chon || []);
  const sumTien = parts.reduce((t, x) => t + (x.so_tien || 0), 0);
  return {
    theo_nhom: secs.length ? out : null,
    ke_hoach: parts.filter((x) => x.ke_hoach).map((x) => x.n + " (" + (x.thang_du_kien || "—") + (x.so_tien != null ? " · " + trText(x.so_tien) : "")
      + "): " + x.ke_hoach).join("\n") || null,
    thang_du_kien: months[0] ?? null,
    hd_chon: allChon.length ? allChon : null,
    so_tien_du_kien: allChon.length ? sumTien : null,
  };
}

// Bỏ các hóa đơn đã chuyển sang sale khác khỏi 1 giải trình đã lưu: gỡ tích chọn, trừ tiền dự kiến thu.
// conNo: khoá HĐ → còn nợ hiện tại; het: nhóm nợ không còn HĐ nào sau khi chuyển → bỏ phần giải trình nhóm đó.
// nhomOfKey: khoá HĐ → nhóm nợ; tuNv: tên người giải trình cũ (ghi vào phần kèm mang sang).
// Trả { upd: cột cần cập nhật (null nếu không đổi), mang: { nhóm → [phần kèm] } giải trình đi theo HĐ sang đơn vị mới }.
function boHdKhoiGt(g: any, moved: Set<string>, conNo: Map<string, number>, het: Set<string>, nhomOfKey: Map<string, string>, tuNv: string) {
  const tru = (list: string[]) => list.filter((k) => moved.has(k)).reduce((t, k) => t + (conNo.get(k) ?? 0), 0);
  const mang: Record<string, any[]> = {};
  const add = (n: string, e: any) => { if (e.hd.length) (mang[n] = mang[n] || []).push(e); };
  if (g.theo_nhom && typeof g.theo_nhom === "object") {
    let doi = false;
    const out: Record<string, any> = {};
    for (const n of NHOM_ORDER) {
      const sec = g.theo_nhom[n];
      if (!sec) continue;
      // Phần chính: mọi HĐ nhóm n chuyển đi mang theo giải trình + tháng của nhóm (tiền theo HĐ đã tích).
      const mv = [...moved].filter((k) => nhomOfKey.get(k) === n);
      const old: string[] = Array.isArray(sec.hd_chon) ? sec.hd_chon : [];
      const kemOld = kemOf(sec);
      const kemHd = new Set(kemOld.flatMap((e) => e.hd || []));
      const mvChinh = mv.filter((k) => !kemHd.has(k));
      if (mvChinh.length && (sec.ke_hoach || sec.thang_du_kien)) {
        const chonMv = old.filter((k) => moved.has(k));
        add(n, { tu_nv: tuNv, ke_hoach: sec.ke_hoach ?? null, thang_du_kien: sec.thang_du_kien ?? null, hd: mvChinh,
          hd_chon: chonMv.length ? chonMv : null, so_tien: chonMv.length ? tru(old) : null });
      }
      // Phần kèm (từ lần chuyển trước) đi tiếp theo HĐ, giữ tên người giải trình gốc.
      const kem: any[] = [];
      for (const e of kemOld) {
        const hd: string[] = Array.isArray(e.hd) ? e.hd : [], ch: string[] = Array.isArray(e.hd_chon) ? e.hd_chon : [];
        if (!hd.some((k) => moved.has(k))) { kem.push(e); continue; }
        doi = true;
        const chMv = ch.filter((k) => moved.has(k));
        add(n, { ...e, hd: hd.filter((k) => moved.has(k)), hd_chon: chMv.length ? chMv : null, so_tien: chMv.length ? tru(ch) : null });
        const hdCon = hd.filter((k) => !moved.has(k)), chCon = ch.filter((k) => !moved.has(k));
        if (hdCon.length) kem.push({ ...e, hd: hdCon, hd_chon: chCon.length ? chCon : null, so_tien: chCon.length ? Number(e.so_tien || 0) - tru(ch) : null });
      }
      if (het.has(n)) { doi = true; continue; }
      const chon = old.filter((k) => !moved.has(k));
      if (chon.length !== old.length) doi = true;
      const ns: any = chon.length === old.length ? { ...sec } : { ...sec, hd_chon: chon.length ? chon : null, so_tien: chon.length ? Number(sec.so_tien || 0) - tru(old) : null };
      if (kem.length) ns.kem = kem; else delete ns.kem;
      out[n] = ns;
    }
    return { upd: doi ? mergeTheoNhom(out) : null, mang };
  }
  const old: string[] = Array.isArray(g.hd_chon) ? g.hd_chon : [];
  const chon = old.filter((k) => !moved.has(k));
  if (chon.length === old.length) return { upd: null, mang };
  return { upd: { hd_chon: chon.length ? chon : null, so_tien_du_kien: chon.length ? Number(g.so_tien_du_kien || 0) - tru(old) : null }, mang };
}
// Thêm phần kèm mang sang vào theo_nhom của đơn vị nhận (gộp với phần kèm cùng người, cùng nội dung, cùng tháng).
function themKem(tn: any, mang: Record<string, any[]>) {
  const out: Record<string, any> = { ...(tn && typeof tn === "object" ? tn : {}) };
  for (const [n, list] of Object.entries(mang)) {
    const sec = out[n] ? { ...out[n] } : { ke_hoach: null, thang_du_kien: null, hd_chon: null, so_tien: null };
    const kem = kemOf(sec).map((e) => ({ ...e }));
    for (const e of list) {
      const same = kem.find((x) => x.tu_nv === e.tu_nv && x.ke_hoach === e.ke_hoach && x.thang_du_kien === e.thang_du_kien);
      if (!same) { kem.push({ ...e }); continue; }
      same.hd = [...new Set([...(same.hd || []), ...e.hd])];
      const ch = [...new Set([...(same.hd_chon || []), ...(e.hd_chon || [])])];
      same.so_tien = ch.length ? Number(same.so_tien || 0) + Number(e.so_tien || 0) : null;
      same.hd_chon = ch.length ? ch : null;
    }
    sec.kem = kem;
    out[n] = sec;
  }
  return mergeTheoNhom(out);
}

// Khoá hóa đơn để lưu danh sách đã tích chọn: số HĐ | ngày HĐ | đến hạn, trùng thì thêm #n theo thứ tự hiện.
// Phải khớp hdKeys() trong dashboard/assets/js/screens/giai-trinh.js.
function hdKeys(rows: any[]) {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [r.so_hd ?? "", r.ngay_hd ?? "", r.ngay_den_han ?? ""].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? base + "#" + n : base;
  });
}
// Tạm tắt luồng phê duyệt (2026-11-11): lưu giải trình = "Đã giải trình", sửa lại được tới khi khoá kỳ.
// Bật lại: đặt true + đổi PHE_DUYET trong dashboard/assets/js/config.js.
const PHE_DUYET = false;

async function getKyRow(db: SupabaseClient, ky: string) {
  const { data, error } = await db.schema("app_debt").from("ky_bao_cao").select("*").eq("ky", ky).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// Cột được phép ghi khi nạp file (chống client gửi cột lạ).
const COLS: Record<string, string[]> = {
  cong_no: ["ky", "loai_hinh", "khu_vuc", "ma_kh", "ten_kh", "ten_nv", "gia_tri_hd", "da_thanh_toan", "con_no", "ngay_hd", "so_hd",
    "ngay_hop_dong", "so_hop_dong", "lan_tt", "so_ngay_den_han", "ngay_den_han", "so_ngay_qua_han", "khay", "nganh_hang", "bu",
    "nhom_no", "khong_chung_tu", "hop_dong_ban", "bbbg", "bb_doi_chieu", "ghi_chu", "note", "loai_tru"],
  hang_vay: ["khay", "thang_xuat", "chung_tu", "ma_kh", "ten_kh", "ma_hang", "ten_hang", "dvt", "sl", "don_gia", "gia_tri", "ten_nv",
    "nganh_hang", "bu", "ghi_chu"],
  thu_tien: ["ky", "ma_kh", "ten_kh", "ten_nv", "nganh_hang", "bu", "so_tien", "so_ct"],
};

// ─── Tên khách hàng hiển thị = shared.dm_khach_hang.customer_alias (join customer_id = mã KH) ───
async function aliasById(db: SupabaseClient, ids: string[]) {
  const out = new Map<string, string>();
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await db.schema("shared").from("dm_khach_hang")
      .select("customer_id, customer_alias").in("customer_id", list.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const d of data ?? []) if (d.customer_alias && String(d.customer_alias).trim()) out.set(d.customer_id, String(d.customer_alias).trim());
  }
  return out;
}
// Hàng vay không có mã KH: khớp tên với dòng công nợ cùng kỳ (→ mã KH), không được thì khớp customer_name.
async function aliasByName(db: SupabaseClient, names: string[]) {
  const out = new Map<string, string>();
  const list = [...new Set(names.filter(Boolean))];
  for (let i = 0; i < list.length; i += 100) {
    const { data, error } = await db.schema("shared").from("dm_khach_hang")
      .select("customer_name, customer_alias").in("customer_name", list.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const d of data ?? []) {
      const k = normName(d.customer_name);
      if (d.customer_alias && String(d.customer_alias).trim() && !out.has(k)) out.set(k, String(d.customer_alias).trim());
    }
  }
  return out;
}

// ─── Đơn vị giải trình: kỳ × KH × ngành hàng × nhóm giải trình (người phụ trách) ───
const pairKey = (ma: unknown, nganh: unknown) => String(ma ?? "") + "\u0001" + String(nganh ?? "");
const unitKey = (ma: unknown, nganh: unknown, nhom: unknown) => pairKey(ma, nganh) + "\u0001" + String(nhom ?? "");
// Nhóm giải trình của 1 sale: từ kỳ TACH_SALE_TU luôn "nv:<tên sale>"; trước đó "am:<username>" nếu có
// area manager phụ trách, không thì "nv:<tên sale>".
function nhomOf(cov: Map<string, string[]>, nv: unknown, ky: string) {
  if (ky >= TACH_SALE_TU) return "nv:" + normName(nv);
  const a = cov.get(normName(nv));
  return a && a.length ? "am:" + [...a].sort()[0] : "nv:" + normName(nv);
}
// Người giải trình của 1 đơn vị: admin, manager; area manager của nhóm; sale có KH trong đơn vị
// (mine = đơn vị có dòng của chính sale đó; từ 2026-12-07 sale sửa được cả đơn vị "am:").
function canEditNhom(p: Perm, me: string, nhom: string, mine = false) {
  if (p.role === "admin" || p.role === "manager") return true;
  if (mine) return true;
  if (nhom.startsWith("am:")) return p.role === "area_manager" && !AM_EXCLUDE.has(me) && nhom.slice(3) === me;
  if (nhom.startsWith("nv:")) return p.selfNv.has(nhom.slice(3))
    || (p.role === "area_manager" && !AM_EXCLUDE.has(me) && p.amNv.has(nhom.slice(3)));
  return false;
}
async function pairRows(db: SupabaseClient, importId: string, ky: string, ma: string, nganh: string, cols: string, onlyHdGt: boolean) {
  return await fetchAll((a, b) => {
    let q = db.schema("app_debt").from("cong_no").select(cols)
      .eq("import_id", importId).eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh).eq("loai_tru", false);
    if (onlyHdGt) q = q.in("nhom_no", HD_GT);
    return q.order("so_ngay_qua_han", { ascending: false }).order("id").range(a, b);
  });
}

// ─── Actions ───────────────────────────────────────────────────────────
async function handle(db: SupabaseClient, s: Session, action: string, p: any) {
  const { perm, dir, cov, ams } = await getPerm(db, s);
  if (perm.noAccess) throw new HttpError("forbidden", 403);
  const D = () => db.schema("app_debt");

  switch (action) {
    case "whoami":
      return {
        user: { username: s.username, ho_ten: s.ho_ten, role: s.role, bu: s.bu, mien: s.mien },
        permission: { all: perm.all, bu: perm.bu, giaiTrinh: perm.amNv.size > 0 || perm.myNv.size > 0 || perm.all, canImport: perm.canImport, approveAll: perm.approveAll },
      };

    case "list_ky": {
      const { data, error } = await D().from("ky_bao_cao")
        .select("ky, ky_truoc, ngay_bao_cao, han_giai_trinh, khoa, khoa_boi, khoa_luc, bien_dong, doi_chieu, imported_at, imported_by")
        .not("import_id", "is", null).order("ky", { ascending: false });
      if (error) throw new Error(error.message);
      // Số tổng toàn khối (mục I, đối chiếu) chỉ cho người xem được tất cả.
      return { rows: (data ?? []).map((k) => (perm.all ? k : { ...k, bien_dong: null, doi_chieu: null })) };
    }

    // Toàn bộ số liệu tổng hợp của 1 kỳ (đã lọc theo quyền). Client tự dựng các bảng/biểu đồ.
    case "get_ky": {
      const ky = needKy(p.ky);
      const meta = await getKyRow(db, ky);
      if (!meta || !meta.import_id) throw new HttpError("not_found", 404);
      const kys = [ky, meta.ky_truoc].filter(Boolean);
      const bcId = meta.import_bc_id ?? meta.import_id; // batch cung cấp hàng vay / thu tiền
      const AGG_COLS = "ky, ma_kh, ten_kh, ten_nv, nganh_hang, bu, loai_hinh, khu_vuc, nhom_no, khong_chung_tu, con_no, so_hd, max_ngay_qua_han";
      const aggOf = (importId: string, ks: string[]) => fetchAll((a, b) => D().from("v_cong_no_agg").select(AGG_COLS)
        .eq("import_id", importId).in("ky", ks).order("ky").order("ma_kh").order("ten_nv").order("nganh_hang").order("nhom_no").order("khong_chung_tu").range(a, b));
      const [agg0, hv, tt, gt] = await Promise.all([
        aggOf(meta.import_id, kys),
        fetchAll((a, b) => D().from("hang_vay").select("thang_xuat, chung_tu, ma_kh, ten_kh, ma_hang, ten_hang, dvt, sl, don_gia, gia_tri, ten_nv, nganh_hang, bu, ghi_chu")
          .eq("import_id", bcId).order("id").range(a, b)),
        fetchAll((a, b) => D().from("thu_tien").select("ky, ma_kh, ten_kh, ten_nv, nganh_hang, bu, so_tien, so_ct")
          .eq("import_id", bcId).order("id").range(a, b)),
        fetchAll((a, b) => D().from("giai_trinh").select("*").in("ky", kys).order("id").range(a, b)),
      ]);
      // File dữ liệu công nợ (từ T11/2026) không có dòng kỳ trước → lấy số kỳ trước từ batch của chính kỳ trước.
      let agg = agg0;
      if (meta.ky_truoc && !agg0.some((r) => r.ky === meta.ky_truoc)) {
        const prev = await getKyRow(db, meta.ky_truoc);
        if (prev?.import_id) agg = [...(await aggOf(prev.import_id, [meta.ky_truoc])), ...agg0];
      }
      // Đổi tên KH sang customer_alias (giữ tên kế toán ở ten_kh_goc).
      const alias = await aliasById(db, [...agg.map((r) => r.ma_kh), ...tt.map((r) => r.ma_kh), ...hv.map((r) => r.ma_kh)]);
      const idByName = new Map<string, string>();
      for (const r of agg) if (r.ten_kh) idByName.set(normName(r.ten_kh), r.ma_kh);
      const hvNames = hv.filter((r) => !(r.ma_kh && alias.has(r.ma_kh)) && !alias.has(idByName.get(normName(r.ten_kh)) ?? "")).map((r) => r.ten_kh);
      const aliasName = hvNames.length ? await aliasByName(db, hvNames) : new Map<string, string>();
      const withAlias = (r: any) => ({ ...r, ten_kh_goc: r.ten_kh, ten_kh: (r.ma_kh && alias.get(r.ma_kh)) || r.ten_kh });
      for (let i = 0; i < agg.length; i++) agg[i] = withAlias(agg[i]);
      for (let i = 0; i < tt.length; i++) tt[i] = withAlias(tt[i]);
      for (let i = 0; i < gt.length; i++) gt[i] = withAlias(gt[i]);
      for (let i = 0; i < hv.length; i++) {
        const r = hv[i];
        const id = r.ma_kh || idByName.get(normName(r.ten_kh));
        hv[i] = { ...r, ten_kh_goc: r.ten_kh, ten_kh: (id && alias.get(id)) || aliasName.get(normName(r.ten_kh)) || r.ten_kh };
      }
      // Gắn nhóm giải trình (người phụ trách) cho từng dòng công nợ / thu tiền.
      for (let i = 0; i < agg.length; i++) agg[i] = { ...agg[i], nhom_gt: nhomOf(cov, agg[i].ten_nv, agg[i].ky) };
      for (let i = 0; i < tt.length; i++) tt[i] = { ...tt[i], nhom_gt: nhomOf(cov, tt[i].ten_nv, tt[i].ky) };
      // Mỗi người chỉ thấy dòng của sale trong phạm vi mình (area manager không thấy số / tên sale team khác).
      const aggV = agg.filter((r) => canSee(perm, r));
      const uk = (r: any) => unitKey(r.ma_kh, r.nganh_hang, r.nhom_gt);
      const unitNhom = new Map<string, string>();
      const unitMine = new Set<string>(); // đơn vị có KH của chính người đang xem (sale)
      for (const r of aggV) {
        unitNhom.set(uk(r), r.nhom_gt);
        if (perm.myNv.has(normName(r.ten_nv))) unitMine.add(uk(r));
      }
      // Đơn vị thấy trọn (mọi dòng trong phạm vi) → được xem số nợ bắt buộc giải trình lúc lưu; không thì ẩn số đó.
      const unitTotal = new Map<string, number>(), unitVis = new Map<string, number>(), qhFull = new Map<string, number>();
      const qhNhom = new Map<string, Set<string>>(); // đơn vị → các nhóm bắt buộc đang có nợ
      for (const r of agg) {
        const k = uk(r);
        unitTotal.set(k, (unitTotal.get(k) ?? 0) + 1);
        if (r.ky === ky && nhomGt(ky).includes(r.nhom_no)) {
          qhFull.set(k, (qhFull.get(k) ?? 0) + Number(r.con_no || 0));
          if (Number(r.con_no || 0) > 0.5) { if (!qhNhom.has(k)) qhNhom.set(k, new Set()); qhNhom.get(k)!.add(r.nhom_no); }
        }
      }
      for (const r of aggV) { const k = uk(r); unitVis.set(k, (unitVis.get(k) ?? 0) + 1); }
      const fullUnit = (k: string) => perm.all || (unitVis.get(k) ?? 0) === (unitTotal.get(k) ?? 0);
      // "Cần cập nhật" tính trên số trọn đơn vị ở server (lệch > 10% và > 10 triệu so với lúc lưu).
      // Giải trình theo nhóm: nhóm bắt buộc mới phát sinh (vd sau khi nạp lại) mà chưa có phần giải trình → cũng cần cập nhật.
      const thieuNhom = (r: any) => !!r.theo_nhom && [...(qhNhom.get(uk(r)) ?? [])].some((n) => !(r.theo_nhom[n] && (r.theo_nhom[n].ke_hoach || kemOf(r.theo_nhom[n]).some((e) => e.ke_hoach))));
      const canCapNhat = (r: any) => r.ky === ky && r.trang_thai !== "nhap" && (thieuNhom(r) || (r.du_no_qua_han != null
        && Math.abs((qhFull.get(uk(r)) ?? 0) - Number(r.du_no_qua_han)) > Math.max(10e6, 0.1 * Math.abs(Number(r.du_no_qua_han)))));
      // Tên hiển thị của nhóm: họ tên area manager, hoặc tên sale.
      const amName = new Map(ams.map((u) => [u.username, u.ho_va_ten || u.username]));
      const nvName = new Map(agg.map((r) => [nhomOf(cov, r.ten_nv, r.ky), r.ten_nv]));
      const nhomLabel: Record<string, string> = {};
      for (const nhom of new Set(unitNhom.values())) {
        nhomLabel[nhom] = nhom.startsWith("am:") ? (amName.get(nhom.slice(3)) ?? nhom.slice(3)) : (nvName.get(nhom) ?? nhom.slice(3));
      }
      return {
        meta: perm.all ? meta : { ...meta, bien_dong: null, doi_chieu: null },
        agg: aggV,
        hang_vay: hv.filter((r) => canSee(perm, r)),
        thu_tien: tt.filter((r) => canSee(perm, r)),
        giai_trinh: gt.filter((r) => unitNhom.has(uk(r))).map((r) => {
          const full = fullUnit(uk(r));
          return { ...r, _can_cap_nhat: canCapNhat(r), du_no_qua_han: full ? r.du_no_qua_han : null, ten_nv: full ? r.ten_nv : null };
        }),
        // null = sửa được tất cả (admin, manager); còn lại: khoá "ma_kh\u0001ngành\u0001nhóm" được giải trình.
        // Kỳ đã khoá: không ai sửa được (kể cả admin) → [].
        can_edit_keys: meta.khoa ? [] : perm.role === "admin" || perm.role === "manager" ? null
          : [...unitNhom.entries()].filter(([k, nhom]) => canEditNhom(perm, s.username, nhom, unitMine.has(k))).map(([k]) => k),
        nhom_label: nhomLabel,
        phe_duyet: PHE_DUYET,
        // BU / team của từng tên NV theo dm_ps (cho bảng tổng hợp theo team)
        ps_dir: [...new Set([...aggV, ...hv.filter((r) => canSee(perm, r))].map((r) => r.ten_nv))].map((nv) => {
          const d = dir.find((x) => normName(x.ten_ps) === normName(nv));
          return { ten_nv: nv, bu: d?.bu ?? null, bu_code: d?.bu_code ?? null, team: d?.team ?? null, area: d?.area ?? null };
        }),
      };
    }

    // Chi tiết hóa đơn A1–A4 của 1 KH × ngành + lịch sử giải trình các kỳ.
    case "get_kh": {
      const ky = needKy(p.ky);
      const ma = String(p.ma_kh || ""), nganh = String(p.nganh_hang || ""), nhom = String(p.nhom_gt || "");
      const meta = await getKyRow(db, ky);
      if (!meta?.import_id) throw new HttpError("not_found", 404);
      const rows = (await pairRows(db, meta.import_id, ky, ma, nganh,
        "ten_nv, ten_nv_goc, so_hd, ngay_hd, ngay_den_han, so_ngay_qua_han, nhom_no, nganh_hang, bu, gia_tri_hd, da_thanh_toan, con_no, so_hop_dong, bbbg, hop_dong_ban, khong_chung_tu, ghi_chu, note", true))
        .filter((r) => nhomOf(cov, r.ten_nv, ky) === nhom);
      const visible = perm.all ? rows : rows.filter((r) => canSee(perm, r));
      const full = visible.length === rows.length;
      if (!visible.length) throw new HttpError("forbidden", 403);
      const { data: hist, error } = await D().from("giai_trinh").select("*").eq("ma_kh", ma).eq("nganh_hang", nganh).eq("nhom_gt", nhom).order("ky", { ascending: false });
      if (error) throw new Error(error.message);
      const ids = (hist ?? []).map((h) => h.id);
      const { data: logs } = ids.length
        ? await D().from("giai_trinh_log").select("*").in("giai_trinh_id", ids).order("luc", { ascending: false })
        : { data: [] };
      const histOut = (hist ?? []).map((g) => (full ? g : { ...g, du_no_qua_han: null, ten_nv: null }));
      return {
        hoa_don: visible, lich_su: histOut, log: (logs ?? []).map((l) => (full ? l : { ...l, noi_dung: null })),
        // Admin: danh sách sale nhận được hóa đơn chuyển (file kế toán ghi nhầm tên sale).
        ds_sale: perm.canImport && !meta.khoa ? dsSale(dir) : undefined,
      };
    }

    // Admin chuyển hóa đơn sang sale khác (file kế toán ghi nhầm tên). Payload: ky, ma_kh, nganh_hang, so_hd[], ten_nv, ly_do.
    // Giải trình đã lưu của sale cũ: gỡ HĐ khỏi tích chọn, trừ số nợ + tiền dự kiến thu → vẫn "đã giải trình".
    // Đơn vị của sale nhận: không sửa (số nợ tăng → tự hiện "Cần cập nhật" nếu lệch đáng kể, hoặc "Chưa giải trình").
    // Ghi app_debt.chuyen_hd để nạp lại cùng kỳ vẫn giữ (trigger sql/09).
    case "chuyen_hd": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      const ky = needKy(p.ky);
      const ma = String(p.ma_kh || ""), nganh = String(p.nganh_hang || "");
      const soHd = Array.isArray(p.so_hd) ? [...new Set(p.so_hd.map((x: unknown) => String(x ?? "")).filter(Boolean))].slice(0, 500) as string[] : [];
      if (!ma || !nganh || !soHd.length) throw new HttpError("bad_payload");
      const den = dsSale(dir).find((x) => normName(x.ten_nv) === normName(p.ten_nv))?.ten_nv;
      if (!den) throw new HttpError("sale_khong_hop_le");
      const lyDo = str(p.ly_do, 500);
      const meta = await getKyRow(db, ky);
      if (!meta?.import_id) throw new HttpError("not_found", 404);
      if (meta.khoa) throw new HttpError("ky_da_khoa");

      const COLS_C = "id, ten_nv, ten_nv_goc, so_hd, ngay_hd, ngay_den_han, nhom_no, con_no, so_ngay_qua_han, loai_tru";
      const pair = await fetchAll((a, b) => D().from("cong_no").select(COLS_C)
        .eq("import_id", meta.import_id).eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh)
        .order("so_ngay_qua_han", { ascending: false }).order("id").range(a, b));
      const want = new Set(soHd);
      const moving = pair.filter((r) => want.has(String(r.so_hd ?? "")) && normName(r.ten_nv) !== normName(den));
      if (!moving.length) throw new HttpError("khong_co_hd_chuyen");
      const movingIds = new Set(moving.map((r) => r.id));

      // Giải trình kỳ này của từng đơn vị mất hóa đơn (khoá HĐ giống save_gt: dòng A1–A4 chưa loại trừ, cùng thứ tự).
      const { data: gts, error: eg } = await D().from("giai_trinh").select("*").eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh);
      if (eg) throw new Error(eg.message);
      const live = pair.filter((r) => !r.loai_tru);
      const logs: any[] = [];
      const mangAll: Record<string, any[]> = {}; // giải trình đi theo HĐ sang đơn vị nhận, theo nhóm nợ
      for (const nhom of new Set(moving.map((r) => nhomOf(cov, r.ten_nv, ky)))) {
        const g = (gts ?? []).find((x) => x.nhom_gt === nhom);
        if (!g) continue;
        const unit = live.filter((r) => nhomOf(cov, r.ten_nv, ky) === nhom);
        const hdRows = unit.filter((r) => HD_GT.includes(r.nhom_no));
        const keys = hdKeys(hdRows);
        const moved = new Set(keys.filter((_, i) => movingIds.has(hdRows[i].id)));
        const conNo = new Map(keys.map((k, i) => [k, Number(hdRows[i].con_no || 0)]));
        const truDuNo = unit.filter((r) => movingIds.has(r.id) && nhomGt(ky).includes(r.nhom_no)).reduce((t, r) => t + Number(r.con_no || 0), 0);
        const coNo = (rs: any[]) => new Set(rs.filter((r) => Number(r.con_no || 0) > 0.5).map((r) => r.nhom_no));
        const conLai = coNo(hdRows.filter((r) => !movingIds.has(r.id)));
        const het = new Set([...coNo(hdRows)].filter((n) => !conLai.has(n)));
        const nhomOfKey = new Map(keys.map((k, i) => [k, hdRows[i].nhom_no]));
        const tuNv = [...new Set(moving.filter((r) => nhomOf(cov, r.ten_nv, ky) === nhom).map((r) => r.ten_nv))].join(", ");
        const bo = boHdKhoiGt(g, moved, conNo, het, nhomOfKey, tuNv);
        for (const [n, list] of Object.entries(bo.mang)) (mangAll[n] = mangAll[n] || []).push(...list);
        const upd: Record<string, unknown> = { ...(bo.upd ?? {}) };
        if (g.du_no_qua_han != null && truDuNo) upd.du_no_qua_han = Number(g.du_no_qua_han) - truDuNo;
        if (Object.keys(upd).length) {
          const { error } = await D().from("giai_trinh").update(upd).eq("id", g.id);
          if (error) throw new Error(error.message);
        }
        logs.push({ giai_trinh_id: g.id, hanh_dong: "chuyen_hd", nguoi: s.username,
          noi_dung: { so_hd: moving.filter((r) => nhomOf(cov, r.ten_nv, ky) === nhom).map((r) => r.so_hd), den_nv: den, bo_tich: [...moved], tru_du_no: truDuNo, ly_do: lyDo } });
      }
      // Đơn vị nhận: giải trình + tháng dự kiến thu của sale cũ đi theo HĐ (phần kèm trong nhóm nợ tương ứng).
      // Đã có giải trình → thêm phần kèm, cộng số nợ của HĐ có giải trình kèm (không bật "Cần cập nhật" vì HĐ đó).
      // Chưa có → tạo giải trình chỉ gồm phần kèm: "đã giải trình" nếu phần kèm phủ hết HĐ bắt buộc của đơn vị, không thì nháp.
      const nhomDen = nhomOf(cov, den, ky);
      let gDen = (gts ?? []).find((x) => x.nhom_gt === nhomDen);
      const coMang = Object.keys(mangAll).length > 0;
      if (coMang) {
        const kemHd = new Set(Object.values(mangAll).flat().flatMap((e) => e.hd));
        const unitDen = live.filter((r) => movingIds.has(r.id) || nhomOf(cov, r.ten_nv, ky) === nhomDen);
        const hdDen = unitDen.filter((r) => HD_GT.includes(r.nhom_no));
        const keysDen = hdKeys(hdDen);
        const congKem = hdDen.filter((r, i) => kemHd.has(keysDen[i]) && nhomGt(ky).includes(r.nhom_no)).reduce((t, r) => t + Number(r.con_no || 0), 0);
        const merged = themKem(gDen?.theo_nhom ?? null, mangAll);
        if (gDen) {
          const upd: Record<string, unknown> = { ...merged };
          if (gDen.du_no_qua_han != null) upd.du_no_qua_han = Number(gDen.du_no_qua_han) + congKem;
          const { error } = await D().from("giai_trinh").update(upd).eq("id", gDen.id);
          if (error) throw new Error(error.message);
        } else {
          const phuHet = hdDen.every((r, i) => !nhomGt(ky).includes(r.nhom_no) || Number(r.con_no || 0) <= 0.5 || kemHd.has(keysDen[i]));
          const nvs = [...new Set(unitDen.map((r) => (movingIds.has(r.id) ? den : r.ten_nv)))].sort();
          const now = new Date().toISOString();
          const { data: ins, error } = await D().from("giai_trinh").insert({
            ky, ma_kh: ma, nganh_hang: nganh, nhom_gt: nhomDen, ten_nv: nvs.join(", "), ten_kh: (gts ?? [])[0]?.ten_kh ?? null,
            du_no_qua_han: congKem, ...merged, trang_thai: phuHet ? "cho_duyet" : "nhap",
            nguoi_cap_nhat: s.username, cap_nhat_luc: now, ...(phuHet ? { nguoi_gui: s.username, gui_luc: now } : {}),
          }).select("*").single();
          if (error) throw new Error(error.message);
          gDen = ins;
        }
      }
      // Ghi lịch sử đơn vị nhận để người giải trình biết có HĐ mới (kèm giải trình mang sang nếu có).
      if (gDen) logs.push({ giai_trinh_id: gDen.id, hanh_dong: "nhan_hd", nguoi: s.username,
        noi_dung: { so_hd: moving.map((r) => r.so_hd), tu_nv: [...new Set(moving.map((r) => r.ten_nv))], kem: coMang ? mangAll : null, ly_do: lyDo } });

      // Đổi tên sale trên dòng công nợ (giữ tên kế toán) + lưu để nạp lại cùng kỳ vẫn giữ.
      const { data: cur } = await D().from("chuyen_hd").select("so_hd, tu_nv").eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh).in("so_hd", moving.map((r) => String(r.so_hd)));
      const tuCu = new Map((cur ?? []).map((x) => [x.so_hd, x.tu_nv]));
      for (const r of moving) {
        const goc = r.ten_nv_goc ?? r.ten_nv;
        const { error } = await D().from("cong_no").update({ ten_nv: den, ten_nv_goc: normName(goc) === normName(den) ? null : goc }).eq("id", r.id);
        if (error) throw new Error(error.message);
        const tu = tuCu.get(r.so_hd) ?? r.ten_nv;
        const { error: e2 } = normName(tu) === normName(den)
          ? await D().from("chuyen_hd").delete().eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh).eq("so_hd", r.so_hd)
          : await D().from("chuyen_hd").upsert({ ky, ma_kh: ma, nganh_hang: nganh, so_hd: r.so_hd, tu_nv: tu, den_nv: den, ly_do: lyDo, nguoi: s.username, luc: new Date().toISOString() },
              { onConflict: "ky,ma_kh,nganh_hang,so_hd" });
        if (e2) throw new Error(e2.message);
      }
      if (logs.length) await D().from("giai_trinh_log").insert(logs);
      return { chuyen: moving.length, den_nv: den, nhom_gt: nhomOf(cov, den, ky) };
    }

    // Area manager (hoặc admin) lưu nháp / gửi duyệt.
    case "save_gt": {
      const ky = needKy(p.ky);
      const ma = String(p.ma_kh || ""), nganh = String(p.nganh_hang || ""), nhom = String(p.nhom_gt || "");
      if (!ma || !nganh || !nhom) throw new HttpError("bad_payload");
      const meta = await getKyRow(db, ky);
      if (!meta?.import_id) throw new HttpError("not_found", 404);
      if (meta.khoa) throw new HttpError("ky_da_khoa");
      const all = (await pairRows(db, meta.import_id, ky, ma, nganh, "ten_nv, nhom_no, con_no, ten_kh, so_ngay_qua_han, so_hd, ngay_hd, ngay_den_han", false))
        .filter((r) => nhomOf(cov, r.ten_nv, ky) === nhom);
      if (!all.length) throw new HttpError("not_found", 404);
      const nvs = [...new Set(all.map((r) => r.ten_nv))].sort();
      const mine = all.some((r) => perm.myNv.has(normName(r.ten_nv)));
      if (!canEditNhom(perm, s.username, nhom, mine)) throw new HttpError("forbidden", 403);
      // Không thấy trọn đơn vị (vd sale, đơn vị có KH của sale khác) → ẩn số lúc lưu, giữ tích HĐ mình không thấy.
      const fullSave = perm.all || all.every((r) => canSee(perm, { ten_nv: r.ten_nv, bu: null }));

      const { data: cur } = await D().from("giai_trinh").select("*").eq("ky", ky).eq("ma_kh", ma).eq("nganh_hang", nganh).eq("nhom_gt", nhom).maybeSingle();
      if (PHE_DUYET && cur && !["nhap", "tra_lai"].includes(cur.trang_thai)) throw new HttpError("da_gui_khong_sua");

      const qh = all.filter((r) => nhomGt(ky).includes(r.nhom_no));
      const duNo = qh.reduce((t, r) => t + Number(r.con_no || 0), 0);

      const submit = PHE_DUYET ? !!p.submit : true; // không duyệt: lưu = đã giải trình
      const f = p.fields || {};
      // Hóa đơn đã tích chọn (cùng thứ tự với popup) → server tự cộng lại số tiền dự kiến thu, không tin số client gửi.
      const hdRows = all.filter((r) => HD_GT.includes(r.nhom_no));
      const keys = hdKeys(hdRows);
      // HĐ người lưu không thấy: giữ nguyên trạng thái tích chọn của bản đang lưu.
      const hidden = new Set(fullSave ? [] : keys.filter((_, i) => !canSee(perm, { ten_nv: hdRows[i].ten_nv, bu: null })));
      const keepHidden = (sent: unknown, old: unknown) => [
        ...(Array.isArray(sent) ? sent : []),
        ...(Array.isArray(old) ? old.filter((k) => hidden.has(String(k))) : []),
      ];
      const want = new Set(keepHidden(f.hd_chon, cur?.theo_nhom ? null : cur?.hd_chon).slice(0, 2000).map((x: unknown) => String(x).slice(0, 300)));
      const chon = keys.filter((k) => want.has(k));
      const soTien = hdRows.reduce((t, r, i) => t + (want.has(keys[i]) ? Number(r.con_no || 0) : 0), 0);
      // Bản mới gửi fields.theo_nhom (giải trình theo từng nhóm nợ); bản cũ gửi ke_hoach / thang_du_kien chung.
      let tnIn = f.theo_nhom && typeof f.theo_nhom === "object" ? f.theo_nhom : null;
      if (tnIn && hidden.size) {
        tnIn = Object.fromEntries(NHOM_ORDER.map((n) => {
          const sec = tnIn[n] && typeof tnIn[n] === "object" ? tnIn[n] : {};
          const old = cur?.theo_nhom?.[n]?.hd_chon ?? (cur && !cur.theo_nhom ? cur.hd_chon : null);
          return [n, { ...sec, hd_chon: keepHidden(sec.hd_chon, old) }];
        }));
      }
      const tn = tnIn ? buildTheoNhom(hdRows, keys, tnIn, nhomGt(ky), cur?.theo_nhom ?? null) : null;
      const rec: Record<string, unknown> = {
        ky, ma_kh: ma, nganh_hang: nganh, nhom_gt: nhom, ten_nv: nvs.join(", "),
        ten_kh: str(f.ten_kh, 300) ?? all[0]?.ten_kh ?? cur?.ten_kh ?? null,
        du_no_qua_han: duNo,
        ke_hoach: tn ? tn.ke_hoach : str(f.ke_hoach),
        theo_nhom: tn ? tn.theo_nhom : null,
        hd_chon: tn ? tn.hd_chon : chon.length ? chon : null,
        so_tien_du_kien: tn ? tn.so_tien_du_kien : chon.length ? soTien : null,
        thang_du_kien: tn ? tn.thang_du_kien : thangOk(f.thang_du_kien),
        trang_thai: submit ? "cho_duyet" : "nhap",
        nguoi_cap_nhat: s.username,
        cap_nhat_luc: new Date().toISOString(),
      };
      if (submit) {
        const missing = tn ? tn.missing : ["ke_hoach", "thang_du_kien"].filter((k) => !rec[k]);
        if (missing.length) throw new HttpError("thieu_thong_tin:" + missing.join(","));
        rec.nguoi_gui = s.username;
        rec.gui_luc = new Date().toISOString();
      }
      const { data: saved, error } = await D().from("giai_trinh").upsert(rec, { onConflict: "ky,ma_kh,nganh_hang,nhom_gt" }).select("*").single();
      if (error) throw new Error(error.message);
      await D().from("giai_trinh_log").insert({ giai_trinh_id: saved.id, hanh_dong: submit ? "gui" : "luu", noi_dung: rec, nguoi: s.username });
      return { row: fullSave ? { ...saved, _can_cap_nhat: false } : { ...saved, du_no_qua_han: null, ten_nv: null, _can_cap_nhat: false } };
    }

    // Quản lý duyệt / trả lại.
    case "review_gt": {
      if (!PHE_DUYET) throw new HttpError("phe_duyet_tat");
      const id = Number(p.id);
      const decision = p.decision === "duyet" ? "da_duyet" : p.decision === "tra_lai" ? "tra_lai" : null;
      if (!id || !decision) throw new HttpError("bad_payload");
      const { data: cur, error: e1 } = await D().from("giai_trinh").select("*").eq("id", id).maybeSingle();
      if (e1) throw new Error(e1.message);
      if (!cur) throw new HttpError("not_found", 404);
      const meta = await getKyRow(db, cur.ky);
      if (meta?.khoa) throw new HttpError("ky_da_khoa");
      if (!canApprove(perm, cur.ten_nv)) throw new HttpError("forbidden", 403);
      const ok = cur.trang_thai === "cho_duyet" || (cur.trang_thai === "da_duyet" && decision === "tra_lai");
      if (!ok) throw new HttpError("trang_thai_khong_hop_le");
      const nhanXet = str(p.nhan_xet);
      if (decision === "tra_lai" && !nhanXet) throw new HttpError("thieu_thong_tin:nhan_xet");
      const upd = { trang_thai: decision, nhan_xet: nhanXet, nguoi_duyet: s.username, duyet_luc: new Date().toISOString() };
      const { data: saved, error } = await D().from("giai_trinh").update(upd).eq("id", id).select("*").single();
      if (error) throw new Error(error.message);
      await D().from("giai_trinh_log").insert({ giai_trinh_id: id, hanh_dong: decision === "da_duyet" ? "duyet" : "tra_lai", noi_dung: upd, nguoi: s.username });
      return { row: saved };
    }

    // ── Nạp file (admin) ──
    // Trước khi nạp: kỳ đã có dữ liệu chưa, đã khoá chưa, số tổng hiện tại, giải trình đang có.
    case "import_check": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      const ky = needKy(p.ky);
      const meta = await getKyRow(db, ky);
      // Hóa đơn kỳ trước đã loại khỏi báo cáo: file mới không có cột "Không lên báo cáo" → client loại tiếp.
      let loaiTruTruoc: unknown[] = [];
      if (typeof p.ky_truoc === "string" && KY_RE.test(p.ky_truoc)) {
        const prev = await getKyRow(db, p.ky_truoc);
        if (prev?.import_id) {
          loaiTruTruoc = await fetchAll((a, z) => D().from("cong_no").select("ma_kh, so_hd, note")
            .eq("import_id", prev.import_id).eq("ky", p.ky_truoc).eq("loai_tru", true).order("id").range(a, z));
        }
      }
      if (!meta) return { exists: false, loai_tru_truoc: loaiTruTruoc };
      const batchInfo = async (id: string | null) => {
        if (!id) return null;
        const { data } = await D().from("import_batch").select("file_name, created_at, created_by, so_dong").eq("id", id).maybeSingle();
        return data;
      };
      const [b, bc] = await Promise.all([batchInfo(meta.import_id), batchInfo(meta.import_bc_id ?? meta.import_id)]);
      const coBc = !!meta.import_bc_id || Number(bc?.so_dong?.hang_vay ?? 0) + Number(bc?.so_dong?.thu_tien ?? 0) > 0;
      const gts = await fetchAll((a, z) => D().from("giai_trinh")
        .select("ma_kh, nganh_hang, nhom_gt, ten_nv, ten_kh, du_no_qua_han, trang_thai, cap_nhat_luc").eq("ky", ky).order("id").range(a, z));
      return {
        exists: !!meta.import_id, khoa: !!meta.khoa, loai_tru_truoc: loaiTruTruoc, imported_at: meta.imported_at, imported_by: meta.imported_by,
        file_name: b?.file_name ?? null, doi_chieu: meta.doi_chieu, giai_trinh: gts,
        // Phần hàng vay / thu tiền / mục I đang có của kỳ (null = chưa nạp)
        bao_cao: coBc ? { file_name: bc?.file_name ?? null, created_at: bc?.created_at ?? null, created_by: bc?.created_by ?? null, so_dong: bc?.so_dong ?? null } : null,
        // nhóm giải trình theo phân quyền hiện tại (tên sale đã chuẩn hoá → nhóm); tên không có → "nv:<tên>"
        nhom_by_nv: Object.fromEntries([...cov.entries()].map(([n]) => [n, nhomOf(cov, n, ky)])),
      };
    }

    case "import_begin": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      const ky = needKy(p.ky);
      const cur = await getKyRow(db, ky);
      if (cur?.khoa) throw new HttpError("ky_da_khoa"); // kỳ đã khoá: phải mở khoá mới nạp lại được
      const loai = p.loai === "bao_cao" ? "bao_cao" : "cong_no";
      const { data, error } = await D().from("import_batch")
        .insert({ ky, loai, file_name: str(p.file_name, 300), created_by: s.username }).select("id").single();
      if (error) throw new Error(error.message);
      return { import_id: data.id };
    }
    case "import_rows": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      const cols = COLS[p.table];
      if (!cols || !Array.isArray(p.rows) || p.rows.length > 3000) throw new HttpError("bad_payload");
      const { data: b } = await D().from("import_batch").select("trang_thai, loai").eq("id", p.import_id).maybeSingle();
      if (!b || b.trang_thai !== "dang_nap") throw new HttpError("batch_khong_hop_le");
      if (b.loai === "bao_cao" && p.table === "cong_no") throw new HttpError("bad_payload");
      const rows = p.rows.map((r: any) => {
        const o: Record<string, unknown> = { import_id: p.import_id };
        for (const c of cols) o[c] = r[c] ?? null;
        return o;
      });
      const { error } = await D().from(p.table).insert(rows);
      if (error) throw new Error(error.message);
      return { inserted: rows.length };
    }
    case "import_commit": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      const { data: b } = await D().from("import_batch").select("*").eq("id", p.import_id).maybeSingle();
      if (!b || b.trang_thai !== "dang_nap") throw new HttpError("batch_khong_hop_le");
      const m = p.meta || {};
      const old = await getKyRow(db, b.ky);
      if (old?.khoa) throw new HttpError("ky_da_khoa");
      const kyTruoc = KY_RE.test(m.ky_truoc || "") ? m.ky_truoc : null;
      // 3 trường hợp:
      //   bao_cao              : chỉ thay hàng vay / thu tiền / mục I / số sheet BC; công nợ giữ nguyên.
      //   cong_no + co_bao_cao : file báo cáo đầy đủ kiểu cũ → thay toàn bộ như trước.
      //   cong_no (file mới)   : chỉ thay công nợ; hàng vay / thu tiền / mục I đang có được giữ.
      const laBC = b.loai === "bao_cao";
      const du = !laBC && !!m.co_bao_cao;
      const cnId = laBC ? (old?.import_id ?? null) : b.id;
      let bcId: string | null = laBC || du ? b.id : (old?.import_bc_id ?? null);
      if (!laBC && !du && !bcId && old?.import_id) {
        // Kỳ đang dùng batch kiểu cũ (có cả hàng vay / thu tiền) → giữ batch đó làm nguồn hàng vay / thu tiền.
        const { data: ob } = await D().from("import_batch").select("so_dong").eq("id", old.import_id).maybeSingle();
        if (Number(ob?.so_dong?.hang_vay ?? 0) + Number(ob?.so_dong?.thu_tien ?? 0) > 0) bcId = old.import_id;
      }
      const { error } = await D().from("ky_bao_cao").upsert({
        ky: b.ky,
        ky_truoc: laBC ? (old?.ky_truoc ?? kyTruoc) : kyTruoc,
        ngay_bao_cao: laBC || du ? (dateOrNull(m.ngay_bao_cao) ?? old?.ngay_bao_cao ?? null) : (old?.ngay_bao_cao ?? dateOrNull(m.ngay_bao_cao)),
        han_giai_trinh: old?.han_giai_trinh ?? null,
        khoa: old?.khoa ?? false,
        import_id: cnId,
        import_bc_id: bcId && bcId !== cnId ? bcId : null,
        bien_dong: laBC || du ? (m.bien_dong ?? old?.bien_dong ?? null) : (old?.bien_dong ?? null),
        // Số đối chiếu: file chỉ có 1 phần → ghép với phần đang có (vd số sheet BC giữ, số tính lại từ chi tiết thay).
        doi_chieu: du ? (m.doi_chieu ?? null) : { ...(old?.doi_chieu ?? {}), ...(m.doi_chieu ?? {}) },
        imported_by: s.username,
        imported_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: "ky" });
      if (error) throw new Error(error.message);
      await D().from("import_batch").update({ trang_thai: "xong", so_dong: p.so_dong ?? null }).eq("id", b.id);
      // Xoá batch cũ của cùng kỳ không còn dùng (cascade xoá chi tiết). Giải trình không phụ thuộc batch nên giữ nguyên.
      const keep = new Set([b.id, cnId, bcId].filter(Boolean));
      const { data: olds } = await D().from("import_batch").select("id").eq("ky", b.ky);
      for (const o of olds ?? []) if (!keep.has(o.id)) await D().from("import_batch").delete().eq("id", o.id);
      // Batch kiểu cũ còn giữ chỉ cho 1 phần: xoá phần không còn dùng.
      if (bcId && cnId && bcId !== cnId) {
        await D().from("cong_no").delete().eq("import_id", bcId);
        await D().from("hang_vay").delete().eq("import_id", cnId);
        await D().from("thu_tien").delete().eq("import_id", cnId);
      }
      return { ok: true };
    }
    case "import_abort": {
      if (!perm.canImport) throw new HttpError("forbidden", 403);
      await D().from("import_batch").delete().eq("id", p.import_id).eq("trang_thai", "dang_nap");
      return { ok: true };
    }

    case "set_ky": {
      if (perm.role !== "admin") throw new HttpError("forbidden", 403);
      const ky = needKy(p.ky);
      const cur = await getKyRow(db, ky);
      if (!cur) throw new HttpError("not_found", 404);
      const now = new Date().toISOString();
      const upd: Record<string, unknown> = { updated_at: now };
      // Kỳ đã khoá: chỉ được mở khoá, không đổi hạn giải trình.
      if ("han_giai_trinh" in p) {
        if (cur.khoa) throw new HttpError("ky_da_khoa");
        upd.han_giai_trinh = dateOrNull(p.han_giai_trinh);
      }
      if ("khoa" in p && !!p.khoa !== !!cur.khoa) {
        upd.khoa = !!p.khoa;
        upd.khoa_boi = s.username;
        upd.khoa_luc = now;
      }
      const { data, error } = await D().from("ky_bao_cao").update(upd).eq("ky", ky)
        .select("ky, khoa, khoa_boi, khoa_luc, han_giai_trinh").single();
      if (error) throw new Error(error.message);
      return { row: data };
    }

    // ── Gắn tên NV ↔ tài khoản (admin) ──
    case "list_sale_map": {
      if (perm.role !== "admin") throw new HttpError("forbidden", 403);
      const [{ data: rows }, { data: usersRaw }, { data: latest }, { data: psDir }] = await Promise.all([
        D().from("sale_map").select("*").order("ten_nv"),
        db.schema("shared").from("users").select("username, ho_va_ten, role, bu, mien, scope, active").order("username"),
        D().from("ky_bao_cao").select("import_id, import_bc_id").not("import_id", "is", null).order("ky", { ascending: false }).limit(1),
        db.schema("shared").from("dm_ps").select("ps, ten_ps, bu, bu_code, team, area, trang_thai"),
      ]);
      const users = (usersRaw ?? []).filter((u: any) => u.active !== false);
      const dir = (psDir ?? []) as PsRow[];
      const cov = amCoverage(dir, users.filter((u: any) => String(u.role || "").toLowerCase() === "area_manager" && !AM_EXCLUDE.has(u.username)) as AmRow[]);
      // Tự gắn theo dm_ps: tài khoản sale (ps), area manager phụ trách; không có AM → sale tự giải trình.
      const auto: Record<string, { sale: string[]; am: string[]; tu_gt: boolean; area: string | null; bu: string | null; bu_name: string | null; team: string | null }> = {};
      for (const p0 of dir) {
        if (!p0.ten_ps) continue;
        const k = normName(p0.ten_ps);
        auto[k] = auto[k] || { sale: [], am: cov.get(k) ?? [], tu_gt: false, area: p0.area, bu: p0.bu_code, bu_name: p0.bu, team: p0.team };
      }
      for (const u of users as any[]) {
        if (String(u.role || "").toLowerCase() === "area_manager") continue;
        for (const p0 of psOfUser(dir, { username: u.username, scope: u.scope, ho_ten: u.ho_va_ten })) {
          if (p0.ten_ps) auto[normName(p0.ten_ps)].sale.push(u.username);
        }
      }
      for (const v of Object.values(auto)) v.tu_gt = !v.am.length && v.sale.length > 0;
      let names: string[] = [];
      if (latest?.[0]?.import_id) {
        const agg = await fetchAll((a, b) => D().from("v_cong_no_agg").select("ten_nv").eq("import_id", latest[0].import_id).order("ten_nv").range(a, b));
        const hv = await fetchAll((a, b) => D().from("hang_vay").select("ten_nv").eq("import_id", latest[0].import_bc_id ?? latest[0].import_id).order("id").range(a, b));
        names = [...new Set([...agg, ...hv].map((r) => r.ten_nv))].sort();
      }
      return {
        rows: rows ?? [],
        users: users.map((u: any) => ({ username: u.username, ho_va_ten: u.ho_va_ten, role: u.role, bu: u.bu })),
        ten_nv: names,
        auto: Object.fromEntries(names.map((n) => [n, auto[normName(n)] ?? null])),
      };
    }
    case "save_sale_map": {
      if (perm.role !== "admin") throw new HttpError("forbidden", 403);
      if (!Array.isArray(p.rows)) throw new HttpError("bad_payload");
      const rows = p.rows.filter((r: any) => r && r.ten_nv).map((r: any) => ({
        ten_nv: String(r.ten_nv).slice(0, 200), username: str(r.username, 100), nguoi_duyet: str(r.nguoi_duyet, 100),
        ghi_chu: str(r.ghi_chu, 500), updated_by: s.username, updated_at: new Date().toISOString(),
      }));
      const { error } = await D().from("sale_map").upsert(rows, { onConflict: "ten_nv" });
      if (error) throw new Error(error.message);
      return { saved: rows.length };
    }

    default:
      throw new HttpError("unknown_action");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  const secret = Deno.env.get("TOKEN_SECRET");
  if (!secret) return json({ ok: false, error: "TOKEN_SECRET chua duoc set" }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ ok: false, error: "bad_body" }, 400); }
  const session = await verifyToken(body?.token, secret);
  if (!session) return json({ ok: false, error: "unauthorized" }, 401);

  const db = createClient(Deno.env.get("SUPABASE_URL") ?? "", (Deno.env.get("SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) ?? "");

  // Token còn hạn chưa đủ: khoá tài khoản hoặc đổi quyền phải có hiệu lực ngay ở lượt gọi kế tiếp.
  // Vai trò, BU, miền, scope lấy từ shared.users hiện tại, không lấy theo token lúc đăng nhập.
  const { data: dbUser, error: userErr } = await db.schema("shared").from("users")
    .select("active, role, bu, mien, scope, ho_va_ten").eq("username", session.username).maybeSingle();
  if (userErr) return json({ ok: false, error: "server_error" }, 500);
  if (!dbUser || dbUser.active === false) return json({ ok: false, error: "unauthorized" }, 401);
  session.role = String(dbUser.role || "").toLowerCase();
  session.bu = dbUser.bu ?? "";
  session.mien = dbUser.mien ?? "";
  session.scope = dbUser.scope ?? "";
  session.ho_ten = dbUser.ho_va_ten || session.username;

  try {
    const out = await handle(db, session, String(body.action || ""), body.payload || {});
    return json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof HttpError) return json({ ok: false, error: e.code }, e.status);
    console.error(e);
    return json({ ok: false, error: (e as Error).message || "server_error" }, 500);
  }
});
