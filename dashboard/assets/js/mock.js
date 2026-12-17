// Backend giả cho chế độ demo (?demo=1). Mô phỏng đúng các action của debt-api,
// dữ liệu lưu trong IndexedDB của trình duyệt. KHÔNG dùng cho vận hành thật.
//
// Tài khoản demo (mật khẩu bất kỳ):
//   admin        → admin (nạp file, cấu hình, duyệt tất cả)
//   quanly       → manager (xem + duyệt tất cả)
//   am_bac, am_nam → area_manager Miền Bắc / Miền Nam, mọi ngành (người giải trình)
//   <tên không dấu, liền> của sale, ví dụ "nguyenthiduyen" → ps (xem + giải trình KH của mình)
// Danh mục PS (dm_ps) demo tự dựng khi nạp file: miền đoán theo cột Khu vực.
(function () {
  if (!window.DEBT_CONFIG.DEMO) return;
  const DB_NAME = "debt-demo", KEY = "state";
  // Nhóm bắt buộc giải trình theo kỳ: giống nhomGt() trong data.js / debt-api.
  const nhomGt = (ky) => (ky && window.DEBT_CONFIG.A1_BAT_BUOC_TU && ky >= window.DEBT_CONFIG.A1_BAT_BUOC_TU ? ["A1", ...window.DEBT_CONFIG.NHOM_GIAI_TRINH] : window.DEBT_CONFIG.NHOM_GIAI_TRINH);
  const PHE_DUYET = !!window.DEBT_CONFIG.PHE_DUYET;
  const deaccent = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
  const slug = (name) => deaccent(name).replace(/[^a-z0-9]/g, "");

  // ── IndexedDB tối giản ──
  function idb() {
    return new Promise((ok, fail) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
  }
  async function load() {
    const db = await idb();
    return new Promise((ok) => {
      const q = db.transaction("kv").objectStore("kv").get(KEY);
      q.onsuccess = () => ok(q.result || null);
      q.onerror = () => ok(null);
    });
  }
  async function save(state) {
    const db = await idb();
    return new Promise((ok, fail) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(state, KEY);
      tx.oncomplete = ok; tx.onerror = () => fail(tx.error);
    });
  }

  let S = null;
  const empty = () => ({ batches: {}, ky: {}, cong_no: {}, hang_vay: {}, thu_tien: {}, sale_map: {}, giai_trinh: [], log: [], seq: 1 });
  async function state() { if (!S) S = (await load()) || empty(); return S; }

  const USERS = {
    admin: { username: "admin", ho_ten: "Admin demo", role: "admin", bu: "all" },
    quanly: { username: "quanly", ho_ten: "Quản lý demo", role: "manager", bu: "all" },
    am_bac: { username: "am_bac", ho_ten: "AM Miền Bắc (demo)", role: "area_manager", bu: "all", scope: "Miền Bắc" },
    am_nam: { username: "am_nam", ho_ten: "AM Miền Nam (demo)", role: "area_manager", bu: "all", scope: "Miền Nam" },
  };
  const dir = () => S.dm_ps || [];
  function userOf(username) {
    if (USERS[username]) return USERS[username];
    const d = dir().find((x) => x.ps === username);
    if (d) return { username, ho_ten: d.ten_ps, role: "ps", bu: d.bu_code, scope: d.ps };
    const m = Object.values(S.sale_map).find((x) => x.username === username);
    return m ? { username, ho_ten: m.ten_nv, role: "ps", bu: "" } : null;
  }
  const NAM_RE = /Nam|Hồ Chí Minh|Cần Thơ|Đồng Nai|Long An|Bình Dương|Tiền Giang|Kiên Giang|Gia Lai|Trà Vinh|Khánh Hòa|Lâm Đồng|Đắk Lắk/;
  function buildDir(rows) {
    const by = new Map();
    for (const r of rows) {
      const x = by.get(r.ten_nv) || { bu: {}, nam: 0, bac: 0 };
      if (r.bu) x.bu[r.bu] = (x.bu[r.bu] || 0) + 1;
      if (NAM_RE.test(r.khu_vuc || "")) x.nam++; else x.bac++;
      by.set(r.ten_nv, x);
    }
    const BU = { chcs: ["CH&CS", "CHCS"], cttm: ["CTTM & CTUT", "CTTM"], thnk: ["THNS & CSVT", "NSCT"] };
    return [...by.entries()].map(([n, x]) => {
      const bu = Object.entries(x.bu).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      const area = x.nam > x.bac ? "Miền Nam" : "Miền Bắc";
      return { ps: slug(n), ten_ps: n, bu_code: bu, bu: bu ? BU[bu][0] : null, team: bu ? BU[bu][1] + (area === "Miền Nam" ? " MN" : " MB") : null, area };
    });
  }

  const err = (code) => { throw new Error(code); };
  // Hóa đơn hiện trong popup: A1–A4. Khoá hóa đơn giống debt-api / giai-trinh.js.
  const HD_GT = ["A1", "A2", "A3", "A4"];
  // Giải trình theo nhóm nợ: giống buildTheoNhom() trong debt-api.
  const NHOM_ORDER = ["A4", "A3", "A2", "A1"];
  const thangOk = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(v || "") ? v : null);
  const trText = (v) => String(Math.round(v / 1e5) / 10).replace(".", ",") + " tr";
  // Giải trình kèm HĐ chuyển sang + gộp theo nhóm: bản JS của các hàm cùng tên trong debt-api (esbuild bỏ kiểu).
  const str = (v) => (v == null || v === "" ? null : String(v));
  const kemOf = (sec) => sec && Array.isArray(sec.kem) ? sec.kem : [];
  function locKem(kem, n, hdRows, keys) {
    const conNo = new Map();
    hdRows.forEach((r, i) => {
      if (r.nhom_no === n) conNo.set(keys[i], Number(r.con_no || 0));
    });
    return kem.map((e) => {
      const hd = (Array.isArray(e.hd) ? e.hd : []).filter((k) => conNo.has(k));
      const chon = (Array.isArray(e.hd_chon) ? e.hd_chon : []).filter((k) => conNo.has(k));
      return { ...e, hd, hd_chon: chon.length ? chon : null, so_tien: chon.length ? chon.reduce((t, k) => t + (conNo.get(k) ?? 0), 0) : null };
    }).filter((e) => e.hd.length);
  }
  function buildTheoNhom(hdRows, keys, input, QUA_HAN, curTn = null) {
    const present = NHOM_ORDER.filter((n) => hdRows.some((r) => r.nhom_no === n && Number(r.con_no || 0) > 0.5));
    const out = {};
    const missing = [];
    const phuKin = (n, kem) => {
      const ks = new Set(kem.flatMap((e) => e.hd));
      return kem.length > 0 && hdRows.every((r, i) => r.nhom_no !== n || Number(r.con_no || 0) <= 0.5 || ks.has(keys[i]));
    };
    for (const n of present) {
      const src = input && typeof input === "object" ? input[n] || {} : {};
      const kem = locKem(kemOf(curTn?.[n]), n, hdRows, keys);
      const kemHd = new Set(kem.flatMap((e) => e.hd));
      const want = new Set(Array.isArray(src.hd_chon) ? src.hd_chon.slice(0, 2e3).map((x) => String(x).slice(0, 300)) : []);
      const chon = [];
      let tien = 0;
      hdRows.forEach((r, i) => {
        if (r.nhom_no === n && want.has(keys[i]) && !kemHd.has(keys[i])) {
          chon.push(keys[i]);
          tien += Number(r.con_no || 0);
        }
      });
      const sec = { ke_hoach: str(src.ke_hoach), thang_du_kien: thangOk(src.thang_du_kien), hd_chon: chon.length ? chon : null, so_tien: chon.length ? tien : null };
      if (kem.length) sec.kem = kem;
      if (sec.ke_hoach || sec.thang_du_kien || sec.hd_chon || kem.length) out[n] = sec;
      if (QUA_HAN.includes(n) && !phuKin(n, kem)) {
        for (const f of ["ke_hoach", "thang_du_kien"]) if (!sec[f]) missing.push(n + "." + f);
      }
    }
    if (!present.some((n) => QUA_HAN.includes(n)) && present.includes("A1") && !phuKin("A1", kemOf(out.A1))) {
      for (const f of ["ke_hoach", "thang_du_kien"]) if (!out.A1 || !out.A1[f]) missing.push("A1." + f);
    }
    return { ...mergeTheoNhom(out), missing };
  }
  const uniqJoin = (list, sep) => [...new Set(list.map((x) => String(x ?? "").trim()).filter(Boolean))].join(sep) || null;
  function gopKem(sec) {
    const kem = kemOf(sec);
    if (!kem.length) return sec;
    const byThang = new Map();
    for (const e of kem) {
      const t = e.thang_du_kien ?? "";
      byThang.set(t, [...byThang.get(t) ?? [], e]);
    }
    const out = { ...sec };
    const kemMoi = [];
    for (const [t, list] of byThang) {
      const chon = [...new Set(list.flatMap((e) => e.hd_chon || []))];
      const tien = list.reduce((x, e) => x + (e.so_tien != null ? Number(e.so_tien) : 0), 0);
      if (t && t === out.thang_du_kien) {
        const main = out.hd_chon || [];
        const all = [...main, ...chon.filter((k) => !main.includes(k))];
        out.hd_chon = all.length ? all : null;
        out.so_tien = all.length ? Number(out.so_tien || 0) + tien : null;
        out.ke_hoach = uniqJoin([out.ke_hoach, ...list.map((e) => e.ke_hoach)], "\n");
        continue;
      }
      if (list.length === 1) {
        kemMoi.push(list[0]);
        continue;
      }
      kemMoi.push({
        tu_nv: uniqJoin(list.map((e) => e.tu_nv), ", "),
        ke_hoach: uniqJoin(list.map((e) => e.ke_hoach), "\n"),
        thang_du_kien: t || null,
        hd: [...new Set(list.flatMap((e) => e.hd || []))],
        hd_chon: chon.length ? chon : null,
        so_tien: chon.length ? tien : null
      });
    }
    if (kemMoi.length) out.kem = kemMoi;
    else delete out.kem;
    return out;
  }
  function mergeTheoNhom(out) {
    for (const n of NHOM_ORDER) if (out[n]) out[n] = gopKem(out[n]);
    const secs = NHOM_ORDER.filter((n) => out[n]);
    const parts = secs.flatMap((n) => [{ n, ...out[n] }, ...kemOf(out[n]).map((e) => ({ n, ...e }))]);
    const months = parts.map((x) => x.thang_du_kien).filter(Boolean).sort();
    const allChon = parts.flatMap((x) => x.hd_chon || []);
    const sumTien = parts.reduce((t, x) => t + (x.so_tien || 0), 0);
    return {
      theo_nhom: secs.length ? out : null,
      ke_hoach: parts.filter((x) => x.ke_hoach).map((x) => x.n + " (" + (x.thang_du_kien || "—") + (x.so_tien != null ? " · " + trText(x.so_tien) : "") + "): " + x.ke_hoach).join("\n") || null,
      thang_du_kien: months[0] ?? null,
      hd_chon: allChon.length ? allChon : null,
      so_tien_du_kien: allChon.length ? sumTien : null
    };
  }
  function boHdKhoiGt(g, moved, conNo, het, nhomOfKey, tuNv) {
    const tru = (list) => list.filter((k) => moved.has(k)).reduce((t, k) => t + (conNo.get(k) ?? 0), 0);
    const mang = {};
    const add = (n, e) => {
      if (e.hd.length) (mang[n] = mang[n] || []).push(e);
    };
    if (g.theo_nhom && typeof g.theo_nhom === "object") {
      let doi = false;
      const out = {};
      for (const n of NHOM_ORDER) {
        const sec = g.theo_nhom[n];
        if (!sec) continue;
        const mv = [...moved].filter((k) => nhomOfKey.get(k) === n);
        const old2 = Array.isArray(sec.hd_chon) ? sec.hd_chon : [];
        const kemOld = kemOf(sec);
        const kemHd = new Set(kemOld.flatMap((e) => e.hd || []));
        const mvChinh = mv.filter((k) => !kemHd.has(k));
        if (mvChinh.length && (sec.ke_hoach || sec.thang_du_kien)) {
          const chonMv = old2.filter((k) => moved.has(k));
          add(n, {
            tu_nv: tuNv,
            ke_hoach: sec.ke_hoach ?? null,
            thang_du_kien: sec.thang_du_kien ?? null,
            hd: mvChinh,
            hd_chon: chonMv.length ? chonMv : null,
            so_tien: chonMv.length ? tru(old2) : null
          });
        }
        const kem = [];
        for (const e of kemOld) {
          const hd = Array.isArray(e.hd) ? e.hd : [], ch = Array.isArray(e.hd_chon) ? e.hd_chon : [];
          if (!hd.some((k) => moved.has(k))) {
            kem.push(e);
            continue;
          }
          doi = true;
          const chMv = ch.filter((k) => moved.has(k));
          add(n, { ...e, hd: hd.filter((k) => moved.has(k)), hd_chon: chMv.length ? chMv : null, so_tien: chMv.length ? tru(ch) : null });
          const hdCon = hd.filter((k) => !moved.has(k)), chCon = ch.filter((k) => !moved.has(k));
          if (hdCon.length) kem.push({ ...e, hd: hdCon, hd_chon: chCon.length ? chCon : null, so_tien: chCon.length ? Number(e.so_tien || 0) - tru(ch) : null });
        }
        if (het.has(n)) {
          doi = true;
          continue;
        }
        const chon2 = old2.filter((k) => !moved.has(k));
        if (chon2.length !== old2.length) doi = true;
        const ns = chon2.length === old2.length ? { ...sec } : { ...sec, hd_chon: chon2.length ? chon2 : null, so_tien: chon2.length ? Number(sec.so_tien || 0) - tru(old2) : null };
        if (kem.length) ns.kem = kem;
        else delete ns.kem;
        out[n] = ns;
      }
      return { upd: doi ? mergeTheoNhom(out) : null, mang };
    }
    const old = Array.isArray(g.hd_chon) ? g.hd_chon : [];
    const chon = old.filter((k) => !moved.has(k));
    if (chon.length === old.length) return { upd: null, mang };
    return { upd: { hd_chon: chon.length ? chon : null, so_tien_du_kien: chon.length ? Number(g.so_tien_du_kien || 0) - tru(old) : null }, mang };
  }
  function themKem(tn, mang) {
    const out = { ...tn && typeof tn === "object" ? tn : {} };
    for (const [n, list] of Object.entries(mang)) {
      const sec = out[n] ? { ...out[n] } : { ke_hoach: null, thang_du_kien: null, hd_chon: null, so_tien: null };
      const kem = kemOf(sec).map((e) => ({ ...e }));
      for (const e of list) {
        const same = kem.find((x) => x.tu_nv === e.tu_nv && x.ke_hoach === e.ke_hoach && x.thang_du_kien === e.thang_du_kien);
        if (!same) {
          kem.push({ ...e });
          continue;
        }
        same.hd = [...new Set([...same.hd || [], ...e.hd])];
        const ch = [...new Set([...same.hd_chon || [], ...e.hd_chon || []])];
        same.so_tien = ch.length ? Number(same.so_tien || 0) + Number(e.so_tien || 0) : null;
        same.hd_chon = ch.length ? ch : null;
      }
      sec.kem = kem;
      out[n] = sec;
    }
    return mergeTheoNhom(out);
  }
  const hdKeys = (rows) => { const seen = new Map(); return rows.map((r) => { const b = [r.so_hd ?? "", r.ngay_hd ?? "", r.ngay_den_han ?? ""].join("|"); const n = (seen.get(b) || 0) + 1; seen.set(b, n); return n > 1 ? b + "#" + n : b; }); };

  // ── Quyền: giống debt-api ──
  const norm = (s) => String(s ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  function perm(u) {
    const map = Object.values(S.sale_map);
    const role = u.role;
    const buList = String(u.bu || "").split(/[,;|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const keys = new Set([norm(u.scope), norm(u.username)].filter(Boolean));
    const p = {
      role, all: role === "admin" || role === "manager", bu: null, amNv: new Set(),
      myNv: new Set([...map.filter((m) => m.username === u.username).map((m) => norm(m.ten_nv)),
        ...dir().filter((d) => keys.has(norm(d.ps)) || norm(d.ten_ps) === norm(u.ho_ten)).map((d) => norm(d.ten_ps))]),
      approveNv: new Set(map.filter((m) => m.nguoi_duyet === u.username).map((m) => norm(m.ten_nv))),
      canImport: role === "admin", approveAll: role === "admin" || role === "manager",
    };
    if (role === "product_manager") { if (!buList.length || buList.includes("all")) p.all = true; else p.bu = buList; }
    if (role === "area_manager") {
      const mien = String(u.scope || "").split(",").map((x) => x.trim());
      for (const d of dir()) if ((buList.includes("all") || buList.includes(d.bu_code)) && mien.includes(d.area)) p.amNv.add(norm(d.ten_ps));
    }
    // Sale không có area manager phụ trách thì tự giải trình (giống debt-api).
    p.selfNv = new Set();
    if (p.myNv.size && role !== "area_manager") {
      const cov = new Set(Object.values(USERS).filter((x) => x.role === "area_manager").flatMap((x) => [...perm(x).p.amNv]));
      for (const n of p.myNv) if (!cov.has(n)) p.selfNv.add(n);
    }
    return { p, map };
  }
  const canSee = (p, r) => { const n = norm(r.ten_nv); return p.all || (p.bu && r.bu && p.bu.includes(r.bu)) || p.amNv.has(n) || p.myNv.has(n) || p.approveNv.has(n); };
  const pk = (ma, ng) => String(ma) + "\u0001" + String(ng);
  const uk = (ma, ng, nhom) => pk(ma, ng) + "\u0001" + String(nhom || "");
  // Nhóm giải trình (giống debt-api): từ kỳ TACH_SALE_TU luôn "nv:<tên sale>"; trước đó "am:<username>" theo
  // area manager phụ trách, không thì "nv:<tên sale>".
  const TACH_SALE_TU = "2026-11";
  const amUsers = () => Object.values(USERS).filter((x) => x.role === "area_manager");
  function nhomOf(nv, ky) {
    const n = norm(nv);
    if (ky >= TACH_SALE_TU) return "nv:" + n;
    const am = amUsers().map((x) => x.username).sort().find((un) => perm(USERS[un]).p.amNv.has(n));
    return am ? "am:" + am : "nv:" + n;
  }
  // mine = đơn vị có KH của chính sale đang xem: sale sửa được cả đơn vị "am:" (giống debt-api, 2026-12-07)
  const canEditNhom = (p, me, nhom, mine) => p.role === "admin" || p.role === "manager" || !!mine
    || (nhom.startsWith("am:") && p.role === "area_manager" && nhom.slice(3) === me)
    || (nhom.startsWith("nv:") && (p.selfNv.has(nhom.slice(3)) || p.amNv.has(nhom.slice(3))));
  // Sale nhận được hóa đơn chuyển (giống dsSale() trong debt-api).
  const dsSale = () => [...new Map(dir().filter((d) => d.ten_ps).map((d) => [norm(d.ten_ps), { ten_nv: d.ten_ps, bu: d.bu, team: d.team, area: d.area, active: true }])).values()]
    .sort((a, b) => String(a.bu || "").localeCompare(String(b.bu || "")) || a.ten_nv.localeCompare(b.ten_nv, "vi"));
  const canEdit = (p, nv) => p.role === "admin" || p.role === "manager" || p.amNv.has(norm(nv)) || p.selfNv.has(norm(nv));
  const canApprove = (p, nv) => p.approveAll || p.approveNv.has(norm(nv));

  function agg(rows) {
    const m = new Map();
    for (const r of rows) {
      if (r.loai_tru) continue;
      const k = [r.ky, r.ma_kh, r.ten_nv, r.nganh_hang, r.nhom_no, r.khong_chung_tu].join("|");
      let a = m.get(k);
      if (!a) m.set(k, a = { ky: r.ky, ma_kh: r.ma_kh, ten_kh: r.ten_kh, ten_nv: r.ten_nv, nganh_hang: r.nganh_hang, bu: r.bu, loai_hinh: r.loai_hinh, khu_vuc: r.khu_vuc, nhom_no: r.nhom_no, khong_chung_tu: r.khong_chung_tu, con_no: 0, so_hd: 0, max_ngay_qua_han: 0 });
      a.con_no += r.con_no; a.so_hd++; a.max_ngay_qua_han = Math.max(a.max_ngay_qua_han, r.so_ngay_qua_han || 0);
    }
    return [...m.values()];
  }
  const now = () => new Date().toISOString();
  const kyRow = (ky) => S.ky[ky];

  async function call(action, p, token) {
    await state();
    if (action === "login") {
      const u = userOf(String(p.username || "").trim());
      if (!u) err("invalid");
      if (p.newPassword) return { ok: true, changed: true };
      return { ok: true, token: "demo:" + u.username, ...u };
    }
    const u = token && token.startsWith("demo:") ? userOf(token.slice(5)) : null;
    if (!u) err("unauthorized");
    const { p: P, map } = perm(u);

    switch (action) {
      case "whoami":
        return { ok: true, user: u, permission: { all: P.all, bu: P.bu, giaiTrinh: P.amNv.size > 0 || P.myNv.size > 0 || P.role === "admin", canImport: P.canImport, approveAll: P.approveAll } };
      case "list_ky":
        return { ok: true, rows: Object.values(S.ky).filter((k) => k.import_id).sort((a, b) => b.ky.localeCompare(a.ky))
          .map((k) => (P.all ? k : { ...k, bien_dong: null, doi_chieu: null })) };
      case "get_ky": {
        const meta = kyRow(p.ky); if (!meta) err("not_found");
        const kys = [p.ky, meta.ky_truoc];
        const cache = new Map(); const nh = (nv, ky) => { const ck = ky + "|" + nv; if (!cache.has(ck)) cache.set(ck, nhomOf(nv, ky)); return cache.get(ck); };
        let cn = (S.cong_no[meta.import_id] || []).filter((r) => kys.includes(r.ky));
        // File dữ liệu công nợ (từ T11/2026) không có kỳ trước → lấy từ batch của kỳ trước (giống debt-api).
        const prevK = meta.ky_truoc && S.ky[meta.ky_truoc];
        if (meta.ky_truoc && !cn.some((r) => r.ky === meta.ky_truoc) && prevK && prevK.import_id)
          cn = [...(S.cong_no[prevK.import_id] || []).filter((r) => r.ky === meta.ky_truoc), ...cn];
        const bcId = meta.import_bc_id || meta.import_id;
        const all = agg(cn).map((r) => ({ ...r, nhom_gt: nh(r.ten_nv, r.ky) }));
        const aggV = all.filter((r) => canSee(P, r));
        const ukr = (r) => uk(r.ma_kh, r.nganh_hang, r.nhom_gt);
        const unitNhom = new Map(aggV.map((r) => [ukr(r), r.nhom_gt]));
        const unitMine = new Set(aggV.filter((r) => P.myNv.has(norm(r.ten_nv))).map(ukr));
        const label = {};
        for (const nhom of new Set(unitNhom.values())) label[nhom] = nhom.startsWith("am:") ? (USERS[nhom.slice(3)] || {}).ho_ten || nhom.slice(3) : (all.find((r) => r.nhom_gt === nhom) || {}).ten_nv || nhom.slice(3);
        return {
          ok: true, meta: P.all ? meta : { ...meta, bien_dong: null, doi_chieu: null },
          agg: aggV,
          hang_vay: (S.hang_vay[bcId] || []).filter((r) => canSee(P, r)),
          thu_tien: (S.thu_tien[bcId] || []).map((r) => ({ ...r, nhom_gt: nh(r.ten_nv, r.ky) })).filter((r) => canSee(P, r)),
          giai_trinh: S.giai_trinh.filter((g) => kys.includes(g.ky) && unitNhom.has(uk(g.ma_kh, g.nganh_hang, g.nhom_gt))).map((g) => {
            const k = uk(g.ma_kh, g.nganh_hang, g.nhom_gt);
            const rows = all.filter((r) => ukr(r) === k);
            const full = P.all || rows.every((r) => canSee(P, r));
            const NHOM = nhomGt(p.ky);
            const qh = rows.filter((r) => r.ky === p.ky && NHOM.includes(r.nhom_no)).reduce((t, r) => t + r.con_no, 0);
            const qhN = new Set(rows.filter((r) => r.ky === p.ky && NHOM.includes(r.nhom_no) && r.con_no > 0.5).map((r) => r.nhom_no));
            const thieu = !!g.theo_nhom && [...qhN].some((n) => !(g.theo_nhom[n] && (g.theo_nhom[n].ke_hoach || kemOf(g.theo_nhom[n]).some((e) => e.ke_hoach))));
            const cap = g.ky === p.ky && (thieu || (g.du_no_qua_han != null && Math.abs(qh - g.du_no_qua_han) > Math.max(10e6, 0.1 * Math.abs(g.du_no_qua_han))));
            return full ? { ...g, _can_cap_nhat: cap } : { ...g, du_no_qua_han: null, ten_nv: null, _can_cap_nhat: cap };
          }),
          can_edit_keys: meta.khoa ? [] : P.role === "admin" || P.role === "manager" ? null : [...unitNhom.entries()].filter(([k, nhom]) => canEditNhom(P, u.username, nhom, unitMine.has(k))).map(([k]) => k),
          nhom_label: label,
          phe_duyet: PHE_DUYET,
          ps_dir: [...new Set([...aggV, ...(S.hang_vay[bcId] || []).filter((r) => canSee(P, r))].map((r) => r.ten_nv))].map((nv) => {
            const d = dir().find((x) => norm(x.ten_ps) === norm(nv));
            return { ten_nv: nv, bu: d ? d.bu : null, bu_code: d ? d.bu_code : null, team: d ? d.team : null, area: d ? d.area : null };
          }),
        };
      }
      case "get_kh": {
        const meta = kyRow(p.ky); if (!meta) err("not_found");
        const rows = (S.cong_no[meta.import_id] || []).filter((r) => r.ky === p.ky && r.ma_kh === p.ma_kh && r.nganh_hang === p.nganh_hang && !r.loai_tru && HD_GT.includes(r.nhom_no) && nhomOf(r.ten_nv, p.ky) === p.nhom_gt)
          .sort((a, b) => b.so_ngay_qua_han - a.so_ngay_qua_han);
        const hd = P.all ? rows : rows.filter((r) => canSee(P, r));
        if (!hd.length) err("forbidden");
        const full = hd.length === rows.length;
        const hist = S.giai_trinh.filter((g) => g.ma_kh === p.ma_kh && g.nganh_hang === p.nganh_hang && g.nhom_gt === p.nhom_gt).sort((a, b) => b.ky.localeCompare(a.ky))
          .map((g) => (full ? g : { ...g, du_no_qua_han: null, ten_nv: null }));
        const ids = hist.map((h) => h.id);
        return { ok: true, hoa_don: hd, lich_su: hist, log: S.log.filter((l) => ids.includes(l.giai_trinh_id)).sort((a, b) => b.luc.localeCompare(a.luc)).map((l) => (full ? l : { ...l, noi_dung: null })),
          ds_sale: P.canImport && !meta.khoa ? dsSale() : undefined };
      }
      // Admin chuyển hóa đơn sang sale khác (giống debt-api chuyen_hd, sql/09).
      case "chuyen_hd": {
        if (!P.canImport) err("forbidden");
        const meta = kyRow(p.ky); if (!meta) err("not_found"); if (meta.khoa) err("ky_da_khoa");
        const den = (dsSale().find((x) => norm(x.ten_nv) === norm(p.ten_nv)) || {}).ten_nv;
        if (!den) err("sale_khong_hop_le");
        const want = new Set((p.so_hd || []).map(String));
        const pair = (S.cong_no[meta.import_id] || []).filter((r) => r.ky === p.ky && r.ma_kh === p.ma_kh && r.nganh_hang === p.nganh_hang);
        const moving = pair.filter((r) => want.has(String(r.so_hd ?? "")) && norm(r.ten_nv) !== norm(den));
        if (!moving.length) err("khong_co_hd_chuyen");
        const mv = new Set(moving);
        const live = pair.filter((r) => !r.loai_tru);
        const mangAll = {};
        for (const nhom of new Set(moving.map((r) => nhomOf(r.ten_nv, p.ky)))) {
          const g = S.giai_trinh.find((x) => x.ky === p.ky && x.ma_kh === p.ma_kh && x.nganh_hang === p.nganh_hang && x.nhom_gt === nhom);
          if (!g) continue;
          const unit = live.filter((r) => nhomOf(r.ten_nv, p.ky) === nhom);
          const hdRows = unit.filter((r) => HD_GT.includes(r.nhom_no)).sort((a, b) => b.so_ngay_qua_han - a.so_ngay_qua_han);
          const keys = hdKeys(hdRows);
          const moved = new Set(keys.filter((_, i) => mv.has(hdRows[i])));
          const conNo = new Map(keys.map((k, i) => [k, hdRows[i].con_no]));
          const coNo = (rs) => new Set(rs.filter((r) => r.con_no > 0.5).map((r) => r.nhom_no));
          const conLai = coNo(hdRows.filter((r) => !mv.has(r)));
          const het = new Set([...coNo(hdRows)].filter((n) => !conLai.has(n)));
          const tuNv = [...new Set(moving.filter((r) => nhomOf(r.ten_nv, p.ky) === nhom).map((r) => r.ten_nv))].join(", ");
          const bo = boHdKhoiGt(g, moved, conNo, het, new Map(keys.map((k, i) => [k, hdRows[i].nhom_no])), tuNv);
          for (const [n, list] of Object.entries(bo.mang)) (mangAll[n] = mangAll[n] || []).push(...list);
          if (bo.upd) Object.assign(g, bo.upd);
          const truDuNo = unit.filter((r) => mv.has(r) && nhomGt(p.ky).includes(r.nhom_no)).reduce((t, r) => t + r.con_no, 0);
          if (g.du_no_qua_han != null) g.du_no_qua_han -= truDuNo;
          S.log.push({ id: S.seq++, giai_trinh_id: g.id, hanh_dong: "chuyen_hd", nguoi: u.username, luc: now(),
            noi_dung: { so_hd: moving.filter((r) => nhomOf(r.ten_nv, p.ky) === nhom).map((r) => r.so_hd), den_nv: den, bo_tich: [...moved], tru_du_no: truDuNo, ly_do: p.ly_do || null } });
        }
        // Đơn vị nhận: giải trình đi theo HĐ (phần kèm), giống debt-api.
        const nhomDen = nhomOf(den, p.ky);
        let gDen = S.giai_trinh.find((x) => x.ky === p.ky && x.ma_kh === p.ma_kh && x.nganh_hang === p.nganh_hang && x.nhom_gt === nhomDen);
        const coMang = Object.keys(mangAll).length > 0;
        if (coMang) {
          const kemHd = new Set(Object.values(mangAll).flat().flatMap((e) => e.hd));
          const unitDen = live.filter((r) => mv.has(r) || nhomOf(r.ten_nv, p.ky) === nhomDen);
          const hdDen = unitDen.filter((r) => HD_GT.includes(r.nhom_no)).sort((a, b) => b.so_ngay_qua_han - a.so_ngay_qua_han);
          const keysDen = hdKeys(hdDen);
          const congKem = hdDen.filter((r, i) => kemHd.has(keysDen[i]) && nhomGt(p.ky).includes(r.nhom_no)).reduce((t, r) => t + r.con_no, 0);
          const merged = themKem(gDen ? gDen.theo_nhom : null, mangAll);
          if (gDen) { Object.assign(gDen, merged); if (gDen.du_no_qua_han != null) gDen.du_no_qua_han += congKem; }
          else {
            const phuHet = hdDen.every((r, i) => !nhomGt(p.ky).includes(r.nhom_no) || r.con_no <= 0.5 || kemHd.has(keysDen[i]));
            S.giai_trinh.push(gDen = { id: S.seq++, ky: p.ky, ma_kh: p.ma_kh, nganh_hang: p.nganh_hang, nhom_gt: nhomDen, ten_nv: den, ten_kh: (pair[0] || {}).ten_kh || null,
              du_no_qua_han: congKem, ...merged, trang_thai: phuHet ? "cho_duyet" : "nhap", nguoi_cap_nhat: u.username, cap_nhat_luc: now(), nhan_xet: null, nguoi_duyet: null, duyet_luc: null });
          }
        }
        if (gDen) S.log.push({ id: S.seq++, giai_trinh_id: gDen.id, hanh_dong: "nhan_hd", nguoi: u.username, luc: now(),
          noi_dung: { so_hd: moving.map((r) => r.so_hd), tu_nv: [...new Set(moving.map((r) => r.ten_nv))], kem: coMang ? mangAll : null, ly_do: p.ly_do || null } });
        for (const r of moving) { const goc = r.ten_nv_goc || r.ten_nv; r.ten_nv_goc = norm(goc) === norm(den) ? null : goc; r.ten_nv = den; }
        await save(S);
        return { ok: true, chuyen: moving.length, den_nv: den, nhom_gt: nhomOf(den, p.ky) };
      }
      case "save_gt": {
        const meta = kyRow(p.ky); if (!meta) err("not_found"); if (meta.khoa) err("ky_da_khoa");
        const rowsAll = (S.cong_no[meta.import_id] || []).filter((r) => r.ky === p.ky && r.ma_kh === p.ma_kh && r.nganh_hang === p.nganh_hang && !r.loai_tru && nhomOf(r.ten_nv, p.ky) === p.nhom_gt);
        if (!rowsAll.length) err("not_found");
        const nvs = [...new Set(rowsAll.map((r) => r.ten_nv))].sort();
        if (!canEditNhom(P, u.username, p.nhom_gt, rowsAll.some((r) => P.myNv.has(norm(r.ten_nv))))) err("forbidden");
        let cur = S.giai_trinh.find((g) => g.ky === p.ky && g.ma_kh === p.ma_kh && g.nganh_hang === p.nganh_hang && g.nhom_gt === p.nhom_gt);
        if (PHE_DUYET && cur && !["nhap", "tra_lai"].includes(cur.trang_thai)) err("da_gui_khong_sua");
        if (!PHE_DUYET) p = { ...p, submit: true };
        const NHOM = nhomGt(p.ky);
        const qh = rowsAll.filter((r) => NHOM.includes(r.nhom_no));
        const f = p.fields || {};
        const hdRows = rowsAll.filter((r) => HD_GT.includes(r.nhom_no)).sort((a, b) => b.so_ngay_qua_han - a.so_ngay_qua_han);
        const keys = hdKeys(hdRows), want = new Set(Array.isArray(f.hd_chon) ? f.hd_chon.map(String) : []);
        const chon = keys.filter((k) => want.has(k));
        const tn = f.theo_nhom && typeof f.theo_nhom === "object" ? buildTheoNhom(hdRows, keys, f.theo_nhom, NHOM, cur ? cur.theo_nhom : null) : null;
        const rec = {
          ky: p.ky, ma_kh: p.ma_kh, nganh_hang: p.nganh_hang, nhom_gt: p.nhom_gt, ten_nv: nvs.join(", "), ten_kh: f.ten_kh || (rowsAll[0] && rowsAll[0].ten_kh) || null,
          du_no_qua_han: qh.reduce((t, r) => t + r.con_no, 0),
          ke_hoach: tn ? tn.ke_hoach : f.ke_hoach || null, theo_nhom: tn ? tn.theo_nhom : null,
          hd_chon: tn ? tn.hd_chon : chon.length ? chon : null,
          so_tien_du_kien: tn ? tn.so_tien_du_kien : chon.length ? hdRows.reduce((t, r, i) => t + (want.has(keys[i]) ? r.con_no : 0), 0) : null,
          thang_du_kien: tn ? tn.thang_du_kien : thangOk(f.thang_du_kien),
          trang_thai: p.submit ? "cho_duyet" : "nhap", nguoi_cap_nhat: u.username, cap_nhat_luc: now(),
        };
        if (p.submit) {
          const miss = tn ? tn.missing : ["ke_hoach", "thang_du_kien"].filter((k) => !rec[k]);
          if (miss.length) err("thieu_thong_tin:" + miss.join(","));
          rec.nguoi_gui = u.username; rec.gui_luc = now();
        }
        if (cur) Object.assign(cur, rec); else S.giai_trinh.push(cur = { id: S.seq++, nhan_xet: null, nguoi_duyet: null, duyet_luc: null, ...rec });
        S.log.push({ id: S.seq++, giai_trinh_id: cur.id, hanh_dong: p.submit ? "gui" : "luu", noi_dung: rec, nguoi: u.username, luc: now() });
        await save(S);
        const fullSave = P.all || rowsAll.every((r) => canSee(P, r));
        return { ok: true, row: fullSave ? { ...cur, _can_cap_nhat: false } : { ...cur, du_no_qua_han: null, ten_nv: null, _can_cap_nhat: false } };
      }
      case "review_gt": {
        if (!PHE_DUYET) err("phe_duyet_tat");
        const cur = S.giai_trinh.find((g) => g.id === Number(p.id)); if (!cur) err("not_found");
        const meta = kyRow(cur.ky); if (meta && meta.khoa) err("ky_da_khoa");
        const bus = [...new Set((S.cong_no[meta.import_id] || []).filter((r) => r.ten_nv === cur.ten_nv).map((r) => r.bu).filter(Boolean))];
        if (!canApprove(P, cur.ten_nv)) err("forbidden");
        const decision = p.decision === "duyet" ? "da_duyet" : p.decision === "tra_lai" ? "tra_lai" : null;
        if (!decision) err("bad_payload");
        if (!(cur.trang_thai === "cho_duyet" || (cur.trang_thai === "da_duyet" && decision === "tra_lai"))) err("trang_thai_khong_hop_le");
        if (decision === "tra_lai" && !p.nhan_xet) err("thieu_thong_tin:nhan_xet");
        Object.assign(cur, { trang_thai: decision, nhan_xet: p.nhan_xet || null, nguoi_duyet: u.username, duyet_luc: now() });
        S.log.push({ id: S.seq++, giai_trinh_id: cur.id, hanh_dong: decision === "da_duyet" ? "duyet" : "tra_lai", noi_dung: { nhan_xet: p.nhan_xet }, nguoi: u.username, luc: now() });
        await save(S);
        return { ok: true, row: cur };
      }
      case "import_check": {
        if (!P.canImport) err("forbidden");
        const k = S.ky[p.ky];
        const pk = p.ky_truoc && S.ky[p.ky_truoc];
        const loai_tru_truoc = pk && pk.import_id ? (S.cong_no[pk.import_id] || []).filter((r) => r.ky === p.ky_truoc && r.loai_tru)
          .map((r) => ({ ma_kh: r.ma_kh, so_hd: r.so_hd, note: r.note || null })) : [];
        if (!k) return { ok: true, exists: false, loai_tru_truoc };
        const bcB = S.batches[k.import_bc_id || k.import_id];
        const coBc = !!k.import_bc_id || !!(bcB && bcB.so_dong && (bcB.so_dong.hang_vay || bcB.so_dong.thu_tien));
        return { ok: true, exists: !!k.import_id, khoa: !!k.khoa, loai_tru_truoc,
          bao_cao: coBc ? { file_name: bcB.file_name || null, created_at: bcB.created_at || null, created_by: bcB.created_by || null, so_dong: bcB.so_dong || null } : null, imported_at: k.imported_at, imported_by: k.imported_by, file_name: k.file_name || null,
          doi_chieu: k.doi_chieu, giai_trinh: S.giai_trinh.filter((g) => g.ky === p.ky),
          nhom_by_nv: Object.fromEntries(dir().map((d) => [norm(d.ten_ps), nhomOf(d.ten_ps, p.ky)])) };
      }
      case "import_begin": {
        if (!P.canImport) err("forbidden");
        if (S.ky[p.ky] && S.ky[p.ky].khoa) err("ky_da_khoa");
        const id = "b" + S.seq++;
        S.batches[id] = { id, ky: p.ky, loai: p.loai === "bao_cao" ? "bao_cao" : "cong_no", trang_thai: "dang_nap", file_name: p.file_name || null, created_by: u.username, created_at: now() };
        S.cong_no[id] = []; S.hang_vay[id] = []; S.thu_tien[id] = [];
        return { ok: true, import_id: id };
      }
      case "import_rows": {
        if (!P.canImport) err("forbidden");
        const b = S.batches[p.import_id]; if (!b || b.trang_thai !== "dang_nap") err("batch_khong_hop_le");
        if (b.loai === "bao_cao" && p.table === "cong_no") err("bad_payload");
        S[p.table][p.import_id].push(...p.rows);
        return { ok: true, inserted: p.rows.length };
      }
      case "import_commit": {
        if (!P.canImport) err("forbidden");
        const b = S.batches[p.import_id]; if (!b) err("batch_khong_hop_le");
        const old = S.ky[b.ky];
        if (old && old.khoa) err("ky_da_khoa");
        // Giống debt-api import_commit: bao_cao chỉ thay hàng vay / thu tiền; cong_no file mới chỉ thay công nợ.
        const m = p.meta || {};
        const laBC = b.loai === "bao_cao", du = !laBC && !!m.co_bao_cao;
        const cnId = laBC ? (old && old.import_id) || null : b.id;
        let bcId = laBC || du ? b.id : (old && old.import_bc_id) || null;
        if (!laBC && !du && !bcId && old && old.import_id) {
          const ob = S.batches[old.import_id];
          if (ob && ob.so_dong && (ob.so_dong.hang_vay || ob.so_dong.thu_tien)) bcId = old.import_id;
        }
        b.trang_thai = "xong"; b.so_dong = p.so_dong || null;
        const keep = new Set([b.id, cnId, bcId].filter(Boolean));
        for (const id of Object.keys(S.batches)) {
          if (S.batches[id].ky === b.ky && !keep.has(id)) { delete S.cong_no[id]; delete S.hang_vay[id]; delete S.thu_tien[id]; delete S.batches[id]; }
        }
        if (bcId && cnId && bcId !== cnId) { S.cong_no[bcId] = []; S.hang_vay[cnId] = []; S.thu_tien[cnId] = []; }
        S.ky[b.ky] = { ky: b.ky, ky_truoc: laBC ? (old && old.ky_truoc) || m.ky_truoc : m.ky_truoc,
          ngay_bao_cao: laBC || du ? m.ngay_bao_cao || (old && old.ngay_bao_cao) || null : (old && old.ngay_bao_cao) || m.ngay_bao_cao,
          han_giai_trinh: old ? old.han_giai_trinh : null, khoa: old ? old.khoa : false,
          import_id: cnId, import_bc_id: bcId && bcId !== cnId ? bcId : null,
          bien_dong: laBC || du ? m.bien_dong || (old && old.bien_dong) || null : (old && old.bien_dong) || null,
          doi_chieu: du ? m.doi_chieu : { ...((old && old.doi_chieu) || {}), ...(m.doi_chieu || {}) },
          imported_by: u.username, imported_at: now() };
        // Demo: dựng danh mục PS (tài khoản sale = tên không dấu, miền đoán theo khu vực).
        const known = new Set(dir().map((d) => d.ten_ps));
        S.dm_ps = [...dir(), ...buildDir((S.cong_no[b.id] || []).filter((r) => r.ky === b.ky && !known.has(r.ten_nv)))];
        await save(S);
        return { ok: true };
      }
      case "import_abort": {
        delete S.batches[p.import_id]; delete S.cong_no[p.import_id]; delete S.hang_vay[p.import_id]; delete S.thu_tien[p.import_id];
        return { ok: true };
      }
      case "set_ky": {
        if (P.role !== "admin") err("forbidden");
        const k = S.ky[p.ky]; if (!k) err("not_found");
        if ("han_giai_trinh" in p) { if (k.khoa) err("ky_da_khoa"); k.han_giai_trinh = p.han_giai_trinh || null; }
        if ("khoa" in p && !!p.khoa !== !!k.khoa) { k.khoa = !!p.khoa; k.khoa_boi = u.username; k.khoa_luc = new Date().toISOString(); }
        await save(S);
        return { ok: true, row: { ky: k.ky, khoa: k.khoa, khoa_boi: k.khoa_boi || null, khoa_luc: k.khoa_luc || null, han_giai_trinh: k.han_giai_trinh } };
      }
      case "list_sale_map": {
        if (P.role !== "admin") err("forbidden");
        const latest = Object.values(S.ky).sort((a, b) => b.ky.localeCompare(a.ky))[0];
        const names = latest ? [...new Set([...(S.cong_no[latest.import_id] || []), ...(S.hang_vay[latest.import_bc_id || latest.import_id] || [])].map((r) => r.ten_nv))].sort() : [];
        const all = [...Object.values(USERS), ...dir().map((d) => ({ username: d.ps, ho_ten: d.ten_ps, role: "ps", bu: d.bu_code, scope: d.ps }))];
        const users = all.map((x) => ({ username: x.username, ho_va_ten: x.ho_ten, role: x.role, bu: x.bu }));
        const auto = {};
        for (const n of names) {
          const d = dir().find((x) => norm(x.ten_ps) === norm(n));
          if (!d) { auto[n] = null; continue; }
          const sale = all.filter((x) => x.role === "ps" && norm(x.scope) === norm(d.ps)).map((x) => x.username);
          const am = all.filter((x) => x.role === "area_manager" && perm(x).p.amNv.has(norm(n))).map((x) => x.username);
          auto[n] = { area: d.area, bu: d.bu_code, bu_name: d.bu, team: d.team, sale, am, tu_gt: !am.length && sale.length > 0 };
        }
        return { ok: true, rows: Object.values(S.sale_map), users, ten_nv: names, auto };
      }
      case "save_sale_map": {
        if (P.role !== "admin") err("forbidden");
        for (const r of p.rows) S.sale_map[r.ten_nv] = { ten_nv: r.ten_nv, username: r.username || null, nguoi_duyet: r.nguoi_duyet || null, ghi_chu: r.ghi_chu || null };
        await save(S);
        return { ok: true, saved: p.rows.length };
      }
      default: err("unknown_action");
    }
  }

  async function reset() { S = empty(); await save(S); }
  window.DEBT_MOCK = { call, reset };
})();
