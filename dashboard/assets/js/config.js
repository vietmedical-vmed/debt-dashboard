// Cấu hình endpoint. Cùng Supabase project với sale-target/order/kpi/ccdc
// nên tài khoản shared.users dùng chung, token do debt-login phát ra.
window.DEBT_CONFIG = {
  SUPABASE_URL: "https://nrfxymnfmjhbsgpipvkb.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_JM8qzaZsyxom_gWgt5vnuA_ww2H0q9r",
  FN_LOGIN_NAME: "debt-login",
  FN_API_NAME:   "debt-api",
  TOKEN_STORAGE_KEY: "debt.token.v1",
  USER_STORAGE_KEY:  "debt.user.v1",

  // Chế độ demo: mở trang với ?demo=1 → không gọi Supabase, dữ liệu lưu trong trình duyệt (IndexedDB).
  DEMO: new URLSearchParams(location.search).has("demo"),

  // Nhóm nợ quá hạn trên mức an toàn (chỉ số báo cáo "A2–A4", không đổi theo kỳ).
  NHOM_TREN_AT: ["A2", "A3", "A4"],
  // Nhóm nợ bắt buộc giải trình: A2–A4; từ kỳ A1_BAT_BUOC_TU (yyyy-mm) bắt buộc cả A1.
  // Đổi phải đổi cả A1_BAT_BUOC_TU trong debt-api.
  NHOM_GIAI_TRINH: ["A2", "A3", "A4"],
  A1_BAT_BUOC_TU: "2026-11",

  // Luồng phê duyệt: tạm tắt — chỉ còn "Chưa / Đã giải trình". Bật lại phải đổi cả PHE_DUYET trong debt-api.
  PHE_DUYET: false,

};
