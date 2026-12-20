// 실행: node --env-file=../.env.test supabase/rls-check.mjs   (Node 20.6+, 의존성 없음, fetch만 사용)
// .env.test(git 제외) 항목: SUPABASE_URL, ANON_KEY, MEMBER_EMAIL, MEMBER_PASSWORD, OUTSIDER_EMAIL, OUTSIDER_PASSWORD
const { SUPABASE_URL: U, ANON_KEY: K, MEMBER_EMAIL, MEMBER_PASSWORD, OUTSIDER_EMAIL, OUTSIDER_PASSWORD } = process.env;

async function login(email, password) {
  const r = await fetch(`${U}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: K, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`로그인 실패 ${email}: ${JSON.stringify(j)}`);
  return j.access_token;
}
const call = (token, path, method = 'GET', body) => fetch(`${U}/rest/v1/${path}`, {
  method, headers: { apikey: K, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: body && JSON.stringify(body),
});

let fail = 0;
const check = (name, ok) => { console.log(ok ? 'OK  ' : 'FAIL', name); if (!ok) fail++; };

const member = await login(MEMBER_EMAIL, MEMBER_PASSWORD);
const outsider = await login(OUTSIDER_EMAIL, OUTSIDER_PASSWORD);

let r = await call(outsider, 'shoots?select=id');
check('비멤버 shoots select = 0행', r.ok && (await r.json()).length === 0);

r = await call(outsider, 'rpc/set_stage', 'POST', {
  p_shoot: '00000000-0000-0000-0000-000000000000', p_to: '촬영 중', p_actor: OUTSIDER_EMAIL, p_reason: 'x', p_message: null });
check('비멤버 set_stage = 오류', !r.ok);

r = await call(member, 'shoots?select=id');
check('멤버 shoots select 성공', r.ok);

r = await call(member, 'members', 'POST', { email: 'rls-check@example.com', name: 'x', is_admin: false });
check('멤버(비관리자)의 members insert = 오류', !r.ok);

process.exit(fail ? 1 : 0);
