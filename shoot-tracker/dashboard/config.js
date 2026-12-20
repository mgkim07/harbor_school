// 공개값만 넣는다. anon key는 브라우저에 노출돼도 되는 키다(접근은 RLS가 막는다).
// service_role 키는 절대 여기에 넣지 않는다(Apps Script의 Script Properties에만 둔다).
window.SHOOT_CONFIG = { SUPABASE_URL: 'https://pofnoqpmanlvinxwfdmb.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_ZTB6xycmKwGYeVYVU5oiPQ_c3CzerIz' };
