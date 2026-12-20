-- Supabase 설정: Authentication → Sign In / Providers에서 이메일 확인(Confirm email) 켜기, 공개 가입은 꺼도 됨.
-- 촬영 워크플로우 스키마. Supabase SQL Editor에서 실행한다(여러 번 실행해도 안전하지 않음: 새 프로젝트용).
-- Apps Script는 service_role 키로, 대시보드는 로그인한 멤버(authenticated)로 접근한다.

create table members (
  email    text primary key,
  name     text not null default '',
  is_admin boolean not null default false
);

create table shoots (
  id               uuid primary key default gen_random_uuid(),
  group_key        text unique not null,
  tag              text,
  title            text not null default '',
  client_emails    text[] not null default '{}',
  stage            text not null default '촬영 대기'
    check (stage in ('촬영 대기','촬영 중','셀렉본 발송 대기','고객 셀렉본 수신 대기','리터칭 대기','리터칭 진행 중','완성본 발송','취소')),
  stage_changed_at timestamptz not null default now(),
  first_start      timestamptz,
  last_end         timestamptz,
  has_extra_event  boolean not null default false,
  missing_email    boolean not null default false,
  raw_folder       text                  -- 원본 폴더 절대 경로(맥 프로그램이 쓰는 값, set_raw_folder로만 바뀜)
);

create table shoot_events (
  calendar_event_id text primary key,
  shoot_id          uuid not null references shoots(id),
  start_at          timestamptz,
  end_at            timestamptz,
  cancelled         boolean not null default false
);

create table threads (
  gmail_thread_id text primary key,
  shoot_id        uuid not null references shoots(id)
);

create table messages (
  gmail_message_id text primary key,
  gmail_thread_id  text not null,
  shoot_id         uuid references shoots(id),
  direction        text not null check (direction in ('in','out')),
  from_addr        text,
  subject          text,
  sent_at          timestamptz,
  summary          text,
  todo             text,
  decision_reason  text,
  decision         jsonb,              -- decideMessage 결과(재시도 때 Claude를 다시 부르지 않으려고 저장)
  attempts         int not null default 0
);
create index on messages(gmail_thread_id);

create table review_queue (
  id                  bigserial primary key,
  gmail_message_id    text,
  shoot_id            uuid references shoots(id),
  kind                text not null check (kind in ('which_shoot','stage','revision','no_shoot','claude_error')),
  candidate_shoot_ids uuid[] not null default '{}',
  proposed_stage      text,
  reason              text,
  created_at          timestamptz not null default now(),
  resolved_by         text,
  resolved_at         timestamptz
);
-- 같은 메일의 같은 종류 미해결 항목은 하나만(Apps Script 재시도 중복 방지)
create unique index review_queue_open_uq on review_queue (gmail_message_id, kind) where resolved_at is null;

create table substep_templates (
  id       serial primary key,
  stage    text not null,
  position int not null,
  name     text not null
);

create table substeps (
  id             bigserial primary key,
  shoot_id       uuid not null references shoots(id),
  template_id    int references substep_templates(id),
  name           text not null,
  position       int not null,
  assignee_email text,
  done_by        text,
  done_at        timestamptz,
  unique (shoot_id, template_id)
);

create table check_kinds (
  kind  text primary key,
  label text not null,
  rule  jsonb
);

create table checks (
  id                bigserial primary key,
  shoot_id          uuid not null references shoots(id),
  kind              text not null references check_kinds(kind),
  done              boolean not null default false,
  done_by           text,
  done_at           timestamptz,
  source_message_id text,
  unique (shoot_id, kind)
);

create table activity_log (
  id       bigserial primary key,
  shoot_id uuid references shoots(id),
  actor    text not null,            -- 이메일 또는 'auto'
  action   text not null,            -- stage | link | undo | raw_folder | select_copy
  detail   jsonb not null default '{}',
  at       timestamptz not null default now()
);

create table settings (
  key   text primary key,
  value jsonb not null
);

-- ---------- 보안 헬퍼 ----------
create function is_member() returns boolean
language sql stable security definer set search_path = public as $$
  -- 이메일 확인이 끝난 계정만(남이 멤버 주소로 가입해도 통과 못 함)
  select exists (select 1 from members m join auth.users u on lower(u.email) = lower(m.email)
                 where lower(m.email) = lower(coalesce(auth.jwt()->>'email',''))
                   and u.email_confirmed_at is not null);
$$;

create function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select is_member() and exists (select 1 from members
                 where lower(email) = lower(coalesce(auth.jwt()->>'email','')) and is_admin);
$$;

-- 호출자 확인. service_role이면 p_actor 그대로('auto' 포함), 아니면 멤버 본인 이메일만 허용.
create function _check_caller(p_actor text) returns text
language plpgsql stable security definer set search_path = public as $$
declare v_email text := lower(coalesce(auth.jwt()->>'email',''));
begin
  if coalesce(auth.jwt()->>'role','') = 'service_role' then
    return p_actor;
  end if;
  if p_actor = 'auto' or not is_member() or lower(p_actor) <> v_email then
    raise exception 'not allowed';
  end if;
  return v_email;
end $$;

-- p_actor 없는 RPC용: service_role이면 'auto', 멤버면 본인 이메일.
create function _caller() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.jwt()->>'role','') = 'service_role' then return 'auto'; end if;
  if not is_member() then raise exception 'not allowed'; end if;
  return lower(auth.jwt()->>'email');
end $$;

-- ---------- RPC ----------
create function set_stage(p_shoot uuid, p_to text, p_actor text, p_reason text, p_message text)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _check_caller(p_actor); v_from text;
  v_order text[] := array['촬영 대기','촬영 중','셀렉본 발송 대기','고객 셀렉본 수신 대기','리터칭 대기','리터칭 진행 중','완성본 발송'];
begin
  select stage into v_from from shoots where id = p_shoot for update;
  if not found then raise exception 'shoot not found'; end if;
  if v_from = p_to then return; end if;  -- 중복 실행 방지(기록·세부 단계 모두 건너뜀)
  -- 자동 이동은 앞으로만(재시도로 옛 결정이 다시 와도 뒤로 가지 않게). 취소된 건은 그대로,
  -- 자동 취소(캘린더·옮겨진 일정)는 완성본 발송 전까지만. 해당하지 않으면 기록 없이 건너뛴다.
  if v_actor = 'auto' then
    if v_from = '취소' then return; end if;
    if p_to = '취소' then
      if v_from = '완성본 발송' then return; end if;
    elsif coalesce(array_position(v_order, p_to), 0) <= array_position(v_order, v_from) then
      return;
    end if;
  end if;
  update shoots set stage = p_to, stage_changed_at = now() where id = p_shoot;
  insert into substeps (shoot_id, template_id, name, position)
    select p_shoot, t.id, t.name, t.position from substep_templates t where t.stage = p_to
    on conflict (shoot_id, template_id) do nothing;
  insert into activity_log (shoot_id, actor, action, detail)
    values (p_shoot, v_actor, 'stage',
            jsonb_build_object('from', v_from, 'to', p_to, 'message', p_message, 'reason', p_reason));
end $$;

create function link_thread(p_thread text, p_shoot uuid, p_actor text, p_message text)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _check_caller(p_actor); v_prev uuid;
begin
  select shoot_id into v_prev from threads where gmail_thread_id = p_thread;
  insert into threads (gmail_thread_id, shoot_id) values (p_thread, p_shoot)
    on conflict (gmail_thread_id) do update set shoot_id = excluded.shoot_id;
  update messages set shoot_id = p_shoot where gmail_thread_id = p_thread;
  insert into activity_log (shoot_id, actor, action, detail)
    values (p_shoot, v_actor, 'link', jsonb_build_object('thread', p_thread, 'message', p_message, 'prev_shoot', v_prev));
end $$;

create function undo_activity(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _caller(); a activity_log;
begin
  select * into a from activity_log where id = p_id for update;
  if not found then raise exception 'activity not found'; end if;
  if exists (select 1 from activity_log where action = 'undo' and (detail->>'undone')::bigint = p_id) then
    raise exception 'already undone';
  end if;
  if a.action = 'stage' then
    if (select stage from shoots where id = a.shoot_id) is distinct from a.detail->>'to' then
      raise exception 'stage changed since; cannot undo';
    end if;
    update shoots set stage = a.detail->>'from', stage_changed_at = now() where id = a.shoot_id;
  elsif a.action = 'link' then
    if (select shoot_id from threads where gmail_thread_id = a.detail->>'thread') is distinct from a.shoot_id then
      raise exception 'link changed since; cannot undo';
    end if;
    if a.detail->>'prev_shoot' is null then
      delete from threads where gmail_thread_id = a.detail->>'thread';
    else
      update threads set shoot_id = (a.detail->>'prev_shoot')::uuid where gmail_thread_id = a.detail->>'thread';
    end if;
    update messages set shoot_id = (a.detail->>'prev_shoot')::uuid where gmail_thread_id = a.detail->>'thread';
    insert into review_queue (gmail_message_id, kind, candidate_shoot_ids, reason)
      values (a.detail->>'message', 'which_shoot', array[a.shoot_id], '연결 되돌림')
      on conflict do nothing;
  else
    raise exception 'cannot undo %', a.action;
  end if;
  insert into activity_log (shoot_id, actor, action, detail)
    values (a.shoot_id, v_actor, 'undo', jsonb_build_object('undone', p_id, 'from', a.detail->'from', 'to', a.detail->'to'));
end $$;

create function resolve_review(p_id bigint, p_shoot uuid, p_stage text)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _caller(); r review_queue; m messages; v_addr text;
begin
  select * into r from review_queue where id = p_id for update;
  if not found then raise exception 'review not found'; end if;
  if r.resolved_at is not null then raise exception 'already resolved'; end if;
  select * into m from messages where gmail_message_id = r.gmail_message_id;
  if p_shoot is not null and not found then raise exception 'message not found'; end if;
  if p_shoot is not null then
    perform link_thread(m.gmail_thread_id, p_shoot, v_actor, m.gmail_message_id);
    -- from_addr가 "이름 <주소>" 형태여도 주소만 뽑는다
    v_addr := lower(coalesce(substring(m.from_addr from '<([^>]+)>'), m.from_addr));
    if m.direction = 'in' and v_addr is not null then
      update shoots set client_emails = client_emails || v_addr
        where id = p_shoot and not (v_addr = any (client_emails));
    end if;
  end if;
  if p_stage is not null then
    perform set_stage(coalesce(p_shoot, r.shoot_id), p_stage, v_actor, 'review', r.gmail_message_id);
  end if;
  update review_queue set resolved_by = v_actor, resolved_at = now() where id = p_id;
end $$;

-- Apps Script 전용: 같은 메일·같은 종류의 미해결 항목이 있으면 조용히 건너뛴다(재시도 중복 방지).
create function add_review(p_message text, p_shoot uuid, p_kind text, p_candidates uuid[], p_proposed text, p_reason text)
returns void language sql security definer set search_path = public as $$
  insert into review_queue (gmail_message_id, shoot_id, kind, candidate_shoot_ids, proposed_stage, reason)
    values (p_message, p_shoot, p_kind, coalesce(p_candidates, '{}'), p_proposed, p_reason)
    on conflict do nothing;
$$;
revoke execute on function add_review(text,uuid,text,uuid[],text,text) from public, anon, authenticated;
grant execute on function add_review(text,uuid,text,uuid[],text,text) to service_role;

revoke execute on function is_member(), is_admin(), _check_caller(text), _caller(),
  set_stage(uuid,text,text,text,text), link_thread(text,uuid,text,text),
  undo_activity(bigint), resolve_review(bigint,uuid,text) from public, anon;
grant execute on function is_member(), is_admin(), _check_caller(text), _caller(),
  set_stage(uuid,text,text,text,text), link_thread(text,uuid,text,text),
  undo_activity(bigint), resolve_review(bigint,uuid,text) to authenticated, service_role;

-- 맥 프로그램용: 촬영 건의 원본 폴더 경로 저장, 셀렉 복사 결과 기록.
-- (이 두 action은 undo_activity 대상이 아니다.)
create function set_raw_folder(p_shoot uuid, p_path text)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _caller(); v_from text;
begin
  if p_path is null or left(p_path, 1) <> '/' or length(p_path) > 1000 then
    raise exception 'invalid path';
  end if;
  select raw_folder into v_from from shoots where id = p_shoot for update;
  if not found then raise exception 'shoot not found'; end if;
  if v_from is not distinct from p_path then return; end if;
  update shoots set raw_folder = p_path where id = p_shoot;
  insert into activity_log (shoot_id, actor, action, detail)
    values (p_shoot, v_actor, 'raw_folder', jsonb_build_object('from', v_from, 'to', p_path));
end $$;

create function log_select_copy(p_shoot uuid, p_result jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_actor text := _caller();
begin
  if jsonb_typeof(p_result) is distinct from 'object' then raise exception 'invalid result'; end if;
  if length(p_result::text) > 100000 then raise exception 'result too large'; end if;
  if not exists (select 1 from shoots where id = p_shoot) then raise exception 'shoot not found'; end if;
  insert into activity_log (shoot_id, actor, action, detail) values (p_shoot, v_actor, 'select_copy', p_result);
end $$;
revoke execute on function set_raw_folder(uuid,text), log_select_copy(uuid,jsonb) from public, anon;
grant execute on function set_raw_folder(uuid,text), log_select_copy(uuid,jsonb) to authenticated, service_role;

-- ---------- 입력자 위조 방지 트리거(substeps, checks) ----------
-- 대시보드가 직접 쓰는 테이블. 멤버는 done_by/done_at을 못 정하고, 체크 변경은 activity_log에 남는다.
create function _stamp_done() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_done boolean; v_was boolean := false; v_email text; v_name text;
begin
  if coalesce(auth.jwt()->>'role','') = 'service_role' then return new; end if;
  v_email := lower(auth.jwt()->>'email');
  if tg_table_name = 'substeps' then
    v_done := new.done_at is not null or new.done_by is not null;
    if tg_op = 'UPDATE' then v_was := old.done_at is not null or old.done_by is not null; end if;
    v_name := new.name;
  else
    v_done := new.done;
    if tg_op = 'UPDATE' then v_was := old.done; end if;
    v_name := new.kind;
  end if;
  if v_done and v_was then
    new.done_by := old.done_by; new.done_at := old.done_at;  -- 이미 체크됨: 기록 유지
  elsif v_done then
    new.done_by := v_email; new.done_at := now();
  else
    new.done_by := null; new.done_at := null;
  end if;
  if v_done is distinct from v_was then
    insert into activity_log (shoot_id, actor, action, detail)
      values (new.shoot_id, v_email, case tg_table_name when 'substeps' then 'substep' else 'check' end,
              jsonb_build_object('name', v_name, 'done', v_done));
  end if;
  return new;
end $$;
revoke execute on function _stamp_done() from public, anon, authenticated;
create trigger substeps_stamp before insert or update on substeps for each row execute function _stamp_done();
create trigger checks_stamp  before insert or update on checks  for each row execute function _stamp_done();

-- ---------- 권한 + RLS ----------
-- Supabase 기본 권한을 모두 걷어내고 필요한 것만 준다.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
grant select on all tables in schema public to authenticated;
-- 대시보드가 직접 쓰는 테이블만 쓰기 허용. 나머지는 RPC(security definer)로만 바뀐다.
grant insert, update on substeps, checks, substep_templates, settings, members to authenticated;
grant delete on substep_templates, members to authenticated;   -- members는 RLS가 관리자만 허용

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy member_select on %I for select to authenticated using (is_member())', t);
  end loop;
  foreach t in array array['substeps','checks','substep_templates','settings'] loop
    execute format('create policy member_insert on %I for insert to authenticated with check (is_member())', t);
    execute format('create policy member_update on %I for update to authenticated using (is_member()) with check (is_member())', t);
  end loop;
end $$;
create policy member_delete on substep_templates for delete to authenticated using (is_member());

create policy admin_insert  on members for insert to authenticated with check (is_admin());
create policy admin_update  on members for update to authenticated using (is_admin()) with check (is_admin());
create policy admin_delete  on members for delete to authenticated using (is_admin());

-- ---------- 실시간 ----------
-- 대시보드가 postgres_changes를 받으려면 테이블이 supabase_realtime publication에 있어야 한다
-- (Supabase 프로젝트에는 이 publication이 기본으로 있다). 로그인한 클라이언트에는 RLS가 그대로 적용된다.
alter publication supabase_realtime add table shoots, substeps, review_queue, checks, activity_log;
