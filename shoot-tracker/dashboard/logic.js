// 대시보드 순수 로직. 브라우저(window.ShootLogic)와 Node(module.exports) 양쪽에서 쓴다.
// 입력은 Supabase DB 행(snake_case)이다. 단계 목록은 apps-script/rules.js와 같아야 한다.
const STAGES = ['촬영 대기', '셀렉본 발송 대기', '고객 셀렉본 수신 대기', '리터칭 대기', '리터칭 진행 중', '완성본 발송'];
// 화면에 보이는 단계 이름. DB 값은 그대로 두고 표시만 바꾼다.
const STAGE_LABELS = { '완성본 발송': '완성본 발송 완료' };
const stageLabel = (s) => STAGE_LABELS[s] || s;
const DAY_MS = 24 * 60 * 60 * 1000;

const FINAL_KEEP_DAYS = 14; // 완성본 발송 완료 칸에 보여 주는 기간(2주)

// 단계별 묶기. 취소만 done으로 따로 모은다. 완성본 발송 후 14일이 지난 건은 목록에서 뺀다(DB에는 남는다).
// 각 칸은 촬영일(first_start)이 이른 것부터. 촬영일이 없는 건은 맨 아래.
function groupByStage(shoots, now = new Date()) {
  const out = {};
  for (const s of STAGES) out[s] = [];
  out.done = [];
  for (const shoot of shoots) {
    if (shoot.stage === '취소') out.done.push(shoot);
    else if (shoot.stage === '완성본 발송' && now - new Date(shoot.stage_changed_at) > FINAL_KEEP_DAYS * DAY_MS) continue;
    else if (out[shoot.stage]) out[shoot.stage].push(shoot);
  }
  const t = (x) => (x.first_start ? new Date(x.first_start).getTime() : Infinity);
  for (const k in out) out[k].sort((a, b) => (t(a) === t(b) ? 0 : t(a) < t(b) ? -1 : 1));
  return out;
}

// 세부 단계 진행도. done_at이 있으면 완료다.
function progress(substeps) {
  const done = substeps.filter((s) => s.done_at != null).length;
  return { done, total: substeps.length };
}

// 단계 기준일을 넘긴 날수. 기준이 없거나 안 넘었으면 null.
function overdueDays(shoot, overdueSettings, now) {
  const threshold = overdueSettings && overdueSettings[shoot.stage];
  if (threshold == null) return null;
  const elapsed = Math.floor((now - new Date(shoot.stage_changed_at)) / DAY_MS);
  const over = elapsed - threshold;
  return over > 0 ? over : null;
}

// 나에게 배정된 미완료 세부 단계가 있는 촬영 건.
function mine(shoots, substeps, email) {
  const ids = new Set(
    substeps.filter((s) => s.assignee_email === email && s.done_at == null).map((s) => s.shoot_id)
  );
  return shoots.filter((s) => ids.has(s.id));
}

// 확인 항목(결제 등)이 체크됐는지. 행이 없으면 아직 안 한 것이다.
function isChecked(checks, shootId, kind) {
  return checks.some((c) => c.shoot_id === shootId && c.kind === kind && c.done);
}

// 취소 건을 뺀 촬영 중 해당 확인 항목이 체크 안 된 건수.
function uncheckedCount(shoots, checks, kind) {
  return shoots.filter((s) => s.stage !== '취소' && !isChecked(checks, s.id, kind)).length;
}

const api = { STAGES, stageLabel, isChecked, uncheckedCount, groupByStage, progress, overdueDays, mine };
if (typeof module !== 'undefined') module.exports = api;
else window.ShootLogic = api;
