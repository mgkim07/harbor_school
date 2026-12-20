// 메일 1통 → Decision. 순수 함수. rules.js·claude.js의 전역 이름을 쓴다.
const KIND_STAGE = { select: '고객 셀렉본 수신 대기', final: '완성본 발송' };

function bareAddress(a) {
  const m = String(a || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(a || '')).trim().toLowerCase();
}

function decideMessage(msg, ctx) {
  let shoot = null;
  let linkThread = false;
  const out = (o) => ({ shootId: shoot ? shoot.id : null, linkThread, toStage: null, review: null, ignore: false, reason: '', ...o });
  const review = (kind, candidateShootIds, proposedStage, reason) =>
    out({ review: { kind, candidateShootIds, proposedStage, reason }, reason });
  const slim = (s) => ({ id: s.id, title: s.title, tag: s.tag, firstStart: s.firstStart });
  const m = { subject: msg.subject, bodyPreview: msg.bodyPreview, attachmentNames: msg.attachmentNames, date: msg.date, from: msg.from, to: msg.to };
  let candidateIds = [];

  try {
    // 1. 어느 촬영 건인지
    if (ctx.threadShootId) {
      shoot = ctx.activeShoots.find((s) => s.id === ctx.threadShootId) || null;
      if (!shoot) return out({ shootId: ctx.threadShootId, reason: '스레드의 촬영 건이 활성 목록에 없음' });
    } else {
      if (isObviousNoise(msg)) return out({ ignore: true, reason: '자동 발송 메일' });
      const theirs = (msg.direction === 'in' ? [msg.from] : msg.to || []).map(bareAddress);
      const cands = ctx.activeShoots.filter((s) => s.clientEmails.some((e) => theirs.includes(String(e).toLowerCase())));
      candidateIds = cands.map((s) => s.id);
      if (cands.length === 1) {
        shoot = cands[0];
      } else {
        const pool = cands.length ? cands : ctx.activeShoots;
        const r = ctx.ask('which_shoot', { msg: m, shoots: pool.map(slim) }, [...pool.map((s) => s.id), 'none']);
        // 말머리를 단 보낸 메일은 촬영 건을 못 찾아도 버리지 않고, 제안 단계와 함께 확인 필요로 올린다.
        const pref = msg.direction === 'out' ? outgoingPrefixStage(msg.subject) : null;
        if (r.answer === 'none') {
          if (cands.length) return review('which_shoot', candidateIds, pref, r.reason);
          return pref ? review('no_shoot', [], pref, '말머리 메일인데 촬영 건을 못 찾음: ' + r.reason) : out({ ignore: true, reason: r.reason });
        }
        if (r.confidence < ctx.threshold) {
          return review(cands.length ? 'which_shoot' : 'no_shoot', candidateIds, pref, r.reason);
        }
        shoot = pool.find((s) => s.id === r.answer);
        if (!shoot) throw new ClaudeError('후보에 없는 촬영 ID');
      }
      linkThread = true;
    }

    // 2. 단계
    const ids = [shoot.id];
    const cur = shoot.stage;
    if (cur === CANCELLED) return out({ reason: '취소된 건은 자동으로 바꾸지 않음' });
    const advance = (to, reason) => (isForward(cur, to) ? out({ toStage: to, reason }) : out({ reason: '앞으로 가는 단계가 아님' }));
    const askStage = (kind, allowed) => ctx.ask(kind, { msg: m, shoot: slim(shoot) }, allowed);

    if (msg.direction === 'out') {
      const pref = outgoingPrefixStage(msg.subject);
      if (pref) return advance(pref, '말머리');
      if (!hasDriveLink(msg.bodyPreview)) return out({ reason: '단계 신호 없음' });
      const r = askStage('outgoing_kind', ['select', 'final', 'other']);
      const to = KIND_STAGE[r.answer] || null;
      if (!to || !isForward(cur, to)) return out({ reason: r.reason });
      return r.confidence < ctx.threshold ? review('stage', ids, to, r.reason) : out({ toStage: to, reason: r.reason });
    }

    if (cur !== '고객 셀렉본 수신 대기') {
      // 셀렉본을 보내기 전의 압축파일은 자동으로 넘기지 않고 사람이 보게 한다(고른 사진이 묻히지 않게).
      if (hasZip(msg.attachmentNames) && isForward(cur, '리터칭 대기')) {
        return review('stage', ids, '리터칭 대기', '셀렉본 수신 대기 전 단계에서 압축파일 회신');
      }
      return out({ reason: '셀렉본 수신 대기 단계가 아님' });
    }
    if (hasZip(msg.attachmentNames)) return advance('리터칭 대기', '고객 압축파일');
    const r = askStage('client_reply', ['picks', 'revision', 'other']);
    if (r.answer === 'revision') return review('revision', ids, null, r.reason);
    if (r.answer !== 'picks') return out({ reason: r.reason });
    return r.confidence < ctx.threshold ? review('stage', ids, '리터칭 대기', r.reason) : advance('리터칭 대기', r.reason);
  } catch (e) {
    if (!(e instanceof ClaudeError)) throw e;
    return review('claude_error', [], null, e.message);
  }
}

if (typeof module !== 'undefined') module.exports = { decideMessage };
