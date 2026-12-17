// Quản trị (admin): nạp file kế toán, đặt hạn / khoá kỳ, gắn tên sale ↔ tài khoản + người duyệt.
(function () {
  const { useState, useEffect } = React;
  const h = React.createElement;
  const UI = window.DEBT_UI;
  const D = window.DEBT_DATA;
  const R = window.DEBT_ROUTER;
  const { api, errorText } = window.DEBT_API;
  const { T, fmtTr, fmtKyLabel, fmtDate, btn } = UI;
  const IMP = window.DEBT_IMPORT;
  const CHUNK = 1000;

  // ── 1. Nạp file ───────────────────────────────────────────────────
  // 2 loại (từ T11/2026 kế toán gửi riêng):
  //   cong_no : file dữ liệu công nợ (sheet Dulieutong). File báo cáo đầy đủ kiểu cũ chọn loại này thì nạp luôn
  //             hàng vay, thu tiền, mục I như trước.
  //   bao_cao : file báo cáo gửi sau → chỉ lấy hàng vay, thu tiền, mục I, số sheet BC; không đụng công nợ.
  const LOAI = [
    { id: "cong_no", label: "Dữ liệu công nợ", hint: "Chi tiết hóa đơn (sheet Dulieutong). Thay số công nợ của kỳ; hàng vay, thu tiền, mục I đang có được giữ. File báo cáo đầy đủ kiểu cũ thì nạp luôn cả các phần đó." },
    { id: "bao_cao", label: "Báo cáo bổ sung (hàng vay, thu tiền)", hint: "File báo cáo kế toán gửi sau: chỉ lấy sheet \"Công nợ hàng vay\", \"Data thu tiền\" và mục I / số tổng sheet BC. Không đụng số công nợ." },
  ];
  function NapFile({ onDone }) {
    const [loai, setLoai] = useState("cong_no");
    const [parsed, setParsed] = useState(null);
    const [fileName, setFileName] = useState("");
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState(null);
    const [error, setError] = useState(null);
    const [done, setDone] = useState(null);
    const [check, setCheck] = useState(null);     // kết quả import_check của kỳ trong file
    const [confirmed, setConfirmed] = useState(false);
    const laBC = loai === "bao_cao";
    const reset = () => { setParsed(null); setCheck(null); setConfirmed(false); };

    const onFile = async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      reset(); setError(null); setDone(null); setFileName(file.name); setBusy(true); setProgress("Đang đọc file…");
      await new Promise((r) => setTimeout(r, 30)); // cho UI vẽ trạng thái trước khi đọc (đồng bộ, ~1–3 giây)
      try {
        const wb = XLSX.read(await file.arrayBuffer(), IMP.READ_OPTS);
        const parsedNow = IMP.parseWorkbook(wb);
        const co = parsedNow.co;
        if (!laBC && !co.cong_no) throw new Error("File không có dữ liệu công nợ (sheet \"" + IMP.SHEETS.chiTiet + "\") của kỳ " + fmtKyLabel(parsedNow.ky) + ".");
        if (laBC && !co.hang_vay && !co.thu_tien) throw new Error("File không có sheet \"" + IMP.SHEETS.hangVay + "\" hay \"" + IMP.SHEETS.thuTien + "\". File dữ liệu công nợ thì chọn loại \"Dữ liệu công nợ\".");
        setProgress("Kiểm tra dữ liệu đang có của kỳ " + fmtKyLabel(parsedNow.ky) + "…");
        const chk = await api("import_check", { ky: parsedNow.ky, ky_truoc: parsedNow.ky_truoc });
        // File không có cột "Không lên báo cáo công nợ (x)": loại tiếp các hóa đơn kỳ trước đã loại.
        if (!laBC && !parsedNow.co_cot_loai_tru) IMP.apLoaiTruKyTruoc(parsedNow, chk.loai_tru_truoc);
        setCheck(chk);
        setParsed(parsedNow);
      } catch (err) { setError(err.message || String(err)); }
      setBusy(false); setProgress(null);
    };

    // File báo cáo đầy đủ kiểu cũ nạp ở loại "Dữ liệu công nợ" → nạp luôn hàng vay, thu tiền, mục I.
    const duBo = (p) => !laBC && (p.co.hang_vay || p.co.thu_tien);

    const upload = async () => {
      const p = parsed;
      setBusy(true); setError(null);
      let importId = null;
      try {
        const kys = [p.ky, p.ky_truoc].filter(Boolean);
        const cong_no = laBC ? [] : p.cong_no.filter((r) => kys.includes(r.ky));
        const full = duBo(p);
        const coBC = laBC || full;
        const tables = [["cong_no", cong_no], ["hang_vay", coBC ? p.hang_vay : []], ["thu_tien", coBC ? p.thu_tien : []]];
        const total = tables.reduce((t, [, rows]) => t + rows.length, 0);
        let sent = 0;
        setProgress("Tạo lần nạp…");
        importId = (await api("import_begin", { ky: p.ky, loai, file_name: fileName })).import_id;
        for (const [table, rows] of tables) {
          for (let i = 0; i < rows.length; i += CHUNK) {
            await api("import_rows", { import_id: importId, table, rows: rows.slice(i, i + CHUNK) });
            sent += Math.min(CHUNK, rows.length - i);
            setProgress("Đang tải lên " + Math.round((sent / total) * 100) + "% (" + sent.toLocaleString("vi-VN") + "/" + total.toLocaleString("vi-VN") + " dòng)");
          }
        }
        setProgress("Hoàn tất…");
        const { tinh_lai, ...dcBC } = p.doi_chieu;
        await api("import_commit", {
          import_id: importId,
          meta: {
            ky_truoc: p.ky_truoc, ngay_bao_cao: p.co.bc ? p.ngay_bao_cao : (laBC ? null : p.ngay_bao_cao),
            co_bao_cao: full,
            bien_dong: coBC ? p.bien_dong : null,
            // Chỉ gửi phần số đối chiếu của loại file này; server ghép với phần đang có.
            doi_chieu: full ? p.doi_chieu : laBC ? dcBC : { tinh_lai },
          },
          so_dong: { cong_no: cong_no.length, hang_vay: tables[1][1].length, thu_tien: tables[2][1].length },
        });
        D.invalidate();
        setDone(laBC
          ? "Đã nạp hàng vay, thu tiền kỳ " + fmtKyLabel(p.ky) + " (" + total.toLocaleString("vi-VN") + " dòng). Số công nợ giữ nguyên."
          : "Đã nạp kỳ " + fmtKyLabel(p.ky) + " (" + total.toLocaleString("vi-VN") + " dòng). Giải trình đã nhập trước đó được giữ nguyên."
            + (full ? "" : " Hàng vay, thu tiền: nạp bằng loại \"Báo cáo bổ sung\" khi có file báo cáo."));
        reset();
        onDone && onDone();
      } catch (err) {
        setError(errorText(err.message));
        if (importId) api("import_abort", { import_id: importId }).catch(() => {});
      }
      setBusy(false); setProgress(null);
    };

    const dc = parsed && parsed.doi_chieu;
    const f0 = (v) => (v == null ? "—" : Math.round(v).toLocaleString("vi-VN"));
    const line = (label, bc, tinh) => {
      const lech = bc != null && tinh != null && Math.abs(bc - tinh) > 1;
      return h("tr", { key: label, className: lech ? "bg-red-50" : "" },
        h("td", { className: T.td }, label),
        h("td", { className: T.num }, f0(bc)),
        h("td", { className: T.num }, f0(tinh)),
        h("td", { className: T.td }, bc == null || tinh == null ? h("span", { className: "text-slate-400" }, "—") : lech ? h(UI.Badge, { tone: "red" }, "Lệch") : h(UI.Badge, { tone: "green" }, "Khớp")));
    };
    const nhomRows = (bcOf, tinhOf) => ["A0", "A1", "A2", "A3", "A4", "tong"].map((g) => line(g === "tong" ? "Tổng dư nợ" : "Nhóm " + g, bcOf(g), tinhOf(g)));
    const bbbgLabel = "Dư nợ chưa có BBBG/ĐCCN (chưa gồm CTTM)";
    const sl = (n) => n.toLocaleString("vi-VN");

    // Bảng đối chiếu + thẻ số theo loại file
    const chiTiet = () => {
      if (laBC) {
        const sys = (check && check.exists && check.doi_chieu && check.doi_chieu.tinh_lai) || null;
        return [
          h("div", { key: "c", className: "grid grid-cols-2 gap-3 md:grid-cols-4" },
            h(UI.StatCard, { label: "KỲ BÁO CÁO", value: fmtKyLabel(parsed.ky), sub: parsed.co.bc ? "Ngày BC " + fmtDate(parsed.ngay_bao_cao) : "File không có sheet BC" }),
            h(UI.StatCard, { label: "DÒNG HÀNG VAY", value: parsed.co.hang_vay ? sl(parsed.hang_vay.length) : "—", sub: parsed.co.hang_vay ? null : "File không có sheet hàng vay" }),
            h(UI.StatCard, { label: "KH × NV CÓ THU TRONG THÁNG", value: parsed.co.thu_tien ? sl(parsed.thu_tien.length) : "—", sub: parsed.co.thu_tien ? null : "File không có sheet thu tiền" }),
            h(UI.StatCard, { label: "MỤC I BIẾN ĐỘNG", value: parsed.bien_dong && parsed.bien_dong.length ? parsed.bien_dong.length + " dòng" : "—" })),
          h("table", { key: "t", className: T.table + " max-w-2xl" },
            h("thead", null, h("tr", { className: T.headRow }, ["Chỉ tiêu (triệu đồng)", "Sheet BC", sys ? "Công nợ đang có trên hệ thống" : "Công nợ (chưa nạp)", ""].map((x, i) => h("th", { key: i, className: T.th(i === 1 || i === 2) }, x)))),
            h("tbody", null,
              dc.ky ? nhomRows((g) => dc.ky[g], (g) => (sys ? sys[g] : null)) : null,
              dc.chua_bbbg != null ? line(bbbgLabel, dc.chua_bbbg, sys ? sys.chua_bbbg : null) : null,
              parsed.co.hang_vay ? line("Hàng vay chưa xuất HĐ (sheet BC / chi tiết trong file)", dc.hang_vay, dc.hang_vay_tinh_lai) : null)),
        ];
      }
      const full = duBo(parsed);
      const coTruoc = parsed.kys.includes(parsed.ky_truoc);
      return [
        h("div", { key: "c", className: "grid grid-cols-2 gap-3 md:grid-cols-5" },
          h(UI.StatCard, { label: "KỲ BÁO CÁO", value: fmtKyLabel(parsed.ky), sub: parsed.co.bc ? "Ngày BC " + fmtDate(parsed.ngay_bao_cao) : "Không có sheet BC" }),
          h(UI.StatCard, { label: "KỲ SO SÁNH", value: fmtKyLabel(parsed.ky_truoc), sub: coTruoc ? "Số trong file" : "Số đã nạp của kỳ " + fmtKyLabel(parsed.ky_truoc) }),
          h(UI.StatCard, { label: "DÒNG HÓA ĐƠN", value: sl(parsed.cong_no.filter((r) => [parsed.ky, parsed.ky_truoc].includes(r.ky)).length) }),
          full ? h(UI.StatCard, { label: "DÒNG HÀNG VAY", value: sl(parsed.hang_vay.length) })
            : h(UI.StatCard, { label: "HÀNG VAY, THU TIỀN", value: check && check.bao_cao ? "Giữ" : "Chưa có", sub: check && check.bao_cao ? "Dữ liệu đang có của kỳ" : "Nạp loại \"Báo cáo bổ sung\" sau" }),
          full ? h(UI.StatCard, { label: "KH × NV CÓ THU TRONG THÁNG", value: sl(parsed.thu_tien.length) } ) : null),
        parsed.co.bc
          ? h("table", { key: "t", className: T.table + " max-w-2xl" },
            h("thead", null, h("tr", { className: T.headRow }, ["Chỉ tiêu (triệu đồng)", "Sheet BC", "Tính từ chi tiết", ""].map((x, i) => h("th", { key: i, className: T.th(i === 1 || i === 2) }, x)))),
            h("tbody", null,
              nhomRows((g) => dc.ky && dc.ky[g], (g) => dc.tinh_lai[g]),
              line(bbbgLabel, dc.chua_bbbg, dc.tinh_lai.chua_bbbg),
              full && parsed.co.hang_vay ? line("Hàng vay chưa xuất HĐ", dc.hang_vay, dc.hang_vay_tinh_lai) : null))
          : h("table", { key: "t", className: T.table + " max-w-md" },
            h("thead", null, h("tr", { className: T.headRow }, ["Chỉ tiêu (triệu đồng)", "Tính từ chi tiết"].map((x, i) => h("th", { key: i, className: T.th(i === 1) }, x)))),
            h("tbody", null, [["Nhóm A0", "A0"], ["Nhóm A1", "A1"], ["Nhóm A2", "A2"], ["Nhóm A3", "A3"], ["Nhóm A4", "A4"], ["Tổng dư nợ", "tong"],
              [bbbgLabel + (parsed.suy_nhom_b ? " *" : ""), "chua_bbbg"]].map(([label, k]) =>
              h("tr", { key: k }, h("td", { className: T.td }, label), h("td", { className: T.num }, f0(dc.tinh_lai[k])))))),
        !parsed.co.bc && parsed.suy_nhom_b && h("div", { key: "n", className: "text-[12px] text-slate-500" },
          "* File không có cột \"CN nhóm B\": suy từ cột BBBG — CTCH không tính; ngành khác tính khi BBBG không ghi \"Có BBBG\"."),
      ];
    };

    const warns = parsed ? (laBC ? parsed.warnings_bc : [...parsed.warnings, ...(duBo(parsed) ? parsed.warnings_bc : [])]) : [];
    const canhBao = parsed && check && (laBC ? (check.khoa || check.bao_cao) : check.exists);
    const canConfirm = parsed && check && (laBC ? !!check.bao_cao : check.exists);
    const label = laBC
      ? (check && check.bao_cao ? "Thay hàng vay, thu tiền " : "Nạp hàng vay, thu tiền ") + fmtKyLabel(parsed && parsed.ky)
      : check && check.exists ? "Thay thế dữ liệu " + fmtKyLabel(parsed && parsed.ky) : "Nạp lên hệ thống";

    return h(UI.Panel, { title: "1. Nạp file kế toán gửi", subtitle: "Chọn loại file, rồi chọn file .xlsb · đọc ngay trên trình duyệt, đối chiếu số trước khi tải lên" },
      h("div", { className: "flex flex-col gap-3 p-4" },
        h("div", { className: "flex flex-col gap-1.5" },
          LOAI.map((o) => h("label", { key: o.id, className: "flex cursor-pointer items-start gap-2 text-[13px]" + (busy ? " pointer-events-none opacity-60" : "") },
            h("input", { type: "radio", name: "loai-nap", className: "mt-0.5", checked: loai === o.id, disabled: busy,
              onChange: () => { setLoai(o.id); reset(); setError(null); setDone(null); } }),
            h("span", null, h("b", null, o.label), h("span", { className: "text-slate-500" }, " — " + o.hint))))),
        h("label", { className: btn.primary + " w-fit cursor-pointer" + (busy ? " pointer-events-none opacity-50" : "") },
          h(UI.I.Upload, { size: 14 }), "Chọn file…",
          h("input", { type: "file", accept: ".xlsb,.xlsx,.xlsm", className: "hidden", onChange: onFile, disabled: busy })),
        progress && h("div", { className: "flex items-center gap-2 text-[13px] text-blue-700" }, h(UI.I.Loader2, { size: 14, className: "animate-spin" }), progress),
        error && h(UI.ErrorBox, null, error),
        done && h("div", { className: "flex items-center gap-1.5 rounded-md border border-green-200 bg-green-50 px-3 py-2 text-[13px] text-green-800" }, h(UI.I.Check, { size: 14 }), done),
        parsed && h("div", { className: "flex flex-col gap-3" },
          chiTiet(),
          warns.length > 0 && h("div", { className: "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800" },
            h("b", null, "Cảnh báo:"), h("ul", { className: "ml-4 list-disc" }, warns.map((w) => h("li", { key: w }, w)))),
          !laBC && parsed.loai_tru_ky_truoc && parsed.loai_tru_ky_truoc.length > 0 && h("details", { className: "rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-[13px] text-blue-900" },
            h("summary", { className: "cursor-pointer" },
              h("b", null, parsed.loai_tru_ky_truoc.length + " hóa đơn không lên báo cáo"),
              " (" + fmtTr(parsed.loai_tru_ky_truoc.reduce((t, r) => t + r.con_no, 0), 1) + " tr): kỳ " + fmtKyLabel(parsed.ky_truoc)
                + " đã đánh \"Không lên báo cáo công nợ\", file này không có cột đó nên loại tiếp theo mã KH + số hóa đơn. Số ở bảng trên đã trừ."),
            h("table", { className: T.table + " mt-2 bg-white" },
              h("thead", null, h("tr", { className: T.headRow }, ["Khách hàng", "Sale", "Số HĐ", "Nhóm", "Còn nợ (tr)", "Ghi chú kỳ trước"].map((x, i) => h("th", { key: x, className: T.th(i === 4) }, x)))),
              h("tbody", null, parsed.loai_tru_ky_truoc.map((r, i) => h("tr", { key: i, className: T.row(i) },
                h("td", { className: T.td }, r.ten_kh || r.ma_kh), h("td", { className: T.td }, r.ten_nv), h("td", { className: T.td }, r.so_hd || "—"),
                h("td", { className: T.td }, r.nhom_no), h("td", { className: T.num }, fmtTr(r.con_no, 1)), h("td", { className: T.td }, r.note || "—")))))),
          laBC && check && !check.exists && h("div", { className: "rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-[13px] text-blue-800" },
            "Kỳ " + fmtKyLabel(parsed.ky) + " chưa có dữ liệu công nợ: hàng vay, thu tiền được lưu và sẽ hiện khi nạp file dữ liệu công nợ của kỳ này."),
          canhBao && (laBC ? h(ThayTheBC, { parsed, check, confirmed, setConfirmed }) : h(ThayThe, { parsed, check, confirmed, setConfirmed, full: duBo(parsed) })),
          h("div", { className: "flex gap-2" },
            h("button", { type: "button", disabled: busy || (check && check.khoa) || (canConfirm && !confirmed), onClick: upload, className: btn.primary },
              h(UI.I.Upload, { size: 14 }), label),
            h("button", { type: "button", disabled: busy, onClick: reset, className: btn.secondary }, "Huỷ")))));
  }

  // Cảnh báo khi kỳ đã có hàng vay / thu tiền (nạp loại "Báo cáo bổ sung").
  function ThayTheBC({ parsed, check, confirmed, setConfirmed }) {
    if (check.khoa) {
      return h("div", { className: "rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800" },
        h("b", null, "Kỳ " + fmtKyLabel(parsed.ky) + " đã khoá. "), "Muốn nạp lại: bỏ tick \"Khoá\" của kỳ này ở mục 2 bên dưới, rồi chọn lại file.");
    }
    const b = check.bao_cao, sd = (b && b.so_dong) || {};
    return h("div", { className: "flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900" },
      h("div", null, h("b", null, "Kỳ " + fmtKyLabel(parsed.ky) + " đã có hàng vay, thu tiền"),
        " (nạp " + (b.created_at ? new Date(b.created_at).toLocaleString("vi-VN") : "?") + " bởi " + (b.created_by || "?") + (b.file_name ? ", file \"" + b.file_name + "\"" : "") + "; "
        + (sd.hang_vay != null ? sd.hang_vay.toLocaleString("vi-VN") + " dòng hàng vay, " : "") + (sd.thu_tien != null ? sd.thu_tien.toLocaleString("vi-VN") + " dòng thu tiền" : "") + "). ",
        "Nạp tiếp sẽ thay hàng vay, thu tiền, mục I của kỳ này bằng file mới. Số công nợ và giải trình giữ nguyên."),
      h("label", { className: "flex items-center gap-2 font-medium" },
        h("input", { type: "checkbox", checked: confirmed, onChange: (e) => setConfirmed(e.target.checked) }),
        "Tôi đã kiểm tra, thay hàng vay, thu tiền kỳ " + fmtKyLabel(parsed.ky) + " bằng file mới"));
  }

  // Cảnh báo khi kỳ đã có dữ liệu: so số cũ/mới, giải trình sẽ bị ẩn hoặc cần cập nhật.
  function ThayThe({ parsed, check, confirmed, setConfirmed, full }) {
    const NHOM_GT = D.nhomGt(parsed.ky), L = D.gtLabel(parsed.ky);
    const SEP = "\u0001";
    const cur = parsed.cong_no.filter((r) => r.ky === parsed.ky && !r.loai_tru);
    // Nhóm giải trình của sale theo phân quyền hiện tại (giống debt-api)
    const normName = (v) => String(v == null ? "" : v).normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    const nhomOf = (nv) => (check.nhom_by_nv || {})[normName(nv)] || "nv:" + normName(nv);
    const newPair = new Map(), newKhQh = new Set(), newKh = new Set(), newKhNganh = new Set();
    for (const r of cur) {
      newKh.add(r.ma_kh);
      if (!NHOM_GT.includes(r.nhom_no)) continue;
      newKhQh.add(r.ma_kh);
      newKhNganh.add(r.ma_kh + SEP + r.nganh_hang);
      const k = r.ma_kh + SEP + r.nganh_hang + SEP + nhomOf(r.ten_nv);
      newPair.set(k, (newPair.get(k) || 0) + r.con_no);
    }
    const saved = (check.giai_trinh || []).filter((g) => D.stOf(g) !== "chua");
    const an = [], capNhat = [];
    for (const g of saved) {
      const k = g.ma_kh + SEP + g.nganh_hang + SEP + (g.nhom_gt || "");
      if (!newPair.has(k)) {
        an.push({ ...g, ly_do: newKhNganh.has(g.ma_kh + SEP + g.nganh_hang) ? "BU này còn nợ " + L + " nhưng không còn sale của nhóm giải trình này"
          : newKhQh.has(g.ma_kh) ? "KH còn nợ " + L + " nhưng không còn ở BU này" : newKh.has(g.ma_kh) ? "KH không còn nợ " + L : "Mã KH không còn trong file" });
      } else if (D.canCapNhat(g.du_no_qua_han, newPair.get(k))) {
        capNhat.push({ ...g, moi: newPair.get(k) });
      }
    }
    const o = (check.doi_chieu && check.doi_chieu.tinh_lai) || {};
    const n = parsed.doi_chieu.tinh_lai;
    const rows = [["Nhóm A0", "A0"], ["Nhóm A1", "A1"], ["Nhóm A2", "A2"], ["Nhóm A3", "A3"], ["Nhóm A4", "A4"], ["Tổng dư nợ", "tong"], ["Chưa có BBBG/ĐCCN (chưa gồm CTTM)", "chua_bbbg"]]
      .map(([label, key]) => ({ label, old: o[key], neu: n[key] }));
    if (full) rows.push({ label: "Hàng vay chưa xuất HĐ", old: check.doi_chieu && check.doi_chieu.hang_vay_tinh_lai, neu: parsed.doi_chieu.hang_vay_tinh_lai });
    const f0 = (v) => (v == null ? "—" : Math.round(v).toLocaleString("vi-VN"));

    if (check.khoa) {
      return h("div", { className: "rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800" },
        h("b", null, "Kỳ " + fmtKyLabel(parsed.ky) + " đã khoá. "), "Muốn nạp lại: bỏ tick \"Khoá\" của kỳ này ở mục 2 bên dưới, rồi chọn lại file.");
    }
    return h("div", { className: "flex flex-col gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-[13px] text-amber-900" },
      h("div", null, h("b", null, "Kỳ " + fmtKyLabel(parsed.ky) + " đã có dữ liệu"),
        " (nạp " + (check.imported_at ? new Date(check.imported_at).toLocaleString("vi-VN") : "?") + " bởi " + (check.imported_by || "?") + (check.file_name ? ", file \"" + check.file_name + "\"" : "") + "). ",
        full ? "Nạp tiếp sẽ thay toàn bộ số liệu kỳ này (gồm số kỳ trước dùng để so sánh, hàng vay, thu tiền). "
          : "Nạp tiếp sẽ thay số công nợ kỳ này; hàng vay, thu tiền, mục I đang có được giữ. ",
        "Số cũ bị xoá, không khôi phục được trừ khi nạp lại file cũ. Giải trình đã nhập được giữ."),
      h("table", { className: T.table + " max-w-2xl bg-white" },
        h("thead", null, h("tr", { className: T.headRow }, ["Chỉ tiêu (triệu đồng)", "Đang có", "File mới", "Chênh lệch"].map((x, i) => h("th", { key: x, className: T.th(i > 0) }, x)))),
        h("tbody", null, rows.map((r) => {
          const d = r.old == null || r.neu == null ? null : r.neu - r.old;
          return h("tr", { key: r.label, className: d && Math.abs(d) >= 0.5 ? "bg-amber-50" : "" },
            h("td", { className: T.td }, r.label), h("td", { className: T.num }, f0(r.old)), h("td", { className: T.num }, f0(r.neu)),
            h("td", { className: T.num + (d && Math.abs(d) >= 0.5 ? " font-semibold" : " text-slate-400") }, d == null ? "—" : (d > 0 ? "+" : "") + f0(d)));
        }))),
      h("div", null, h("b", null, saved.length + " giải trình đã lưu"), " · ",
        an.length ? h("b", { className: "text-red-700" }, an.length + " sẽ bị ẩn") : "không giải trình nào bị ẩn", " · ",
        capNhat.length ? h("b", null, capNhat.length + " sẽ được đánh dấu \"Cần cập nhật\"") : "không giải trình nào lệch số đáng kể"),
      an.length > 0 && h("div", { className: "max-h-48 overflow-y-auto rounded border border-red-200 bg-white" },
        h("table", { className: T.table },
          h("thead", null, h("tr", { className: T.headRow }, ["Khách hàng", "BU", L + " lúc lưu (tr)", "Lý do bị ẩn"].map((x, i) => h("th", { key: x, className: T.th(i === 2) }, x)))),
          h("tbody", null, an.map((g, i) => h("tr", { key: g.ma_kh + g.nganh_hang + (g.nhom_gt || ""), className: T.row(i) },
            h("td", { className: T.td }, g.ten_kh || g.ma_kh), h("td", { className: T.td }, UI.buName(g.nganh_hang)),
            h("td", { className: T.num }, fmtTr(g.du_no_qua_han, 1)), h("td", { className: T.td + " text-red-700" }, g.ly_do)))))),
      capNhat.length > 0 && h("details", { className: "rounded border border-amber-200 bg-white px-3 py-2" },
        h("summary", { className: "cursor-pointer font-medium" }, "Xem " + capNhat.length + " giải trình sẽ cần cập nhật"),
        h("table", { className: T.table + " mt-2" },
          h("thead", null, h("tr", { className: T.headRow }, ["Khách hàng", "BU", L + " lúc lưu (tr)", L + " file mới (tr)"].map((x, i) => h("th", { key: x, className: T.th(i >= 2) }, x)))),
          h("tbody", null, capNhat.map((g, i) => h("tr", { key: g.ma_kh + g.nganh_hang + (g.nhom_gt || ""), className: T.row(i) },
            h("td", { className: T.td }, g.ten_kh || g.ma_kh), h("td", { className: T.td }, UI.buName(g.nganh_hang)),
            h("td", { className: T.num }, fmtTr(g.du_no_qua_han, 1)), h("td", { className: T.num }, fmtTr(g.moi, 1))))))),
      h("label", { className: "flex items-center gap-2 font-medium" },
        h("input", { type: "checkbox", checked: confirmed, onChange: (e) => setConfirmed(e.target.checked) }),
        "Tôi đã kiểm tra, thay thế dữ liệu kỳ " + fmtKyLabel(parsed.ky) + " bằng file mới"));
  }

  // ── 2. Kỳ báo cáo: hạn giải trình, khoá ───────────────────────────
  function KyBaoCao({ nonce }) {
    const list = D.useKyList();
    const [msg, setMsg] = useState(null);
    const [over, setOver] = useState({}); // kỳ vừa đổi (khoá / mở) → hiện ngay, không chờ tải lại danh sách
    const upd = async (ky, patch) => {
      setMsg(null);
      try {
        const r = await api("set_ky", { ky, ...patch });
        D.invalidate();
        if (r && r.row) setOver((o) => ({ ...o, [ky]: r.row }));
        setMsg({ ok: true, text: "khoa" in patch ? (patch.khoa ? "Đã khoá " : "Đã mở khoá ") + fmtKyLabel(ky) : "Đã lưu " + fmtKyLabel(ky) });
      } catch (e) { setMsg({ ok: false, text: errorText(e.message) }); }
    };
    const khoa = (k, on) => {
      const text = on
        ? "Khoá kỳ " + fmtKyLabel(k.ky) + "?\n\nSau khi khoá, mọi người (kể cả admin) chỉ xem được: không lưu / sửa giải trình, không chuyển hóa đơn, không nạp lại file, không đổi hạn giải trình."
        : "Mở khoá kỳ " + fmtKyLabel(k.ky) + "?\n\nSale / area manager sẽ sửa được giải trình của kỳ này trở lại.";
      if (window.confirm(text)) upd(k.ky, { khoa: on });
    };
    const rows = (list.rows || []).map((k) => (over[k.ky] ? { ...k, ...over[k.ky] } : k));
    return h(UI.Panel, { title: "2. Kỳ báo cáo", subtitle: "Đặt hạn giải trình cho sale. Khoá kỳ khi đã chốt — mọi người (kể cả admin) chỉ xem, không cập nhật được. Cần sửa thì mở khoá." },
      msg && h("div", { className: "px-4 pt-3" }, msg.ok ? h("span", { className: "text-[13px] text-green-700" }, msg.text) : h(UI.ErrorBox, null, msg.text)),
      rows.length === 0 ? h("div", { className: "p-4 text-[13px] text-slate-400" }, "Chưa có kỳ nào.")
      : h("table", { className: T.table },
          h("thead", null, h("tr", { className: T.headRow }, ["Kỳ", "Ngày BC", "Nạp lúc", "Người nạp", "Hạn giải trình", "Khoá"].map((x) => h("th", { key: x, className: T.th() }, x)))),
          h("tbody", null, rows.map((k, i) => h("tr", { key: k.ky, className: T.row(i) },
            h("td", { className: T.td + " font-semibold" }, fmtKyLabel(k.ky)),
            h("td", { className: T.td }, fmtDate(k.ngay_bao_cao)),
            h("td", { className: T.td }, k.imported_at ? new Date(k.imported_at).toLocaleString("vi-VN") : "—"),
            h("td", { className: T.td }, k.imported_by || "—"),
            h("td", { className: T.td }, k.khoa ? fmtDate(k.han_giai_trinh)
              : h("input", { key: "han" + k.ky, type: "date", defaultValue: k.han_giai_trinh || "", className: UI.input + " w-40",
                onBlur: (e) => { if ((e.target.value || null) !== (k.han_giai_trinh || null)) upd(k.ky, { han_giai_trinh: e.target.value || null }); } })),
            h("td", { className: T.td }, h("div", { className: "flex items-center gap-3 text-[13px]" },
              k.khoa ? h(UI.Badge, { tone: "red" }, "Đã khoá") : h(UI.Badge, { tone: "green" }, "Đang mở"),
              h("button", { type: "button", onClick: () => khoa(k, !k.khoa), className: (k.khoa ? btn.secondary : btn.primary) + " whitespace-nowrap" }, k.khoa ? "Mở khoá" : "Khoá kỳ"),
              k.khoa_boi && h("span", { className: "text-[11px] text-slate-400" },
                (k.khoa ? "Khoá" : "Mở") + " bởi " + k.khoa_boi + (k.khoa_luc ? " lúc " + new Date(k.khoa_luc).toLocaleString("vi-VN") : "")))))))));
  }

  // ── 3. Gắn tên sale ↔ tài khoản ───────────────────────────────────
  function SaleMap({ nonce }) {
    const [st, setSt] = useState({ loading: true });
    const [edits, setEdits] = useState({});
    const [msg, setMsg] = useState(null);
    const load = () => api("list_sale_map").then((r) => setSt({ ...r, loading: false })).catch((e) => setSt({ loading: false, error: errorText(e.message) }));
    useEffect(() => { load(); }, [nonce]);
    if (st.loading) return h(UI.Panel, { title: "3. Phân quyền theo danh mục PS" }, h(UI.LoadingBlock, null));
    if (st.error) return h(UI.Panel, { title: "3. Phân quyền theo danh mục PS" }, h("div", { className: "p-4" }, h(UI.ErrorBox, null, st.error)));

    const byNv = new Map(st.rows.map((r) => [r.ten_nv, r]));
    const names = [...new Set([...st.ten_nv, ...st.rows.map((r) => r.ten_nv)])].sort((a, b) => a.localeCompare(b, "vi"));
    const val = (nv, k) => (edits[nv] && k in edits[nv] ? edits[nv][k] : (byNv.get(nv) || {})[k] || "");
    const setVal = (nv, k, v) => setEdits((e) => ({ ...e, [nv]: { ...(e[nv] || {}), [k]: v } }));
    const users = st.users.slice().sort((a, b) => (a.ho_va_ten || a.username).localeCompare(b.ho_va_ten || b.username, "vi"));
    const approvers = users.filter((u) => ["admin", "manager"].includes(String(u.role).toLowerCase()));
    const opt = (u) => h("option", { key: u.username, value: u.username }, (u.ho_va_ten || u.username) + " (" + u.username + " · " + u.role + ")");
    const nameOf = (un) => { const u = users.find((x) => x.username === un); return u ? (u.ho_va_ten || un) : un; };
    const auto = st.auto || {};
    const dirty = Object.keys(edits).length;
    const noPs = names.filter((n) => !auto[n]).length;
    const noAm = names.filter((n) => auto[n] && !auto[n].am.length && !auto[n].tu_gt).length;

    // Nhóm theo người giải trình: BU → Miền → Team (CH&CS · Miền Bắc · CHCS MB → CHCS 1 MN → CHCS 2 MN → CTTM & CTUT … → THNS & CSVT …).
    const BU_ORDER = { chcs: 1, cttm: 2, thnk: 3 };
    const MIEN_ORDER = { "Miền Bắc": 1, "Miền Trung": 2, "Miền Nam": 3 };
    const rank = (n) => {
      const a = auto[n];
      if (!a) return [9, 9, "", n];
      return [BU_ORDER[a.bu] || 8, MIEN_ORDER[a.area] || 8, a.team || "", n];
    };
    const cmp = (x, y) => { const a = rank(x), b = rank(y); for (let i = 0; i < 4; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };
    const sorted = names.slice().sort((x, y) => cmp(x, y) || x.localeCompare(y, "vi"));
    const groupKey = (n) => { const a = auto[n]; return a ? (a.bu_name || a.bu) + "|" + a.area + "|" + a.team : "~"; };
    const groupLabel = (n) => {
      const a = auto[n];
      if (!a) return { title: "Không có trong dm_ps", who: "Admin / manager giải trình" };
      const who = a.am.length ? "Area manager: " + a.am.map(nameOf).join(", ") : a.tu_gt ? "Sale tự giải trình" : "Chưa có người giải trình — admin / manager giải trình";
      return { title: [a.bu_name || a.bu, a.area, a.team].filter(Boolean).join(" · "), who };
    };
    const showDuyet = !!window.DEBT_CONFIG.PHE_DUYET;
    const save = async () => {
      setMsg(null);
      const rows = Object.keys(edits).map((nv) => ({ ten_nv: nv, username: val(nv, "username") || null, nguoi_duyet: val(nv, "nguoi_duyet") || null, ghi_chu: val(nv, "ghi_chu") || null }));
      try { await api("save_sale_map", { rows }); setEdits({}); D.invalidate(); await load(); setMsg({ ok: true, text: "Đã lưu " + rows.length + " dòng" }); }
      catch (e) { setMsg({ ok: false, text: errorText(e.message) }); }
    };
    const list = (arr, empty, tone) => arr && arr.length
      ? h("div", { className: "flex flex-wrap gap-1" }, arr.map((un) => h(UI.Badge, { key: un, tone: tone, title: un }, nameOf(un))))
      : h("span", { className: "text-[12px] " + (empty.warn ? "text-red-600" : "text-slate-400") }, empty.text);

    return h(UI.Panel, {
      title: "3. Phân quyền theo danh mục PS (shared.dm_ps)",
      subtitle: names.length + " tên NV trong file kế toán · tự gắn theo dm_ps.ten_ps · " + noPs + " tên không có trong dm_ps · " + noAm + " tên chưa có người giải trình (admin/manager làm thay)",
      right: h("button", { type: "button", disabled: !dirty, onClick: save, className: btn.primary }, "Lưu" + (dirty ? " (" + dirty + ")" : "")),
    },
      msg && h("div", { className: "px-4 pt-3" }, msg.ok ? h("span", { className: "text-[13px] text-green-700" }, msg.text) : h(UI.ErrorBox, null, msg.text)),
      h("div", { className: "px-4 pt-3 text-[12px] text-slate-500" },
        "Sale xem KH của mình qua tài khoản có users.scope (hoặc username) = dm_ps.ps. Người giải trình: area manager cùng BU + miền (miền có nhiều team thì theo team); PS không có area manager thì sale tự giải trình; admin và manager giải trình được tất cả. ",
        "Muốn đổi: sửa dm_ps / shared.users. Cột \"Gắn tay\" chỉ dùng cho tên không có trong dm_ps (admin vẫn giải trình thay được)."),
      h("div", { className: "overflow-x-auto" }, h("table", { className: T.table },
        h("thead", null, h("tr", { className: T.headRow },
          ["Tên NV (file kế toán)", "Tài khoản sale", "Người giải trình", "Gắn tay tài khoản xem", ...(showDuyet ? ["Người duyệt riêng"] : []), "Ghi chú"].map((x) => h("th", { key: x, className: T.th() }, x)))),
        h("tbody", null, sorted.flatMap((n, i) => {
          const a = auto[n];
          const out = [];
          if (i === 0 || groupKey(sorted[i - 1]) !== groupKey(n)) {
            const g = groupLabel(n);
            out.push(h("tr", { key: "g" + groupKey(n), className: "border-t border-slate-200 bg-blue-50" },
              h("td", { colSpan: showDuyet ? 6 : 5, className: "px-3 py-1.5 text-[12px]" },
                h("b", { className: "text-slate-800" }, g.title), h("span", { className: "ml-2 text-slate-500" }, "— " + g.who))));
          }
          const who = a && a.am.length ? list(a.am, { text: "" }, "blue")
            : a && a.tu_gt ? h(UI.Badge, { tone: "green" }, "Tự giải trình")
            : h("span", { className: "text-[12px] text-red-600" }, "Admin / manager");
          out.push(h("tr", { key: n, className: T.row(i) + (edits[n] ? " !bg-amber-50" : "") },
            h("td", { className: T.td + " whitespace-nowrap pl-6 font-medium" }, n,
              a && !a.sale.length && h("span", { className: "ml-1 text-[11px] text-slate-400" }, "(chưa có tài khoản)"),
              !st.ten_nv.includes(n) && h("span", { className: "ml-1 text-[11px] text-slate-400" }, "(không có trong kỳ mới nhất)")),
            h("td", { className: T.td }, list(a && a.sale, { text: "—" }, "grey")),
            h("td", { className: T.td }, who),
            h("td", { className: T.td }, h("select", { value: val(n, "username"), onChange: (e) => setVal(n, "username", e.target.value), className: UI.input + " min-w-[200px]" },
              h("option", { value: "" }, "—"), users.map(opt))),
            showDuyet && h("td", { className: T.td }, h("select", { value: val(n, "nguoi_duyet"), onChange: (e) => setVal(n, "nguoi_duyet", e.target.value), className: UI.input + " min-w-[200px]" },
              h("option", { value: "" }, "— admin / manager —"), [...approvers, ...users.filter((u) => !approvers.includes(u) && String(u.role).toLowerCase() !== "ps")].map(opt))),
            h("td", { className: T.td }, h("input", { value: val(n, "ghi_chu"), onChange: (e) => setVal(n, "ghi_chu", e.target.value), className: UI.input + " min-w-[140px]" }))));
          return out;
        })))));
  }

  function QuanTri({ user }) {
    const [nonce, setNonce] = useState(0);
    if (user.role !== "admin") return h(UI.Empty, null, "Chỉ admin được vào màn này.");
    return h("div", { className: "flex flex-col gap-4" },
      window.DEBT_CONFIG.DEMO && h("div", { className: "flex items-center gap-2 text-[12px] text-slate-500" },
        "Chế độ demo: dữ liệu nằm trong trình duyệt này.",
        h("button", { type: "button", className: btn.link, onClick: async () => { await window.DEBT_MOCK.reset(); D.invalidate(); setNonce((n) => n + 1); } }, "Xoá dữ liệu demo")),
      h(NapFile, { onDone: () => setNonce((n) => n + 1) }),
      h(KyBaoCao, { key: "ky" + nonce, nonce }),
      h(SaleMap, { nonce }));
  }

  R.register("/quan-tri", QuanTri);
})();
