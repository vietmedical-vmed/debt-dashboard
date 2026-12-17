// Dự kiến thu: timeline số tiền sale cam kết thu theo tháng (từ giải trình theo nhóm nợ),
// đối chiếu cam kết kỳ trước với thực thu, và thời điểm thu theo BU. Ưu tiên biểu đồ (Chart.js), hạn chế bảng số.
//
// Nguồn số liệu (đã lọc theo quyền ở debt-api get_ky):
//   - Dự kiến thu: giai_trinh.theo_nhom[A1..A4].so_tien xếp vào tháng thang_du_kien (bản chung cũ: so_tien_du_kien).
//   - Thực thu: thu_tien của kỳ (tổng thu trong tháng báo cáo theo KH × sale × ngành).
//   - Cam kết của kỳ K = giải trình kỳ K-1 có tháng dự kiến ≤ K. Đối chiếu theo KH × ngành hàng
//     (thu_tien không chia nhóm nợ); thực thu tính tối đa bằng cam kết của từng KH để thu dư KH này không bù KH khác.
(function () {
  const { useState, useEffect, useRef, useMemo } = React;
  const h = React.createElement;
  const UI = window.DEBT_UI;
  const D = window.DEBT_DATA;
  const R = window.DEBT_ROUTER;
  const { fmtTr, fmtPct, fmtKyLabel } = UI;

  const SO_THANG_MIN = 3;   // timeline hiện tối thiểu 3 tháng sau kỳ báo cáo
  const SO_COT_MAX = 12;    // timeline tối đa 12 cột tính từ cột "Đã qua"; phần sau gộp vào cột cuối
  const SO_KY_LICH_SU = 6;  // số kỳ đối chiếu cam kết với thực thu
  const NHOM_NO = ["A1", "A2", "A3", "A4"];
  // Màu nhóm nợ: A4 (xấu nhất) đỏ, nằm dưới cùng cột chồng.
  const NHOM_COLOR = { A4: "#e41e3f", A3: "#f47230", A2: "#f2a600", A1: "#1877f2", chung: "#8a8d91" };
  const NHOM_STACK = ["A4", "A3", "A2", "A1", "chung"];
  const NHOM_TEN = { A4: "A4", A3: "A3", A2: "A2", A1: "A1", chung: "Chưa tách nhóm" };
  const KHOANG = [
    { k: "k1", label: "≤ 1 tháng", color: "#0a4fa8" },
    { k: "k3", label: "2–3 tháng", color: "#4a90f2" },
    { k: "kx", label: "> 3 tháng", color: "#a8c8ff" },
    { k: "chua", label: "Chưa có kế hoạch", color: "#dadde1" },
  ];
  const INK = "#65676b", GRID = "#e4e6eb";

  // yyyy-mm ± n tháng; số tháng từ a tới b.
  const addMonth = (ym, n) => { const [y, m] = ym.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
  const diffMonth = (a, b) => { const [y1, m1] = a.split("-").map(Number); const [y2, m2] = b.split("-").map(Number); return (y2 - y1) * 12 + (m2 - m1); };
  const thangLabel = (ym) => "T" + ym.slice(5) + "/" + ym.slice(2, 4);
  const trTick = (v) => (v / 1e6).toLocaleString("vi-VN", { maximumFractionDigits: 0 });
  const THANG_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

  // Các dòng dự kiến thu của 1 đơn vị giải trình: [{ n, thang, tien, ke_hoach }]. Bản chung cũ: n = "chung".
  function planLines(gt) {
    return D.gtLines(gt).map((l) => ({ n: l.n || "chung", thang: THANG_RE.test(l.thang_du_kien || "") ? l.thang_du_kien : null, tien: Number(l.so_tien) || 0, ke_hoach: l.ke_hoach || "" }));
  }

  // Team của đơn vị giải trình = team (dm_ps qua get_ky ps_dir) của sale trong đơn vị; nhiều sale lấy sale đầu có team.
  const MIEN_ORDER = { "Miền Bắc": 1, "Miền Trung": 2, "Miền Nam": 3 };
  function teamOfUnit(dir, nvs) {
    const d = [...nvs].sort().map((nv) => dir.get(nv)).find((x) => x && (x.team || x.area));
    if (!d) return { key: "~", label: "Chưa có trong dm_ps", rank: [9, ""], team: null, bu: null };
    // Team trùng tên BU (THNS & CSVT ở nhiều miền) → ghi thêm miền.
    const label = d.team && d.team !== d.bu ? d.team : [d.team, d.area].filter(Boolean).join(" · ");
    return { key: [d.area, d.team].join("|"), label, rank: [MIEN_ORDER[d.area] || 8, d.team || ""], team: d.team || null, bu: d.bu || null };
  }

  // Dự kiến thu của kỳ đang xem.
  function buildPlan(data, f) {
    const ky = data.meta.ky;
    const khach = D.buildKhach(data, f);
    const lines = [];
    let duNo = 0, chuaKh = 0, nChua = 0, nThieuTien = 0;
    const buChua = new Map();
    // Theo người giải trình × BU: dư nợ A1–A4, phần chưa có kế hoạch, tiền dự kiến theo cột timeline.
    const nguoi = new Map();
    const dir = new Map((data.ps_dir || []).map((d) => [d.ten_nv, d]));
    for (const x of khach) {
      const no = NHOM_NO.reduce((t, n) => t + (x[n] || 0), 0);
      if (no <= 0.5 && !x.gt) continue;
      duNo += no;
      const ten = x.nhom_label || x.ten_nv || "—";
      const team = teamOfUnit(dir, x.nv);
      const pk = x.nganh_hang + "\u0001" + team.key + "\u0001" + ten;
      let ng = nguoi.get(pk);
      if (!ng) nguoi.set(pk, ng = { pk, nganh: x.nganh_hang, team, ten, duNo: 0, chua: 0, tong: 0, b: {}, kh: new Set() });
      ng.duNo += no;
      ng.kh.add(x.ma_kh);
      let planned = 0;
      for (const l of planLines(x.gt)) {
        if (!l.thang) continue;
        if (!l.tien) { nThieuTien++; continue; }
        planned += l.tien;
        lines.push({ ...l, key: x.key, pk, ma_kh: x.ma_kh, ten_kh: x.ten_kh, nganh: x.nganh_hang, sale: ten });
      }
      const thieu = Math.max(0, no - planned);
      if (thieu > 0.5) { chuaKh += thieu; ng.chua += thieu; buChua.set(x.nganh_hang, (buChua.get(x.nganh_hang) || 0) + thieu); }
      if (no > 0.5 && !x.gt) nChua++;
    }
    // Cột timeline: [đã qua] + tháng ky+1 … ; tối đa SO_COT_MAX cột kể cả "Đã qua".
    // Quá số cột: cột cuối gộp từ tháng đó trở đi ("Từ Tmm/yy").
    const coQua = lines.some((l) => l.thang <= ky);
    const soThang = SO_COT_MAX - (coQua ? 1 : 0);
    const maxThang = lines.reduce((m, l) => (l.thang > m ? l.thang : m), addMonth(ky, SO_THANG_MIN));
    const gop = diffMonth(ky, maxThang) > soThang;
    const cuoi = gop ? addMonth(ky, soThang) : maxThang;
    const buckets = [];
    if (coQua) buckets.push({ k: "qua", label: "Đã qua (≤ " + thangLabel(ky) + ")", short: "Đã qua" });
    for (let i = 1; i <= diffMonth(ky, cuoi) - (gop ? 1 : 0); i++) { const t = addMonth(ky, i); buckets.push({ k: t, label: "Tháng " + t.slice(5) + "/" + t.slice(0, 4), short: thangLabel(t) }); }
    if (gop) buckets.push({ k: "sau", label: "Từ tháng " + cuoi.slice(5) + "/" + cuoi.slice(0, 4) + " trở đi", short: "Từ " + thangLabel(cuoi) });
    const bucketOf = (t) => (t <= ky ? "qua" : gop && t >= cuoi ? "sau" : t);
    for (const l of lines) {
      l.b = bucketOf(l.thang); l.cach = diffMonth(ky, l.thang);
      const ng = nguoi.get(l.pk);
      ng.b[l.b] = (ng.b[l.b] || 0) + l.tien;
      ng.tong += l.tien;
    }
    const tong = lines.reduce((t, l) => t + l.tien, 0);
    const trong3 = lines.filter((l) => l.cach <= 3).reduce((t, l) => t + l.tien, 0);
    return { ky, lines, buckets, tong, trong3, duNo, chuaKh, nChua, nThieuTien, buChua, nguoi: [...nguoi.values()] };
  }

  // Cam kết (giải trình kỳ trước, tháng dự kiến ≤ kỳ) so với thực thu trong kỳ, gộp theo KH × ngành hàng.
  function buildDoiChieu(data, f) {
    const ky = data.meta.ky;
    if (!data.meta.ky_truoc) return null;
    const ff = { ...f, mienOf: D.mienMap(data) };
    const pk = (ma, nganh) => ma + "\u0001" + nganh;
    const camKet = new Map();
    for (const x of D.buildKhach(data, ff)) {
      for (const l of planLines(x.gt_prev)) {
        if (!l.thang || l.thang > ky || !l.tien) continue;
        const k = pk(x.ma_kh, x.nganh_hang);
        camKet.set(k, (camKet.get(k) || 0) + l.tien);
      }
    }
    if (!camKet.size) return null;
    const thu = new Map();
    for (const t of D.applyFilter(data.thu_tien, ff)) { const k = pk(t.ma_kh, t.nganh_hang); thu.set(k, (thu.get(k) || 0) + (Number(t.so_tien) || 0)); }
    let ck = 0, dat = 0, nDat = 0;
    for (const [k, v] of camKet) { const a = Math.min(v, thu.get(k) || 0); ck += v; dat += a; if (a >= v - 0.5) nDat++; }
    return { ky, camKet: ck, thucThu: dat, nKh: camKet.size, nDat };
  }

  // Khung Chart.js: tạo lại biểu đồ khi config đổi (config phải memo hoá).
  function ChartBox({ config, height, label }) {
    const ref = useRef(null);
    useEffect(() => {
      if (!window.Chart || !ref.current || !config) return;
      const c = new window.Chart(ref.current, config);
      return () => c.destroy();
    }, [config]);
    if (!window.Chart) return h("div", { className: "px-4 py-8 text-center text-[12px] text-red-600" }, "Không tải được thư viện biểu đồ (Chart.js). Kiểm tra mạng rồi bấm Reload.");
    return h("div", { style: { position: "relative", height } }, h("canvas", { ref, role: "img", "aria-label": label }, label));
  }

  const tip = (c) => " " + c.dataset.label + ": " + fmtTr(c.raw) + " tr";
  const baseOpts = (extra) => ({
    responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
    plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip } } },
    ...extra,
  });

  function Kpis({ p, dc }) {
    const tong = p.tong;
    return h("div", { className: "grid grid-cols-2 gap-3 xl:grid-cols-4" },
      h(UI.StatCard, { label: "TỔNG DỰ KIẾN THU (tr)", value: fmtTr(tong), accent: true,
        sub: fmtPct(p.duNo ? tong / p.duNo : null) + " dư nợ quá hạn A1–A4 (" + fmtTr(p.duNo) + " tr)" }),
      h(UI.StatCard, { label: "THU TRONG 3 THÁNG TỚI (tr)", value: fmtTr(p.trong3),
        sub: fmtPct(tong ? p.trong3 / tong : null) + " tổng dự kiến · đến " + thangLabel(addMonth(p.ky, 3)) }),
      h(UI.StatCard, { label: "ĐẠT CAM KẾT " + (dc ? fmtKyLabel(dc.ky) : "KỲ NÀY"), value: dc ? fmtPct(dc.camKet ? dc.thucThu / dc.camKet : null, 0) : "—",
        sub: dc ? h(React.Fragment, null, "Thu " + fmtTr(dc.thucThu) + " / " + fmtTr(dc.camKet) + " tr · ",
          h("span", { className: dc.camKet - dc.thucThu > 0.5e6 ? "text-red-600" : "" }, "trễ hẹn " + fmtTr(dc.camKet - dc.thucThu) + " tr"))
          : "Chưa có cam kết kỳ trước đến hạn trong kỳ" }),
      h(UI.StatCard, { label: "CHƯA CÓ KẾ HOẠCH THU (tr)", value: fmtTr(p.chuaKh),
        sub: p.nChua + " KH × sale chưa giải trình" + (p.nThieuTien ? " · " + p.nThieuTien + " mục chưa chọn HĐ" : "") }));
  }

  function Timeline({ p, sel, onSel }) {
    const config = useMemo(() => {
      const idx = new Map(p.buckets.map((b, i) => [b.k, i]));
      const series = NHOM_STACK.map((n) => {
        const arr = p.buckets.map(() => 0);
        for (const l of p.lines) if (l.n === n) arr[idx.get(l.b)] += l.tien;
        return { n, arr };
      }).filter((s) => s.arr.some((v) => v > 0));
      let s = 0;
      const cum = p.buckets.map((_, i) => (s += series.reduce((t, x) => t + x.arr[i], 0)));
      return {
        data: {
          labels: p.buckets.map((b) => b.short),
          datasets: [
            ...series.map((x) => ({ type: "bar", label: NHOM_TEN[x.n], data: x.arr, backgroundColor: x.arr.map((_, i) => (sel && p.buckets[i].k !== sel ? NHOM_COLOR[x.n] + "55" : NHOM_COLOR[x.n])),
              borderColor: "#ffffff", borderWidth: { top: 2 }, borderSkipped: "bottom", maxBarThickness: 44, stack: "s", order: 2 })),
            { type: "line", label: "Luỹ kế", data: cum, borderColor: "#4b4f56", backgroundColor: "#4b4f56", borderWidth: 2, pointRadius: 3, tension: 0.25, order: 1 },
          ],
        },
        options: baseOpts({
          interaction: { mode: "index", intersect: false },
          onClick: (_, els) => { if (els.length) { const k = p.buckets[els[0].index].k; onSel((cur) => (cur === k ? null : k)); } },
          onHover: (e, els) => { e.native.target.style.cursor = els.length ? "pointer" : "default"; },
          scales: {
            x: { stacked: true, grid: { display: false }, ticks: { color: INK, autoSkip: false } },
            y: { stacked: true, grid: { color: GRID }, border: { display: false }, ticks: { color: INK, callback: trTick }, title: { display: true, text: "triệu đồng", color: INK } },
          },
        }),
      };
    }, [p, sel]);
    const has = (n) => p.lines.some((l) => l.n === n);
    return h(UI.Panel, {
      title: "Timeline dự kiến thu theo tháng (triệu đồng)",
      subtitle: "Cột: số tiền dự kiến thu từng tháng, chia theo nhóm nợ · Đường: luỹ kế · Bấm vào cột để xem khách hàng",
      right: h(LegendHex, {
        items: [...NHOM_STACK.filter(has).map((n) => ({ label: NHOM_TEN[n], color: NHOM_COLOR[n] })), { label: "Luỹ kế", color: "#4b4f56", line: true }],
      }),
    }, p.lines.length
      ? h("div", { className: "px-3 py-3" }, h(ChartBox, { config, height: 300, label: "Cột chồng dự kiến thu theo tháng, chia nhóm nợ A1–A4, có đường luỹ kế" }))
      : h("div", { className: "px-4 py-10 text-center text-[13px] text-slate-400" }, "Chưa có giải trình nào có tháng dự kiến thu và số tiền."));
  }

  // Chú thích dùng mã màu hex (Chart.js không đọc được class Tailwind).
  const LegendHex = ({ items }) => h("div", { className: "flex flex-wrap gap-3 text-[11px] text-slate-500" },
    items.map((it) => h("span", { key: it.label, className: "flex items-center gap-1" },
      h("span", { className: "inline-block rounded-sm", style: { background: it.color, width: it.line ? 14 : 10, height: it.line ? 2 : 10 }, "aria-hidden": true }), it.label)));

  // Danh sách khách hàng của cột đang chọn (thay cho bảng số lớn).
  function ChiTietThang({ p, sel, onSel }) {
    const k = sel || (p.buckets.find((b) => p.lines.some((l) => l.b === b.k)) || {}).k;
    const b = p.buckets.find((x) => x.k === k);
    const units = useMemo(() => {
      const m = new Map();
      for (const l of p.lines) {
        if (l.b !== k) continue;
        let u = m.get(l.key);
        if (!u) m.set(l.key, u = { key: l.key, ten_kh: l.ten_kh, nganh: l.nganh, sale: l.sale, tien: 0, nhom: {}, ke_hoach: [] });
        u.tien += l.tien;
        u.nhom[l.n] = (u.nhom[l.n] || 0) + l.tien;
        if (l.ke_hoach) u.ke_hoach.push((l.n === "chung" ? "" : l.n + ": ") + l.ke_hoach);
      }
      return [...m.values()].sort((a, b) => b.tien - a.tien);
    }, [p, k]);
    const [all, setAll] = useState(false);
    useEffect(() => setAll(false), [k]);
    const tong = units.reduce((t, u) => t + u.tien, 0);
    const max = units[0] ? units[0].tien : 1;
    const shown = all ? units : units.slice(0, 12);
    return h(UI.Panel, {
      title: b ? b.label : "Khách hàng theo tháng",
      subtitle: b ? units.length + " khách hàng × sale · " + fmtTr(tong) + " tr" : "Bấm vào cột trên biểu đồ để xem",
      right: sel && h("button", { type: "button", onClick: () => onSel(null), className: "text-[12px] text-blue-600 hover:underline" }, "Bỏ chọn"),
      className: "flex flex-col",
    },
      !b ? h("div", { className: "px-4 py-10 text-center text-[13px] text-slate-400" }, "Không có dữ liệu.")
        : h("div", { className: "scroll-shadow max-h-[330px] divide-y divide-slate-100 overflow-y-auto" },
          shown.map((u) => h("div", { key: u.key, className: "px-4 py-2", title: u.ke_hoach.join("\n") || undefined },
            h("div", { className: "flex items-baseline justify-between gap-3" },
              h("div", { className: "min-w-0 truncate text-[13px] font-medium text-slate-800" }, u.ten_kh),
              h("div", { className: "shrink-0 text-[13px] font-semibold tabular-nums text-slate-800" }, fmtTr(u.tien))),
            h("div", { className: "mt-0.5 flex items-center gap-2 text-[11px] text-slate-500" },
              h("span", { className: "truncate" }, UI.buName(u.nganh) + " · " + u.sale),
              h("span", { className: "ml-auto flex shrink-0 gap-1" }, NHOM_STACK.filter((n) => u.nhom[n]).map((n) =>
                h("span", { key: n, className: "rounded px-1 text-[10px] font-semibold text-white", style: { background: NHOM_COLOR[n] } }, n === "chung" ? "—" : n)))),
            h("div", { className: "mt-1 flex h-1.5 w-full gap-[2px] rounded-sm bg-slate-100" },
              NHOM_STACK.filter((n) => u.nhom[n]).map((n) => h("div", { key: n, className: "rounded-sm", style: { background: NHOM_COLOR[n], width: (u.nhom[n] / max) * 100 + "%" } }))))),
          units.length > 12 && h("button", { type: "button", onClick: () => setAll((v) => !v), className: "w-full px-4 py-2 text-center text-[12px] text-blue-600 hover:bg-slate-50" },
            all ? "Thu gọn" : "Xem thêm " + (units.length - 12) + " khách hàng")));
  }

  // Bảng dự kiến thu theo tháng của từng người giải trình, nhóm BU → team. Cột tháng giống timeline.
  const sumNguoi = (rows, buckets) => rows.reduce((t, r) => {
    t.duNo += r.duNo; t.chua += r.chua; t.tong += r.tong;
    for (const b of buckets) t.b[b.k] = (t.b[b.k] || 0) + (r.b[b.k] || 0);
    return t;
  }, { duNo: 0, chua: 0, tong: 0, b: {} });

  const cmpRank = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };
  // BU (ngành hàng) theo dư nợ giảm dần → team theo miền, tên → người giải trình theo dự kiến thu giảm dần.
  function nhomBU(p) {
    const by = new Map();
    for (const r of p.nguoi) {
      if (!by.has(r.nganh)) by.set(r.nganh, { nganh: r.nganh, rows: [], teams: new Map() });
      const g = by.get(r.nganh);
      g.rows.push(r);
      if (!g.teams.has(r.team.key)) g.teams.set(r.team.key, { ...r.team, rows: [] });
      g.teams.get(r.team.key).rows.push(r);
    }
    const groups = [...by.values()].map((g) => {
      const teams = [...g.teams.values()].map((t) => {
        t.rows.sort((a, b) => b.tong - a.tong || b.duNo - a.duNo || a.ten.localeCompare(b.ten, "vi"));
        return { ...t, sub: sumNguoi(t.rows, p.buckets) };
      }).sort((a, b) => cmpRank(a.rank, b.rank) || a.label.localeCompare(b.label, "vi"));
      return { nganh: g.nganh, rows: g.rows, teams, sub: sumNguoi(g.rows, p.buckets) };
    }).sort((a, b) => b.sub.duNo - a.sub.duNo);
    return { groups, grand: sumNguoi(p.nguoi, p.buckets) };
  }

  function exportNguoi(p, groups, grand) {
    const tr = (v) => (v ? Math.round(v / 1e5) / 10 : null);
    const line = (ten, r) => [ten, ...p.buckets.map((b) => tr(r.b[b.k])), tr(r.tong), tr(r.duNo), r.duNo ? Math.round((1000 * Math.min(r.tong, r.duNo)) / r.duNo) / 10 : null, tr(r.chua)];
    const aoa = [["BU / Team / Người giải trình", ...p.buckets.map((b) => b.label), "Tổng dự kiến thu", "Dư nợ A1–A4", "% có kế hoạch", "Chưa có kế hoạch"]];
    for (const g of groups) {
      aoa.push(line(UI.buName(g.nganh), g.sub));
      for (const t of g.teams) {
        aoa.push(line("   " + t.label, t.sub));
        for (const r of t.rows) aoa.push(line("      " + r.ten, r));
      }
    }
    aoa.push(line("Tổng cộng", grand));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 36 }, ...p.buckets.map(() => ({ wch: 12 })), { wch: 16 }, { wch: 14 }, { wch: 13 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Du kien thu " + p.ky);
    XLSX.writeFile(wb, "Du_kien_thu_theo_nguoi_GT_" + p.ky + ".xlsx");
  }

  // ── Xuất Excel KPI: mỗi team 1 file, dự kiến thu của 1 tháng theo người giải trình ──
  // Mẫu: "KPI công nợ_<team>_<yyyymm>.xlsx", 3 cột BU | Team | Công nợ tháng mm/yyyy (Triệu VNĐ);
  // dòng đầu là team (tổng), sau đó từng người giải trình.
  const KPI_TEAMS = ["CH&CS MB", "CH&CS 1 MN", "CH&CS 2 MN", "THNS &CSVT", "CTUT", "CTTM"];
  // Khớp tên team dm_ps với danh sách KPI: bỏ dấu, ký tự đặc biệt ("CHCS 1 Miền Nam" = "CH&CS 1 MN");
  // team không ghi miền trong danh sách (THNS & CSVT, CTUT, CTTM) gộp mọi miền.
  const compactTeam = (v) => UI.deaccent(String(v || "").normalize("NFC").trim())
    .replace(/mien bac/g, "mb").replace(/mien nam/g, "mn").replace(/mien trung/g, "mt").replace(/[^a-z0-9]/g, "");
  const KPI_KEYS = KPI_TEAMS.map((label) => ({ label, key: compactTeam(label) }));
  const kpiTeamOf = (team) => {
    const c = compactTeam(team);
    if (!c) return null;
    const bo = c.replace(/(mb|mn|mt)$/, "");
    return KPI_KEYS.find((t) => t.key === c) || KPI_KEYS.find((t) => t.key === bo) || null;
  };

  function buildKpi(p, thang) {
    const byPk = new Map(p.nguoi.map((r) => [r.pk, r]));
    const tien = new Map();
    for (const l of p.lines) if (l.thang === thang) tien.set(l.pk, (tien.get(l.pk) || 0) + l.tien);
    const teams = new Map(KPI_KEYS.map((t) => [t.label, { label: t.label, bu: new Map(), nguoi: new Map() }]));
    const khongKhop = new Set();
    for (const r of byPk.values()) {
      const t = kpiTeamOf(r.team.team);
      if (!t) { khongKhop.add(r.team.label); continue; }
      const g = teams.get(t.label);
      const bu = r.team.bu || UI.buName(r.nganh);
      g.bu.set(bu, (g.bu.get(bu) || 0) + r.duNo);
      g.nguoi.set(r.ten, (g.nguoi.get(r.ten) || 0) + (tien.get(r.pk) || 0));
    }
    const out = [...teams.values()].map((g) => ({
      label: g.label,
      bu: [...g.bu.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0])[0] || "",
      rows: [...g.nguoi.entries()].map(([ten, v]) => ({ ten, v })).sort((a, b) => b.v - a.v || a.ten.localeCompare(b.ten, "vi")),
    }));
    return { teams: out, khongKhop: [...khongKhop] };
  }

  // Ghi .xlsx bằng XML tự dựng (SheetJS bản community không ghi định dạng ô) và nén zip qua XLSX.CFB.
  const xmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  function kpiXlsx(team, thang) {
    const tr = (v) => Math.round(v / 1e5) / 10;
    const str = (ref, v, s) => '<c r="' + ref + '"' + (s ? ' s="' + s + '"' : "") + ' t="inlineStr"><is><t>' + xmlEsc(v) + "</t></is></c>";
    const num = (ref, v) => '<c r="' + ref + '" s="1"><v>' + v + "</v></c>";
    const head = "Công nợ tháng " + thang.slice(5) + "/" + thang.slice(0, 4) + " (Triệu VNĐ)";
    const rows = [
      [str("A1", "BU", 3), str("B1", "Team", 3), str("C1", head, 3)],
      [str("A2", team.bu), str("B2", team.label), num("C2", tr(team.rows.reduce((t, r) => t + r.v, 0)))],
      ...team.rows.map((r, i) => [str("A" + (i + 3), team.bu), str("B" + (i + 3), r.ten, 2), num("C" + (i + 3), tr(r.v))]),
    ];
    const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<dimension ref="A1:C' + rows.length + '"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="14.4"/>'
      + '<cols><col min="1" max="1" width="10.88671875" customWidth="1"/><col min="2" max="2" width="18.6640625" customWidth="1"/><col min="3" max="3" width="30.5546875" customWidth="1"/></cols>'
      + "<sheetData>" + rows.map((c, i) => '<row r="' + (i + 1) + '">' + c.join("") + "</row>").join("") + "</sheetData>"
      + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
    const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0"/></numFmts>'
      + '<fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font>'
      + '<font><b/><sz val="11"/><color theme="0"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts>'
      + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
      + '<fill><patternFill patternType="solid"><fgColor rgb="FF002060"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>'
      + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    const files = {
      "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      "xl/workbook.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      "xl/styles.xml": styles,
      "xl/worksheets/sheet1.xml": sheet,
    };
    const CFB = XLSX.CFB;
    const zip = CFB.utils.cfb_new();
    const enc = new TextEncoder();
    for (const [path, xml] of Object.entries(files)) CFB.utils.cfb_add(zip, path, enc.encode(xml));
    return CFB.write(zip, { fileType: "zip", type: "array" });
  }

  function taiFile(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // Tải lần lượt từng file (trình duyệt có thể hỏi "cho phép tải nhiều tệp" ở lần đầu). Bỏ qua team không có người giải trình.
  async function exportKpi(p, thang) {
    const { teams, khongKhop } = buildKpi(p, thang);
    const co = teams.filter((t) => t.rows.length);
    for (const t of co) {
      taiFile(kpiXlsx(t, thang), "KPI công nợ_" + t.label + "_" + thang.replace("-", "") + ".xlsx");
      await new Promise((r) => setTimeout(r, 400));
    }
    const bo = teams.filter((t) => !t.rows.length).map((t) => t.label);
    return { n: co.length, bo, khongKhop };
  }

  function BangNguoi({ p, sel, onSel }) {
    const T = UI.T;
    const { groups, grand } = useMemo(() => nhomBU(p), [p]);
    const [thangKpi, setThangKpi] = useState(() => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); });
    const [kpiMsg, setKpiMsg] = useState(null);
    const [kpiBusy, setKpiBusy] = useState(false);
    const onKpi = async () => {
      if (!THANG_RE.test(thangKpi)) { setKpiMsg({ ok: false, text: "Chọn tháng cần xuất." }); return; }
      setKpiBusy(true); setKpiMsg(null);
      try {
        const r = await exportKpi(p, thangKpi);
        const parts = [r.n ? "Đã xuất " + r.n + " file KPI tháng " + thangKpi.slice(5) + "/" + thangKpi.slice(0, 4) + "." : "Không có team nào trong danh sách KPI có người giải trình."];
        if (r.bo.length && r.n) parts.push("Không có người giải trình: " + r.bo.join(", ") + ".");
        if (r.khongKhop.length) parts.push("Team không thuộc danh sách KPI (không xuất): " + r.khongKhop.join(", ") + ".");
        setKpiMsg({ ok: r.n > 0 && !r.khongKhop.length, text: parts.join(" ") });
      } catch (e) { setKpiMsg({ ok: false, text: "Lỗi xuất file: " + e.message }); }
      finally { setKpiBusy(false); }
    };
    const BL = " border-l border-slate-200";
    const STICKY = "sticky left-0 z-[1] shadow-[inset_-1px_0_0_#dadde1]";
    const selCls = (k) => (sel === k ? " bg-blue-50" : "");
    const pctCo = (r) => (r.duNo > 0.5 ? Math.min(r.tong, r.duNo) / r.duNo : null);
    const cells = (r, strong) => [
      ...p.buckets.map((b, i) => {
        const v = r.b[b.k] || 0;
        return h("td", { key: b.k, className: T.num + (i === 0 ? BL : "") + selCls(b.k) + (v ? "" : " text-slate-300"),
          onClick: v ? () => onSel(b.k) : undefined, style: v ? { cursor: "pointer" } : undefined }, v ? fmtTr(v) : "—");
      }),
      h("td", { key: "tong", className: T.num + BL + " font-semibold text-slate-800" }, r.tong ? fmtTr(r.tong) : h("span", { className: "font-normal text-slate-300" }, "—")),
      h("td", { key: "duNo", className: T.num + BL }, fmtTr(r.duNo)),
      h("td", { key: "pct", className: T.num + " whitespace-nowrap" }, pctCo(r) == null ? h("span", { className: "text-slate-300" }, "—")
        : h("span", { className: "inline-flex items-center justify-end gap-2" },
          !strong && h("span", { className: "h-1.5 w-10 overflow-hidden rounded-full bg-slate-200", "aria-hidden": true },
            h("span", { className: "block h-full rounded-full bg-blue-500", style: { width: pctCo(r) * 100 + "%" } })),
          fmtPct(pctCo(r), 0))),
      h("td", { key: "chua", className: T.num + (r.chua > 0.5e6 ? " text-red-600" : " text-slate-300") }, r.chua > 0.5e6 ? fmtTr(r.chua) : "—"),
    ];
    return h(UI.Panel, {
      title: "Dự kiến thu theo tháng của người giải trình (triệu đồng)",
      subtitle: p.nguoi.length + " người giải trình · nhóm BU → team · % có kế hoạch = dự kiến thu / dư nợ A1–A4 · Bấm tên tháng hoặc ô số để xem khách hàng của tháng đó",
      right: p.nguoi.length > 0 && h("div", { className: "flex flex-wrap items-center justify-end gap-2" },
        h("button", { type: "button", onClick: () => exportNguoi(p, groups, grand), className: UI.btn.secondary }, h(UI.I.Download, { size: 14 }), "Xuất Excel"),
        h("span", { className: "inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white pl-2.5 text-[13px] text-slate-500" },
          h("label", { htmlFor: "kpi-thang" }, "Tháng"),
          h("input", { id: "kpi-thang", type: "month", value: thangKpi, onChange: (e) => setThangKpi(e.target.value),
            className: "rounded-md px-1.5 py-1 text-[13px] text-slate-700 outline-none focus:ring-2 focus:ring-blue-100" }),
          h("button", { type: "button", onClick: onKpi, disabled: kpiBusy, className: "inline-flex items-center gap-1.5 rounded-r-md border-l border-slate-200 bg-white px-3 py-1.5 text-[13px] text-slate-700 hover:bg-slate-50 disabled:opacity-50",
            title: "Mỗi team 1 file: " + KPI_TEAMS.join(", ") + " · dự kiến thu của tháng đã chọn theo người giải trình" },
            h(UI.I.Download, { size: 14 }), kpiBusy ? "Đang xuất…" : "Xuất Excel KPI"))),
    }, kpiMsg && h("div", { className: "border-b border-slate-100 px-4 py-2 text-[12px] " + (kpiMsg.ok ? "text-emerald-700" : "text-amber-700") }, kpiMsg.text),
    !p.nguoi.length
      ? h("div", { className: "px-4 py-10 text-center text-[13px] text-slate-400" }, "Không có dư nợ quá hạn.")
      : h("div", { className: "scroll-shadow max-h-[560px] overflow-auto" },
        h("table", { className: T.table },
          h("thead", { className: "sticky top-0 z-[2]" },
            h("tr", { className: T.headRow },
              h("th", { className: T.th() + " bg-slate-50 text-left " + STICKY }, "Người giải trình"),
              p.buckets.map((b, i) => h("th", { key: b.k, className: T.th() + (i === 0 ? BL : "") + (sel === b.k ? " bg-blue-100 text-blue-700" : " bg-slate-50") },
                h("button", { type: "button", onClick: () => onSel((cur) => (cur === b.k ? null : b.k)), title: b.label + " · bấm để xem khách hàng",
                  className: "uppercase tracking-wide hover:text-blue-700" }, b.short))),
              ["Tổng dự kiến", "Dư nợ A1–A4", "% có KH", "Chưa có KH"].map((x, i) => h("th", { key: x, className: T.th() + " bg-slate-50" + (i < 2 ? BL : "") }, x)))),
          groups.map((g) => h(React.Fragment, { key: g.nganh },
            groups.length > 1 && h("tr", { className: "border-t border-slate-200 bg-slate-100 font-semibold text-slate-800" },
              h("td", { className: T.td + " " + STICKY + " bg-slate-100" }, UI.buName(g.nganh), h("span", { className: "ml-2 text-[11px] font-normal text-slate-500" }, g.teams.length + " team · " + g.rows.length + " người")),
              cells(g.sub, true)),
            g.teams.map((t) => h(React.Fragment, { key: t.key },
              h("tr", { className: "border-t border-slate-200 bg-slate-50 font-semibold text-slate-700" },
                h("td", { className: T.td + " " + STICKY + " bg-slate-50 pl-6" }, t.label, h("span", { className: "ml-2 text-[11px] font-normal text-slate-500" }, t.rows.length + " người")),
                cells(t.sub, true)),
              t.rows.map((r) => h("tr", { key: r.pk, className: "border-t border-slate-100 bg-white hover:bg-blue-50/40" },
                h("td", { className: T.td + " " + STICKY + " bg-white pl-9" },
                  h("div", { className: "max-w-[260px] truncate font-medium text-slate-800", title: r.ten }, r.ten),
                  h("div", { className: "text-[11px] text-slate-400" }, r.kh.size + " KH")),
                cells(r, false))))))),
          h("tfoot", { className: "sticky bottom-0 z-[2]" },
            h("tr", { className: "border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-800" },
              h("td", { className: T.td + " " + STICKY + " bg-slate-100" }, "Tổng cộng"),
              cells(grand, true))))));
  }

  function DoiChieu({ hist, loading }) {
    const config = useMemo(() => !hist.length ? null : {
      type: "bar",
      data: {
        labels: hist.map((x) => fmtKyLabel(x.ky)),
        datasets: [
          { label: "Cam kết", data: hist.map((x) => x.camKet), backgroundColor: "#ccd0d5", borderRadius: 4, maxBarThickness: 28 },
          { label: "Thực thu", data: hist.map((x) => x.thucThu), backgroundColor: "#1877f2", borderRadius: 4, maxBarThickness: 28 },
        ],
      },
      options: baseOpts({
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: tip,
          afterBody: (items) => { const x = hist[items[0].dataIndex]; return ["Đạt " + fmtPct(x.camKet ? x.thucThu / x.camKet : null, 0) + " · " + x.nDat + "/" + x.nKh + " KH thu đủ"]; } } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: INK } },
          y: { grid: { color: GRID }, border: { display: false }, ticks: { color: INK, callback: trTick } },
        },
      }),
    }, [hist]);
    return h(UI.Panel, {
      title: "Cam kết và thực thu (triệu đồng)",
      subtitle: "Cam kết = giải trình kỳ trước, tháng dự kiến đến kỳ này · Thực thu tính tối đa bằng cam kết từng KH",
      right: h(LegendHex, { items: [{ label: "Cam kết", color: "#ccd0d5" }, { label: "Thực thu", color: "#1877f2" }] }),
    }, hist.length
      ? h("div", { className: "px-3 py-3" }, h(ChartBox, { config, height: 240, label: "Cột đôi cam kết và thực thu theo kỳ" }))
      : h("div", { className: "px-4 py-10 text-center text-[13px] text-slate-400" },
        loading ? "Đang tải các kỳ trước…" : "Chưa có kỳ nào để đối chiếu: cần giải trình kỳ trước và số thu tiền của kỳ sau."));
  }

  function TheoBU({ p }) {
    const rows = useMemo(() => {
      const m = new Map();
      const get = (n) => m.get(n) || (m.set(n, { nganh: n, k1: 0, k3: 0, kx: 0, chua: 0 }), m.get(n));
      for (const l of p.lines) get(l.nganh)[l.cach <= 1 ? "k1" : l.cach <= 3 ? "k3" : "kx"] += l.tien;
      for (const [n, v] of p.buChua) get(n).chua += v;
      return [...m.values()].sort((a, b) => (b.k1 + b.k3 + b.kx + b.chua) - (a.k1 + a.k3 + a.kx + a.chua));
    }, [p]);
    const config = useMemo(() => !rows.length ? null : {
      type: "bar",
      data: {
        labels: rows.map((r) => UI.buName(r.nganh)),
        datasets: KHOANG.map((k) => ({ label: k.label, data: rows.map((r) => r[k.k]), backgroundColor: k.color, borderColor: "#ffffff", borderWidth: { right: 2 }, borderSkipped: false, maxBarThickness: 26 })),
      },
      options: baseOpts({
        indexAxis: "y",
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => {
          const r = rows[c.dataIndex], t = r.k1 + r.k3 + r.kx + r.chua;
          return " " + c.dataset.label + ": " + fmtTr(c.raw) + " tr (" + fmtPct(t ? c.raw / t : null, 0) + ")";
        } } } },
        scales: {
          x: { stacked: true, grid: { color: GRID }, border: { display: false }, ticks: { color: INK, callback: trTick } },
          y: { stacked: true, grid: { display: false }, ticks: { color: INK } },
        },
      }),
    }, [rows]);
    return h(UI.Panel, {
      title: "Theo BU: thời điểm thu (triệu đồng)",
      subtitle: "Dư nợ quá hạn A1–A4 chia theo tháng dự kiến thu, tính từ " + fmtKyLabel(p.ky),
      right: h(LegendHex, { items: KHOANG.map((k) => ({ label: k.label, color: k.color })) }),
    }, rows.length
      ? h("div", { className: "px-3 py-3" }, h(ChartBox, { config, height: Math.max(160, rows.length * 48 + 60), label: "Thanh ngang chồng theo BU, chia khoảng thời gian thu" }))
      : h("div", { className: "px-4 py-10 text-center text-[13px] text-slate-400" }, "Không có dư nợ quá hạn."));
  }

  function Body({ data, f }) {
    const p = useMemo(() => buildPlan(data, f), [data, f.nganh.join(), f.mien.join(), f.nv.join(), f.loai.join()]);
    const [sel, setSel] = useState(null);
    useEffect(() => setSel(null), [p]);
    // Đối chiếu cam kết với thực thu: kỳ đang xem + các kỳ trước (tải thêm, dùng chung cache).
    const list = D.useKyList();
    const [hist, setHist] = useState({ rows: [], loading: true });
    const fKey = [f.nganh, f.mien, f.nv, f.loai].map((x) => x.join("|")).join("~");
    useEffect(() => {
      let alive = true;
      const kys = (list.rows || []).map((k) => k.ky).filter((k) => k <= data.meta.ky).slice(0, SO_KY_LICH_SU);
      if (!kys.length) { setHist({ rows: [], loading: !list.rows }); return; }
      setHist((s) => ({ rows: s.rows, loading: true }));
      Promise.all(kys.map((k) => (k === data.meta.ky ? Promise.resolve(data) : D.loadKy(k).catch(() => null))))
        .then((ds) => {
          if (!alive) return;
          const rows = ds.filter(Boolean).map((d) => buildDoiChieu(d, f)).filter(Boolean).sort((a, b) => a.ky.localeCompare(b.ky));
          setHist({ rows, loading: false });
        });
      return () => { alive = false; };
    }, [data, list.rows, fKey]);
    const dc = hist.rows.find((x) => x.ky === data.meta.ky) || null;
    return h("div", { className: "flex flex-col gap-4" },
      h(Kpis, { p, dc }),
      h("div", { className: "grid gap-4 xl:grid-cols-3" },
        h("div", { className: "xl:col-span-2" }, h(Timeline, { p, sel, onSel: setSel })),
        h(ChiTietThang, { p, sel, onSel: setSel })),
      h(BangNguoi, { p, sel, onSel: setSel }),
      h("div", { className: "grid gap-4 xl:grid-cols-2" },
        h(DoiChieu, { hist: hist.rows, loading: hist.loading }),
        h(TheoBU, { p })));
  }

  function DuKienThu() {
    return h(D.KyScreen, null, ({ data, f }) => h(Body, { data, f }));
  }

  R.register("/du-kien-thu", DuKienThu);
})();
