// Theo sale: bảng theo từng sale. Kèm tab "Tổng hợp A1–A4" (mọi role, theo quyền): nhóm nợ × BU/team.
(function () {
  const { useState } = React;
  const h = React.createElement;
  const UI = window.DEBT_UI;
  const D = window.DEBT_DATA;
  const R = window.DEBT_ROUTER;
  const { T, fmtTr, fmtPct, fmtKyLabel } = UI;

  // ── Dùng chung 2 bảng ──
  // Nền dòng đặc (không trong suốt) để cột cố định bên trái không lộ chữ của cột cuộn bên dưới.
  const ROW_BG = (i) => (i % 2 ? "bg-[#f7f8fa]" : "bg-white");
  const ROW_HOVER = "group-hover:bg-[#eef5ff]";
  const STICKY_L = "sticky left-0 z-[1] shadow-[inset_-1px_0_0_#dadde1]";
  const BL = " border-l border-slate-200";
  // Chiều cao bảng theo màn hình: hàng tiêu đề và dòng tổng cố định, chỉ thân bảng cuộn.
  const SCROLL_STYLE = { maxHeight: "max(420px, calc(100vh - 340px))" };
  const store = {
    get: (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* bỏ qua */ } },
  };

  // Thanh tiến độ giải trình: < 50% đỏ, 50–99% vàng, 100% xanh.
  const pctBar = (p) => (p >= 1 ? "bg-green-600" : p >= 0.5 ? "bg-amber-400" : "bg-red-500");
  const pctTxt = (p) => (p >= 1 ? "text-green-700" : p >= 0.5 ? "text-amber-700" : "text-red-600");
  const Progress = ({ done, total, width = "w-14", text }) => {
    const p = total ? done / total : 0;
    return h("span", { className: "inline-flex items-center justify-end gap-2 whitespace-nowrap", title: done + "/" + total },
      h("span", { className: "h-1.5 overflow-hidden rounded-full bg-slate-200 " + width },
        h("span", { className: "block h-full rounded-full " + pctBar(p), style: { width: Math.min(100, p * 100) + "%" } })),
      h("span", { className: "tabular-nums font-medium " + pctTxt(p) }, text != null ? text : fmtPct(p, 0)));
  };

  // Số tiền: theo dòng công nợ của chính sale. Tiến độ giải trình: mỗi cặp KH × ngành tính cho mọi sale trong cặp.
  function build(data, f) {
    const ky = data.meta.ky, kt = data.meta.ky_truoc;
    const m = new Map();
    const get = (nv) => {
      if (!m.has(nv)) m.set(nv, { nv, tong: 0, A1: 0, qh: 0, qhP: 0, thu: 0, need: 0, st: {}, camKet: 0, camKetThu: 0 });
      return m.get(nv);
    };
    for (const r of D.applyFilter(data.agg, f)) {
      const s = get(r.ten_nv);
      if (r.ky === ky) {
        s.tong += r.con_no;
        if (r.nhom_no === "A1") s.A1 += r.con_no;
        if (D.NHOM_TREN_AT.includes(r.nhom_no)) s.qh += r.con_no; // cột "A2–A4" (A1 có cột riêng)
      } else if (r.ky === kt && D.NHOM_TREN_AT.includes(r.nhom_no)) s.qhP += r.con_no;
    }
    for (const t of D.applyFilter(data.thu_tien, f)) if (m.has(t.ten_nv)) get(t.ten_nv).thu += t.so_tien;
    for (const k of D.buildKhach(data, f)) {
      for (const nv of k.nv) {
        const s = get(nv);
        if (k.can_gt) { s.need++; s.st[k.trang_thai] = (s.st[k.trang_thai] || 0) + 1; }
        // Giải trình kỳ trước hẹn thu trong/trước kỳ này: đếm cặp KH × ngành, và cặp đã có tiền về trong tháng
        const g = k.gt_prev;
        if (g && g.thang_du_kien && g.thang_du_kien <= ky) { s.camKet++; if (k.thu > 0) s.camKetThu++; }
      }
    }
    return [...m.values()].filter((s) => s.tong || s.qhP || s.need);
  }

  // ── Bảng tổng hợp: nhóm nợ (A4→A1) × khách hàng, cột theo BU → team (dm_ps), cột cuối = đã giải trình chưa ──
  const BU_FALLBACK = { chcs: "CH&CS", cttm: "CTTM & CTUT", thnk: "THNS & CSVT" };
  const NO_TEAM = "(chưa có trong dm_ps)";
  const SEP = "\u0001";

  // Nhóm hiển thị trong bảng tổng hợp: A4 → A1. Nhóm bắt buộc giải trình theo kỳ: D.nhomGt(ky).
  const PIVOT_NHOM = ["A4", "A3", "A2", "A1"];

  // Cộng dồn 1 nhóm nợ từ các dòng KH × người giải trình (dùng cả khi lọc trên màn hình).
  // Đếm theo KH: KH xong khi mọi dòng phải giải trình của KH trong nhóm đều xong.
  function summarize(nhom, items) {
    const sub = {}; let tong = 0;
    const kh = new Map(); // ma_kh → true nếu xong hết
    for (const x of items) {
      for (const [k, v] of Object.entries(x.cells)) sub[k] = (sub[k] || 0) + v;
      tong += x.tong;
      if (x.gt.need) kh.set(x.ma_kh, (kh.has(x.ma_kh) ? kh.get(x.ma_kh) : true) && x.gt.done === x.gt.total);
    }
    return { nhom, items, sub, tong, nKh: new Set(items.map((x) => x.ma_kh)).size, need: kh.size, done: [...kh.values()].filter(Boolean).length };
  }
  // Tổng tiền dự kiến thu trong giải trình của các dòng đang hiện. Bản chung (chưa tách nhóm) hiện ở cả A2–A4
  // nhưng chỉ có 1 số tiền → mỗi đơn vị giải trình chỉ cộng 1 lần.
  function grandOf(groups) {
    const grand = {}; let grandTong = 0, duKien = 0;
    const legacy = new Set();
    for (const g of groups) {
      for (const [k, v] of Object.entries(g.sub)) grand[k] = (grand[k] || 0) + v;
      grandTong += g.tong;
      for (const x of g.items) for (const { k, sec } of x.gt.items) {
        const tien = sec ? Number(sec.so_tien) || 0 : 0;
        if (!tien) continue;
        if (D.isLegacyGt(k.gt)) { if (legacy.has(k.key)) continue; legacy.add(k.key); }
        duKien += tien;
      }
    }
    return { grand, grandTong, duKien };
  }
  const duKienText = (o) => fmtTr(o.duKien, 1) + " tr (" + fmtPct(o.grandTong ? o.duKien / o.grandTong : null) + ")";

  // mode "team": cột BU → team (mặc định, giống file Excel); "bu": gộp team về BU cho bảng hẹp.
  function buildPivot(data, f, mode = "team") {
    const ky = data.meta.ky;
    const dir = new Map((data.ps_dir || []).map((d) => [d.ten_nv, d]));
    const colOf = (r) => {
      const d = dir.get(r.ten_nv);
      const c = d && d.team ? { bu: d.bu || BU_FALLBACK[d.bu_code] || d.bu_code || "Khác", team: d.team } : { bu: BU_FALLBACK[r.bu] || "Khác", team: NO_TEAM };
      return mode === "bu" ? { bu: c.bu, team: "" } : c;
    };
    const rows = D.applyFilter(data.agg, f).filter((r) => r.ky === ky && PIVOT_NHOM.includes(r.nhom_no));
    const cols = new Map();   // bu|team → {bu, team}
    // Dòng = KH × người giải trình (nhom_gt): KH có 2 người giải trình → 2 dòng, mỗi dòng đúng số tiền của mình.
    const groups = new Map(); // nhóm → Map(ma_kh|nhom_gt → dòng)
    const nhomLabel = data.nhom_label || {};
    for (const r of rows) {
      const c = colOf(r), ck = c.bu + SEP + c.team;
      cols.set(ck, c);
      if (!groups.has(r.nhom_no)) groups.set(r.nhom_no, new Map());
      const g = groups.get(r.nhom_no);
      const nhomGt = r.nhom_gt || "";
      const rk = r.ma_kh + SEP + nhomGt;
      const x = g.get(rk) || { key: rk, ma_kh: r.ma_kh, ten_kh: r.ten_kh, nhom_gt: nhomGt, nhom_label: nhomLabel[nhomGt] || nhomGt.replace(/^(am|nv):/, ""), cells: {}, tong: 0, nganh: new Set() };
      x.cells[ck] = (x.cells[ck] || 0) + r.con_no; x.tong += r.con_no; x.nganh.add(r.nganh_hang);
      g.set(rk, x);
    }
    const colList = [...cols.entries()].map(([key, c]) => ({ key, ...c }))
      .sort((a, b) => a.bu.localeCompare(b.bu, "vi") || (a.team === NO_TEAM) - (b.team === NO_TEAM) || a.team.localeCompare(b.team, "vi"));
    const bus = [];
    for (const c of colList) { const last = bus[bus.length - 1]; if (last && last.bu === c.bu) last.n++; else bus.push({ bu: c.bu, n: 1 }); }
    // Giải trình theo đơn vị KH × ngành × nhóm giải trình (area manager / sale tự giải trình)
    const khList = D.buildKhach(data, f);
    const G = D.nhomGt(ky);
    const khMap = new Map(khList.map((k) => [k.key, k]));
    const byPair = new Map(); // "ma\u0001ngành" → [đơn vị]
    for (const k of khList) {
      const pk = k.ma_kh + SEP + k.nganh_hang;
      if (!byPair.has(pk)) byPair.set(pk, []);
      byPair.get(pk).push(k);
    }
    const hasGt = (k) => !!(k.gt && k.trang_thai !== "chua");
    // Phần giải trình của đơn vị cho nhóm nợ n (giải trình theo nhóm). Bản chung (lưu trước khi tách nhóm) áp cho A2–A4.
    const secFor = (k, n) => {
      if (!hasGt(k)) return null;
      if (D.isLegacyGt(k.gt)) return G.includes(n) ? { ke_hoach: k.gt.ke_hoach, thang_du_kien: k.gt.thang_du_kien, so_tien: k.gt.so_tien_du_kien } : null;
      const sec = D.secView(D.secOf(k.gt, n));
      return sec && sec.ke_hoach ? sec : null;
    };
    // Trạng thái / nội dung của dòng KH × người giải trình trong nhóm nợ n: chỉ xét phần giải trình của đúng nhóm đó.
    const status = (ma, nganhSet, nhomGt, n) => {
      const units = [...nganhSet].flatMap((ng) => byPair.get(ma + SEP + ng) || []).filter((k) => k.nhom_gt === nhomGt)
        .sort((a, b) => String(a.nganh_hang).localeCompare(String(b.nganh_hang), "vi") || String(a.nhom_label).localeCompare(String(b.nhom_label), "vi"));
      const bat = G.includes(n);
      const need = bat ? units : [];
      const doneFor = (k) => !!secFor(k, n);
      // Mỗi đơn vị (KH × ngành) = 1 dòng trong ô Chi tiết / Tháng
      const items = units;
      const nganhCount = new Set(items.map((k) => k.nganh_hang)).size;
      // Nhãn đầu dòng: tên ngành nếu nhiều ngành; thêm người giải trình nếu 1 ngành có nhiều nhóm
      const label = (k) => {
        const sameNganh = items.filter((u) => u.nganh_hang === k.nganh_hang).length > 1;
        const parts = [];
        if (nganhCount > 1) parts.push(UI.buName(k.nganh_hang));
        if (sameNganh) parts.push(k.nhom_label || "—");
        return parts.join(" · ");
      };
      const withGt = items.filter(doneFor);
      const pre = (k) => (label(k) ? label(k) + ": " : "");
      return {
        items: items.map((k) => ({ k, label: label(k), sec: secFor(k, n) })),
        need: need.length,
        done: need.filter(doneFor).length,
        total: need.length,
        list: need.map((k) => ({ nganh: [UI.buName(k.nganh_hang), k.nhom_label].filter(Boolean).join(" · "), st: doneFor(k) ? D.DONE : "chua", cap_nhat: !!k.can_cap_nhat })),
        chi_tiet: withGt.map((k) => pre(k) + (secFor(k, n).ke_hoach || "")).join("\n"),
        thang: withGt.map((k) => { const x = secFor(k, n); return pre(k) + (x.thang_du_kien || "") + (x.so_tien != null ? " (" + fmtTr(x.so_tien, 1) + " tr)" : ""); }).join("\n"),
        opt: !bat && items.some(doneFor),
      };
    };
    const groupsOut = PIVOT_NHOM.filter((n) => groups.has(n)).map((n) => {
      // Kỳ A1 không bắt buộc: dòng A1 không đếm vào tiến độ; có nút "+ Giải trình" để giải trình tự nguyện phần A1.
      const ref = !G.includes(n);
      const list = [...groups.get(n).values()];
      const perKh = new Map(); // ma_kh → tổng KH trong nhóm (để các dòng cùng KH đứng liền nhau)
      for (const x of list) perKh.set(x.ma_kh, (perKh.get(x.ma_kh) || 0) + x.tong);
      const items = list.map((x) => {
        const gt = status(x.ma_kh, x.nganh, x.nhom_gt, n);
        const split = list.filter((y) => y.ma_kh === x.ma_kh).length > 1;
        return { ...x, split, gt: !ref ? gt : { ...gt, ref: true } };
      }).sort((a, b) => perKh.get(b.ma_kh) - perKh.get(a.ma_kh) || String(a.ma_kh).localeCompare(String(b.ma_kh)) || b.tong - a.tong);
      return summarize(n, items);
    });
    return { cols: colList, bus, groups: groupsOut, ...grandOf(groupsOut), khMap };
  }

  // Lọc trạng thái trên màn hình (không đổi số liệu gốc / Excel). Dòng A1 chỉ hiện ở "Tất cả".
  const ST_FILTER = [
    { key: "all", label: "Tất cả" },
    { key: "chua", label: "Chưa giải trình" },
    { key: "cap_nhat", label: "Cần cập nhật" },
    { key: "done", label: "Đã giải trình" },
  ];
  const matchSt = (x, st) => st === "all" ? true : (!x.gt.need ? false
    : st === "chua" ? x.gt.done < x.gt.total
    : st === "cap_nhat" ? x.gt.list.some((y) => y.cap_nhat)
    : x.gt.done === x.gt.total);
  function viewOf(pv, q, st) {
    const qq = q.trim() ? UI.deaccent(q.trim()) : "";
    const hitQ = (x) => !qq || [x.ten_kh, x.ma_kh, x.nhom_label].some((t) => UI.deaccent(t || "").includes(qq));
    const counts = {};
    for (const o of ST_FILTER) counts[o.key] = new Set(pv.groups.flatMap((g) => g.items.filter((x) => hitQ(x) && matchSt(x, o.key)).map((x) => x.ma_kh))).size;
    const groups = pv.groups.map((g) => summarize(g.nhom, g.items.filter((x) => hitQ(x) && matchSt(x, st)))).filter((g) => g.items.length);
    return { groups, ...grandOf(groups), counts, active: !!qq || st !== "all" };
  }

  // Ô "Giải trình": theo phần giải trình của đúng nhóm nợ của dòng. Nhóm A1 không bắt buộc.
  const gtText = (gt) => (gt.ref ? (gt.opt ? "Đã giải trình (không bắt buộc)" : "Không bắt buộc") : !gt.need ? "Không bắt buộc"
    : (gt.done === gt.total ? "Đã giải trình" : gt.done ? gt.done + "/" + gt.total + " phần" : "Chưa giải trình")
      + (gt.list.some((x) => x.cap_nhat) ? " · cần cập nhật" : ""));
  const groupText = (g) => (g.need ? g.done + "/" + g.need + " KH đã GT" : "Không bắt buộc");

  // Excel luôn xuất đủ dữ liệu theo team (không theo ô tìm / lọc trạng thái / chế độ BU trên màn hình).
  function exportPivot(pv, ky) {
    const aoa = [["Nhóm nợ / Khách hàng", ...pv.cols.map((c) => c.bu + " · " + c.team), "Tổng", "Giải trình", "Chi tiết giải trình", "Tháng dự kiến thu"]];
    for (const g of pv.groups) {
      aoa.push([g.nhom, ...pv.cols.map((c) => g.sub[c.key] || null), g.tong, groupText(g), "", ""]);
      for (const x of g.items) aoa.push(["   " + x.ten_kh + (x.split ? " — người giải trình: " + x.nhom_label : ""), ...pv.cols.map((c) => x.cells[c.key] || null), x.tong, gtText(x.gt), x.gt.chi_tiet, x.gt.thang]);
    }
    aoa.push(["Tổng cộng", ...pv.cols.map((c) => pv.grand[c.key] || null), pv.grandTong, "", "Đã có dự kiến thu", duKienText(pv)]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 55 }, ...pv.cols.map(() => ({ wch: 16 })), { wch: 16 }, { wch: 18 }, { wch: 70 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "A1-A4 " + ky);
    XLSX.writeFile(wb, "Tong_hop_no_A1-A4_" + ky + ".xlsx");
  }

  const MODE_KEY = "debt.tonghop.mode";

  function Pivot({ data, f, patchGt, refetch, kyMeta }) {
    // Kỳ A1 không bắt buộc giải trình → nhóm A1 mặc định thu gọn.
    const [closed, setClosed] = useState(() => (D.a1BatBuoc(data.meta.ky) ? {} : { A1: true }));
    const [openKey, setOpenKey] = useState(null);
    const [q, setQ] = useState("");
    const [st, setSt] = useState("all");
    const [mode, setModeState] = useState(() => (store.get(MODE_KEY, "team") === "bu" ? "bu" : "team"));
    const setMode = (m) => { setModeState(m); store.set(MODE_KEY, m); };
    const pv = buildPivot(data, f, mode);
    const vw = viewOf(pv, q, st);
    const canEditKey = (key) => data.can_edit_keys == null || (data.can_edit_keys || []).includes(key);
    const locked = !!(kyMeta && kyMeta.khoa);
    const sel = openKey && pv.khMap.get(openKey);
    const Modal = window.DEBT_GT && window.DEBT_GT.KhachModal;
    // Ô Chi tiết giải trình: mỗi ngành 1 dòng; chưa có → nút "Giải trình"
    const DetailCell = ({ x }) => {
      if (!x.gt.items.length) return h("span", { className: "text-slate-300" }, "—");
      return h("div", { className: "flex flex-col gap-1.5" }, x.gt.items.map(({ k, label: lb, sec }) => {
        const label = lb && h("span", { className: "mr-1 font-semibold text-slate-500" }, lb + ":");
        if (sec) {
          return h("button", { key: k.key, type: "button", onClick: () => setOpenKey(k.key), title: sec.ke_hoach,
            className: "max-w-[420px] text-left hover:text-blue-700" },
            h("span", { className: "line-clamp-3 whitespace-pre-wrap" }, label, sec.ke_hoach),
            k.can_cap_nhat && h(UI.Badge, { tone: "amber" }, "Cần cập nhật"));
        }
        return h("div", { key: k.key, className: "flex flex-wrap items-center gap-1" }, label,
          canEditKey(k.key) && !locked
            ? h("button", { type: "button", onClick: () => setOpenKey(k.key),
                className: "inline-flex items-center gap-1 rounded border border-blue-300 bg-white px-2 py-0.5 text-[12px] font-semibold text-blue-700 hover:bg-blue-50" },
                "+ Giải trình")
            : k.can_gt ? h("span", { className: "italic text-slate-400" }, "chưa có") : h("span", { className: "text-slate-300", title: "Không bắt buộc" }, "—"));
      }));
    };
    const ThangCell = ({ x }) => !x.gt.items.length ? h("span", { className: "text-slate-300" }, "—")
      : h("div", { className: "flex flex-col gap-1.5" }, x.gt.items.map(({ k, label: lb, sec }) => h("div", { key: k.key, className: "whitespace-nowrap" },
          lb && h("span", { className: "mr-1 text-slate-400" }, lb + ":"),
          sec && sec.thang_du_kien ? sec.thang_du_kien : h("span", { className: "text-slate-300" }, "—"),
          sec && sec.so_tien != null && h("span", { className: "ml-1.5 text-slate-500" }, "· " + fmtTr(sec.so_tien, 1) + " tr"))));
    if (!pv.groups.length) return null;
    const v = (n) => (n ? fmtTr(n, 1) : "");
    const GtCell = ({ gt }) => {
      if (gt.ref) return gt.opt ? h(UI.Badge, { tone: "green", title: "Giải trình tự nguyện cho nợ A1" }, "Đã giải trình")
        : h("span", { className: "text-slate-300", title: "Không bắt buộc" }, "—");
      if (!gt.need) return h("span", { className: "text-slate-300" }, "—");
      const title = gt.list.map((x) => x.nganh + ": " + D.TRANG_THAI[x.st].label + (x.cap_nhat ? " (cần cập nhật)" : "")).join("\n");
      const ok = gt.done === gt.total;
      const warn = gt.list.some((x) => x.cap_nhat);
      return h("div", { title, className: "flex flex-col items-start gap-1" },
        h(UI.Badge, { tone: ok ? "green" : gt.done ? "amber" : "red" }, ok ? "Đã giải trình" : gt.done ? gt.done + "/" + gt.total + " phần" : "Chưa giải trình"),
        warn && h(UI.Badge, { tone: "amber" }, "Cần cập nhật"));
    };
    const twoRow = mode === "team";
    const border = (i) => (i === 0 || pv.cols[i - 1].bu !== pv.cols[i].bu ? BL : "");
    const openKh = (x) => R.navigate("/giai-trinh", { ky: data.meta.ky, q: x.ten_kh });
    // Bấm tên KH: 1 đơn vị giải trình → mở popup ngay; nhiều BU / người giải trình → sang tab Giải trình.
    const openName = (x) => (x.gt.items.length === 1 ? setOpenKey(x.gt.items[0].k.key) : openKh(x));
    const extraHead = (label, cls) => h("th", { className: T.th() + BL + " bg-slate-50 " + (cls || ""), rowSpan: twoRow ? 2 : 1 }, label);
    const isClosed = (n) => !vw.active && !!closed[n];
    const allOpen = pv.groups.every((g) => !closed[g.nhom]);
    const toggleAll = () => setClosed(allOpen ? Object.fromEntries(pv.groups.map((g) => [g.nhom, true])) : {});
    const nCols = pv.cols.length + 5;
    return h(UI.Panel, {
      title: "Tổng hợp nợ quá hạn (A1–A4) theo " + (twoRow ? "team" : "BU") + " · " + fmtKyLabel(data.meta.ky),
      subtitle: h(React.Fragment, null, "Triệu đồng · " + (D.a1BatBuoc(data.meta.ky) ? "bắt buộc giải trình cả 4 nhóm A1–A4" : "chỉ A2–A4 bắt buộc giải trình") + " (theo KH × BU)",
        h(UI.Hint, { size: 12, text: "Cột theo BU → team của sale trong dm_ps.\nBấm tên KH để mở giải trình (KH nhiều BU / nhiều người giải trình: mở tab Giải trình).\nBấm dòng nhóm nợ để mở / thu gọn.\nMỗi nhóm nợ có phần giải trình, tháng và tiền thu riêng" + (D.a1BatBuoc(data.meta.ky) ? "." : "; nhóm A1 không bắt buộc.") + "\nXuất Excel luôn đủ dữ liệu theo team, không theo ô tìm / lọc trên màn hình." })),
      right: h("button", { type: "button", onClick: () => exportPivot(mode === "team" ? pv : buildPivot(data, f, "team"), data.meta.ky), className: UI.btn.secondary }, h(UI.I.Download, { size: 14 }), "Xuất Excel"),
    },
      h("div", { className: "flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2" },
        h(UI.SearchInput, { value: q, onChange: setQ, placeholder: "Tìm khách hàng…", className: "w-56" }),
        h(UI.Segmented, { value: st, onChange: setSt,
          options: ST_FILTER.filter((o) => o.key !== "cap_nhat" || vw.counts.cap_nhat || st === "cap_nhat").map((o) => ({ ...o, count: vw.counts[o.key] })) }),
        h("div", { className: "flex-1" }),
        h(UI.Segmented, { value: mode, onChange: setMode, options: [{ key: "team", label: "Theo team" }, { key: "bu", label: "Theo BU" }] }),
        h("button", { type: "button", onClick: toggleAll, disabled: vw.active, className: UI.btn.secondary,
          title: vw.active ? "Đang tìm / lọc: mọi nhóm đều mở" : undefined }, allOpen ? "Thu gọn tất cả" : "Mở tất cả")),
      h("div", { className: "scroll-shadow overflow-auto", style: SCROLL_STYLE }, h("table", { className: T.table },
        h("thead", { className: "sticky top-0 z-10" },
          h("tr", { className: T.headRow },
            h("th", { className: T.th() + " bg-slate-50 " + STICKY_L, rowSpan: twoRow ? 2 : 1 }, "Nhóm nợ / Khách hàng"),
            twoRow
              ? pv.bus.map((b) => h("th", { key: b.bu, colSpan: b.n, className: BL + " bg-slate-50 px-3 py-1 text-center font-semibold" }, b.bu))
              : pv.cols.map((c, i) => h("th", { key: c.key, className: T.th(true) + " bg-slate-50" + border(i) }, c.bu)),
            h("th", { className: T.th(true) + BL + " bg-slate-50", rowSpan: twoRow ? 2 : 1 }, "Tổng"),
            extraHead("Giải trình"), extraHead("Chi tiết giải trình", "min-w-[280px]"), extraHead("Tháng dự kiến thu")),
          twoRow && h("tr", { className: T.headRow },
            pv.cols.map((c, i) => h("th", { key: c.key, className: T.th(true) + " bg-slate-50" + border(i) + (c.team === NO_TEAM ? " italic text-slate-400" : "") }, c.team)))),
        h("tbody", null,
          !vw.groups.length && h("tr", null, h("td", { colSpan: nCols, className: "px-4 py-10 text-center text-slate-400" }, "Không có khách hàng phù hợp")),
          vw.groups.flatMap((g) => {
            const cl = isClosed(g.nhom);
            const head = h("tr", { key: g.nhom, className: "cursor-pointer border-t border-slate-200 bg-blue-50 font-semibold",
              onClick: () => setClosed((c) => ({ ...c, [g.nhom]: !c[g.nhom] })), title: cl ? "Bấm để mở nhóm" : "Bấm để thu gọn nhóm" },
              h("td", { className: T.td + " whitespace-nowrap bg-blue-50 " + STICKY_L },
                h("span", { className: "inline-flex items-center gap-1.5" },
                  h(cl ? UI.I.ChevronRight : UI.I.ChevronDown, { size: 14, className: "text-blue-600" }),
                  D.NHOM_LABEL[g.nhom],
                  h("span", { className: "font-normal text-slate-500" }, "· " + g.nKh + " KH"))),
              pv.cols.map((c, i) => h("td", { key: c.key, className: T.num + border(i) }, v(g.sub[c.key]))),
              h("td", { className: T.num + BL }, v(g.tong)),
              h("td", { className: T.td + " whitespace-nowrap text-[12px] text-slate-600" + BL },
                g.need ? h(Progress, { done: g.done, total: g.need, text: g.done + "/" + g.need + " KH" }) : "Không bắt buộc"),
              h("td", { className: T.td + BL }), h("td", { className: T.td + BL }));
            if (cl) return [head];
            // Sọc nền theo KH: các dòng cùng KH (nhiều người giải trình) cùng màu nền.
            const khIdx = new Map();
            for (const x of g.items) if (!khIdx.has(x.ma_kh)) khIdx.set(x.ma_kh, khIdx.size);
            return [head, ...g.items.map((x) => { const i = khIdx.get(x.ma_kh); return h("tr", { key: g.nhom + x.key, className: "group align-top " + ROW_BG(i) + " " + ROW_HOVER.replace("group-hover:", "hover:") },
              h("td", { className: T.td + " min-w-[220px] max-w-[340px] pl-7 " + STICKY_L + " " + ROW_BG(i) + " " + ROW_HOVER },
                h("div", { className: "flex items-start gap-1.5" },
                  h("button", { type: "button", onClick: () => openName(x), className: "text-left hover:text-blue-700 hover:underline",
                    title: x.gt.items.length === 1 ? "Mở giải trình" : "Mở trong tab Giải trình" }, x.ten_kh,
                    x.split && h("span", { className: "mt-0.5 block text-[11px] text-slate-500" }, "Người giải trình: " + x.nhom_label)),
                  h("a", { href: R.href("/giai-trinh", { ky: data.meta.ky, q: x.ten_kh }), title: "Mở trong tab Giải trình",
                    className: "mt-0.5 shrink-0 text-slate-400 opacity-0 hover:text-blue-600 group-hover:opacity-100" }, h(UI.I.ExternalLink, { size: 12 })))),
              pv.cols.map((c, j) => h("td", { key: c.key, className: T.num + border(j) }, v(x.cells[c.key]))),
              h("td", { className: T.num + BL + " font-medium" }, v(x.tong)),
              h("td", { className: T.td + " whitespace-nowrap text-[12px]" + BL }, h(GtCell, { gt: x.gt })),
              h("td", { className: T.td + " text-[12px] text-slate-700" + BL }, h(DetailCell, { x })),
              h("td", { className: T.td + " text-[12px]" + BL }, h(ThangCell, { x }))); })];
          })),
        h("tfoot", { className: "sticky bottom-0 z-10" },
          h("tr", { className: "border-t-2 border-slate-300 bg-slate-100 font-bold shadow-[0_-1px_0_#ccd0d5]" },
            h("td", { className: T.td + " bg-slate-100 " + STICKY_L }, vw.active ? "Tổng (đang lọc)" : "Tổng cộng"),
            pv.cols.map((c, i) => h("td", { key: c.key, className: T.num + border(i) }, v(vw.grand[c.key]))),
            h("td", { className: T.num + BL }, v(vw.grandTong)),
            h("td", { className: T.td + BL + " text-right text-[12px] font-semibold text-slate-600", colSpan: 2 }, "Đã có dự kiến thu",
              h(UI.Hint, { size: 12, text: "Tổng số tiền dự kiến thu trong giải trình của các dòng đang hiện.\n% = trên tổng công nợ quá hạn A1–A4 ở cột Tổng." })),
            h("td", { className: T.td + BL + " whitespace-nowrap tabular-nums" }, duKienText(vw)))))),
      sel && Modal && h(Modal, { k: sel, data, kyMeta, onClose: () => setOpenKey(null), onSaved: patchGt, onReload: refetch,
        canEdit: canEditKey(sel.key), canApprove: false }));
  }

  // ── Bảng theo sale ──
  const ST_CLS = { chua: "text-red-600", nhap: "text-amber-700", tra_lai: "text-red-600", cho_duyet: "text-blue-700", da_duyet: "text-slate-800", da_gt: "text-slate-800" };
  const pctDone = (s) => (s.need ? (s.st[D.DONE] || 0) / s.need : null);
  // Cột sắp xếp được; sep = kẻ dọc trước cột (đầu nhóm cột).
  const SALE_COLS = [
    { key: "tong", label: "Tổng dư nợ", val: (s) => s.tong, sep: true },
    { key: "A1", label: "A1", val: (s) => s.A1 },
    { key: "qh", label: "A2–A4", val: (s) => s.qh },
    { key: "delta", label: "+/- kỳ trước", val: (s) => s.qh - s.qhP },
    { key: "thu", label: "Thu trong tháng", val: (s) => s.thu },
    { key: "need", label: "Phải GT", val: (s) => s.need, sep: true },
    ...D.STATUS_LIST.map((st) => ({ key: "st_" + st, label: D.TRANG_THAI[st].label, val: (s) => s.st[st] || 0 })),
    { key: "pct", label: "% xong", val: (s) => (pctDone(s) == null ? -1 : pctDone(s)) },
    { key: "camKet", label: "Hẹn thu", val: (s) => s.camKet, sep: true },
    { key: "camKetThu", label: "Đã có thu", val: (s) => s.camKetThu },
  ];

  // Nhóm sale theo team (dm_ps): BU → miền → team, như màn Quản trị. Sale không có trong dm_ps xếp cuối.
  const BU_ORDER = { chcs: 1, cttm: 2, thnk: 3 };
  const MIEN_ORDER = { "Miền Bắc": 1, "Miền Trung": 2, "Miền Nam": 3 };
  const GROUP_KEY = "debt.theosale.group";
  function teamOf(dir, nv) {
    const d = dir.get(nv);
    if (!d || (!d.team && !d.bu)) return { key: "~", label: "Chưa có trong dm_ps", rank: [9, 9, ""] };
    const bu = d.bu || d.bu_code || "";
    // Team trùng tên BU (THNS & CSVT có ở nhiều miền) → ghi thêm miền để phân biệt.
    const label = [bu, d.team && d.team !== bu ? d.team : d.area].filter(Boolean).join(" · ");
    return { key: [bu, d.area, d.team].join("|"), label, rank: [BU_ORDER[d.bu_code] || 8, MIEN_ORDER[d.area] || 8, d.team || ""] };
  }
  const cmpRank = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };
  const sumRows = (rows) => rows.reduce((t, s) => {
    for (const k of ["tong", "A1", "qh", "qhP", "thu", "need", "camKet", "camKetThu"]) t[k] = (t[k] || 0) + s[k];
    for (const [st, n] of Object.entries(s.st)) t.st[st] = (t.st[st] || 0) + n;
    return t;
  }, { st: {} });

  function SaleTable({ data, f }) {
    const [sort, setSort] = useState({ key: "qh", dir: -1 });
    const [q, setQ] = useState("");
    const [only, setOnly] = useState("all");
    const [grp, setGrpState] = useState(() => (store.get(GROUP_KEY, "team") === "flat" ? "flat" : "team"));
    const setGrp = (v) => { setGrpState(v); store.set(GROUP_KEY, v); };
    const [closed, setClosed] = useState({});
    const all = build(data, f);
    const qq = q.trim() ? UI.deaccent(q.trim()) : "";
    const hitQ = (s) => !qq || UI.deaccent(s.nv || "").includes(qq);
    const chua = (s) => (s.st.chua || 0) > 0;
    const rows = all.filter((s) => hitQ(s) && (only === "all" || chua(s)));
    const col = SALE_COLS.find((c) => c.key === sort.key);
    rows.sort(sort.key === "nv"
      ? (a, b) => sort.dir * String(a.nv).localeCompare(String(b.nv), "vi")
      : (a, b) => sort.dir * (col.val(a) - col.val(b)) || b.qh - a.qh || b.tong - a.tong);
    const tot = sumRows(rows);
    // Nhóm theo team: thứ tự nhóm cố định (BU → miền → team), trong nhóm giữ cách sắp xếp đang chọn.
    const dir = new Map((data.ps_dir || []).map((d) => [d.ten_nv, d]));
    const teams = [];
    if (grp === "team") {
      const by = new Map();
      for (const s of rows) {
        const t = teamOf(dir, s.nv);
        if (!by.has(t.key)) { by.set(t.key, { ...t, rows: [] }); teams.push(by.get(t.key)); }
        by.get(t.key).rows.push(s);
      }
      teams.sort((a, b) => cmpRank(a.rank, b.rank) || a.label.localeCompare(b.label, "vi"));
    }
    const maxQh = Math.max(1, ...rows.map((s) => s.qh));
    const ky = data.meta.ky, kt = data.meta.ky_truoc;
    const onSort = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: key === "nv" ? 1 : -1 }));
    const sortTh = ({ c, sticky, rowSpan, className = "" }) => {
      const on = sort.key === c.key;
      const Ico = !on ? UI.I.ArrowUpDown : sort.dir > 0 ? UI.I.ChevronUp : UI.I.ChevronDown;
      return h("th", { key: c.key, rowSpan, className: T.th(true) + " bg-slate-50 " + className + (c.sep ? BL : "") + (sticky ? " " + STICKY_L : ""), "aria-sort": on ? (sort.dir > 0 ? "ascending" : "descending") : "none" },
        h("button", { type: "button", onClick: () => onSort(c.key), title: "Sắp xếp theo " + c.label,
          className: "inline-flex items-center gap-1 uppercase tracking-wide hover:text-blue-700 " + (on ? "text-blue-700" : "") },
          c.label, h(Ico, { size: 12, className: on ? "" : "text-slate-300" })));
    };
    const deltaCell = (s) => {
      const d = s.qh - s.qhP;
      if (Math.abs(d) < 0.5e6) return h("span", { className: "text-slate-400" }, "0");
      return h("span", { className: UI.deltaCls(d) }, (d > 0 ? "+" : "") + fmtTr(d),
        s.qhP ? h("span", { className: "ml-1 text-[11px] opacity-80" }, "(" + (d > 0 ? "+" : "") + fmtPct(d / s.qhP, 0) + ")") : null);
    };
    const stCell = (s, st) => h("td", { key: st, className: T.num + " " + (s.st[st] ? ST_CLS[st] : "text-slate-300") }, s.st[st] || 0);
    const cells = (s, total) => [
      h("td", { key: "tong", className: T.num + BL }, fmtTr(s.tong)),
      h("td", { key: "A1", className: T.num }, fmtTr(s.A1)),
      h("td", { key: "qh", className: T.num },
        h("span", { className: "inline-flex items-center justify-end gap-2" },
          !total && h("span", { className: "h-1.5 w-12 overflow-hidden rounded-full bg-slate-200", "aria-hidden": true },
            h("span", { className: "block h-full rounded-full bg-red-400", style: { width: (s.qh / maxQh) * 100 + "%" } })),
          h("span", { className: s.qh > 0.5e6 ? "font-semibold text-red-700" : "text-slate-400" }, fmtTr(s.qh)))),
      h("td", { key: "delta", className: T.num + " whitespace-nowrap" }, deltaCell(s)),
      h("td", { key: "thu", className: T.num }, fmtTr(s.thu)),
      h("td", { key: "need", className: T.num + BL }, s.need),
      ...D.STATUS_LIST.map((st) => stCell(s, st)),
      h("td", { key: "pct", className: T.num }, s.need ? h(Progress, { done: s.st[D.DONE] || 0, total: s.need }) : h("span", { className: "text-slate-300" }, "—")),
      h("td", { key: "camKet", className: T.num + BL }, s.camKet || "—"),
      h("td", { key: "camKetThu", className: T.num }, s.camKet ? s.camKetThu + " (" + fmtPct(s.camKetThu / s.camKet, 0) + ")" : "—"),
    ];
    const nCols = SALE_COLS.length + 1;
    const saleRow = (s, i, indent) => h("tr", {
      key: s.nv, className: "group cursor-pointer " + ROW_BG(i) + " hover:bg-[#eef5ff]",
      onClick: () => R.navigate("/giai-trinh", { ky, nv: s.nv }), title: "Mở danh sách giải trình của " + s.nv,
    },
      h("td", { className: T.td + " whitespace-nowrap " + (indent ? "pl-7 " : "") + STICKY_L + " " + ROW_BG(i) + " " + ROW_HOVER },
        h("span", { className: "inline-flex items-center gap-1 font-medium text-blue-700 group-hover:underline" }, s.nv,
          h(UI.I.ChevronRight, { size: 13, className: "opacity-0 group-hover:opacity-100" }))),
      ...cells(s));
    const allOpen = teams.every((t) => !closed[t.key]);
    return h(UI.Panel, {
      title: "Công nợ & giải trình theo sale · " + fmtKyLabel(ky),
      subtitle: "Triệu đồng · bấm tiêu đề cột để sắp xếp" + (grp === "team" ? " (trong từng team)" : "") + " · bấm vào sale để mở danh sách giải trình",
    },
      h("div", { className: "flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2" },
        h(UI.SearchInput, { value: q, onChange: setQ, placeholder: "Tìm sale…", className: "w-56" }),
        h(UI.Segmented, { value: only, onChange: setOnly, options: [
          { key: "all", label: "Tất cả sale", count: all.filter(hitQ).length },
          { key: "chua", label: "Còn KH chưa giải trình", count: all.filter((s) => hitQ(s) && chua(s)).length },
        ] }),
        h("div", { className: "flex-1" }),
        h(UI.Segmented, { value: grp, onChange: setGrp, options: [{ key: "team", label: "Theo team" }, { key: "flat", label: "Danh sách sale" }] }),
        grp === "team" && teams.length > 1 && h("button", { type: "button", className: UI.btn.secondary,
          onClick: () => setClosed(allOpen ? Object.fromEntries(teams.map((t) => [t.key, true])) : {}) }, allOpen ? "Thu gọn tất cả" : "Mở tất cả")),
      h("div", { className: "scroll-shadow overflow-auto", style: SCROLL_STYLE }, h("table", { className: T.table },
        h("thead", { className: "sticky top-0 z-10" },
          h("tr", { className: T.headRow },
            sortTh({ c: { key: "nv", label: "Sale" }, sticky: true, rowSpan: 2, className: "text-left" }),
            h("th", { className: "bg-slate-50 px-3 py-1 text-center font-semibold" + BL, colSpan: 5 }, "Công nợ"),
            h("th", { className: "bg-slate-50 px-3 py-1 text-center font-semibold" + BL, colSpan: D.STATUS_LIST.length + 2 }, "Giải trình " + D.gtLabel(ky) + " (số KH × BU)"),
            h("th", { className: "bg-slate-50 px-3 py-1 text-center font-semibold" + BL, colSpan: 2 }, "Hẹn thu kỳ trước (số KH × BU)",
              h(UI.Hint, { size: 12, text: "Hẹn thu = số KH × BU mà giải trình " + fmtKyLabel(kt) + " dự kiến thu trong hoặc trước " + fmtKyLabel(ky) + ".\nĐã có thu = số KH đó có tiền về trong tháng." }))),
          h("tr", { className: T.headRow },
            SALE_COLS.map((c) => sortTh({ c })))),
        h("tbody", null,
          !rows.length && h("tr", null, h("td", { colSpan: nCols, className: "px-4 py-10 text-center text-slate-400" }, "Không có sale phù hợp")),
          grp === "team"
            ? teams.flatMap((t) => {
              const cl = !!closed[t.key];
              const head = h("tr", { key: "g:" + t.key, className: "cursor-pointer border-t border-slate-200 bg-blue-50 font-semibold",
                onClick: () => setClosed((c) => ({ ...c, [t.key]: !c[t.key] })), title: cl ? "Bấm để mở nhóm" : "Bấm để thu gọn nhóm" },
                h("td", { className: T.td + " whitespace-nowrap bg-blue-50 " + STICKY_L },
                  h("span", { className: "inline-flex items-center gap-1.5" },
                    h(cl ? UI.I.ChevronRight : UI.I.ChevronDown, { size: 14, className: "text-blue-600" }),
                    t.label,
                    h("span", { className: "font-normal text-slate-500" }, "· " + t.rows.length + " sale"))),
                ...cells(sumRows(t.rows), true));
              return cl ? [head] : [head, ...t.rows.map((s, i) => saleRow(s, i, true))];
            })
            : rows.map((s, i) => saleRow(s, i, false))),
        rows.length > 1 && h("tfoot", { className: "sticky bottom-0 z-10" },
          h("tr", { className: "border-t-2 border-slate-300 bg-slate-100 font-semibold shadow-[0_-1px_0_#ccd0d5]" },
            h("td", { className: T.td + " whitespace-nowrap bg-slate-100 " + STICKY_L }, "Tổng (" + rows.length + " sale)"),
            ...cells(tot, true))))));
  }

  function TheoSale() {
    return h(D.KyScreen, null, ({ data, f }) => h(SaleTable, { data, f }));
  }

  R.register("/theo-sale", TheoSale);

  // Mọi role đều vào được; debt-api đã lọc số liệu theo quyền (admin/manager: tất cả; area manager: các cặp KH × ngành
  // có sale mình phụ trách; product_manager: theo ngành; sale: KH của mình). Nút "+ Giải trình" chỉ hiện khi được sửa.
  function TongHop() {
    return h(D.KyScreen, null, ({ data, f, patchGt, refetch, kyMeta }) => h(Pivot, { data, f, patchGt, refetch, kyMeta }));
  }
  R.register("/tong-hop", TongHop);
})();
