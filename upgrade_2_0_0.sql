-- KALYTRON Learning 2.0.0 — upgrade from the Free 1.0 schema
-- Run once in Supabase SQL Editor on the existing kalytron-learning-free project.

begin;

-- 1) Account moderation metadata (actual Auth ban/delete is performed only by the Worker service role).
alter table public.profiles add column if not exists account_status text not null default 'active';
alter table public.profiles add column if not exists moderation_reason text;
alter table public.profiles add column if not exists moderated_at timestamptz;
alter table public.profiles add column if not exists moderation_expires_at timestamptz;
alter table public.profiles drop constraint if exists profiles_account_status_check;
alter table public.profiles add constraint profiles_account_status_check
  check (account_status in ('active','suspended','banned'));

-- A suspended account automatically regains access after its configured expiry.
create or replace function public.refresh_my_account_status()
returns text language plpgsql security definer set search_path=public as $$
declare v_status text; v_expiry timestamptz;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select account_status,moderation_expires_at into v_status,v_expiry from public.profiles where id=auth.uid() for update;
  if v_status='suspended' and v_expiry is not null and v_expiry<=now() then
    update public.profiles set account_status='active',moderation_reason=null,moderated_at=null,moderation_expires_at=null,updated_at=now() where id=auth.uid();
    v_status:='active';
  end if;
  return coalesce(v_status,'active');
end; $$;
revoke execute on function public.refresh_my_account_status() from public, anon;
grant execute on function public.refresh_my_account_status() to authenticated;

-- Any non-active account loses role-derived permissions, course access and LiveKit entry.
create or replace function public.current_role()
returns text language sql stable security definer set search_path=public as $$
  select role from public.profiles where id=auth.uid() and account_status='active'
$$;
create or replace function public.can_access_course(p_course_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists (select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active')
  and exists (select 1 from public.courses c where c.id=p_course_id and (
    (c.teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner() or
    exists(select 1 from public.enrollments e where e.course_id=c.id and e.student_id=auth.uid() and e.status in ('active','completed'))
  ))
$$;
create or replace function public.can_access_live_session(p_session_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active')
  and exists(select 1 from public.live_sessions s join public.courses c on c.id=s.course_id
    where s.id=p_session_id and s.status <> 'cancelled' and (
      public.is_admin_or_owner() or (public.current_role()='teacher' and (s.teacher_id=auth.uid() or c.teacher_id=auth.uid())) or
      exists(select 1 from public.enrollments e where e.course_id=c.id and e.student_id=auth.uid() and e.status in ('active','completed'))
    ))
$$;
revoke execute on function public.current_role() from public, anon;
revoke execute on function public.can_access_course(uuid) from public, anon;
revoke execute on function public.can_access_live_session(uuid) from public, anon;
grant execute on function public.current_role() to authenticated;
grant execute on function public.can_access_course(uuid) to authenticated;
grant execute on function public.can_access_live_session(uuid) to authenticated;

create table if not exists public.moderation_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  target_user_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('suspend','ban','unban','delete')),
  reason text not null,
  duration_hours integer,
  target_label text,
  target_email text,
  created_at timestamptz not null default now()
);
alter table public.moderation_logs add column if not exists target_label text;
alter table public.moderation_logs add column if not exists target_email text;
alter table public.moderation_logs enable row level security;
drop policy if exists moderation_logs_owner_read on public.moderation_logs;
create policy moderation_logs_owner_read on public.moderation_logs for select to authenticated using (public.is_owner());
revoke all on public.moderation_logs from anon, authenticated;
grant select on public.moderation_logs to authenticated;

-- Repair governance review: rejecting a request must never require privilege elevation on the target.
create or replace function public.review_role_request(p_request_id uuid, p_decision text, p_reason text default '')
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.role_requests%rowtype; v_old_role text; v_actor_role text;
begin
  v_actor_role := public.current_role();
  if auth.uid() is null or v_actor_role not in ('admin','owner') then raise exception 'OWNER_OR_ADMIN_REQUIRED'; end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'INVALID_DECISION'; end if;
  if length(trim(coalesce(p_reason,''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  select * into r from public.role_requests where id=p_request_id for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if r.status <> 'pending' then raise exception 'REQUEST_ALREADY_REVIEWED'; end if;
  select role into v_old_role from public.profiles where id=r.user_id for update;
  if not found then raise exception 'TARGET_PROFILE_NOT_FOUND'; end if;
  if p_decision='approve' then
    if r.requested_role='admin' and v_actor_role <> 'owner' then raise exception 'OWNER_REQUIRED_FOR_ADMIN_ROLE'; end if;
    if v_old_role in ('admin','owner') and v_actor_role <> 'owner' then
      raise exception 'PRIVILEGED_TARGET_REQUIRES_OWNER_ROLE_MANAGER';
    end if;
    update public.profiles set role=r.requested_role, updated_at=now() where id=r.user_id;
    update public.role_requests set status='approved', reviewed_by=auth.uid(), reviewed_at=now(), review_reason=left(p_reason,1000) where id=r.id;
    insert into public.owner_audit_log(actor_id,target_user_id,action,old_role,new_role,reason)
      values(auth.uid(),r.user_id,'role_request_approved',v_old_role,r.requested_role,left(p_reason,1000));
    insert into public.notifications(user_id,title,body,link)
      values(r.user_id,'Demande de rôle approuvée','Ta demande de rôle '||r.requested_role||' a été approuvée.','/');
    return jsonb_build_object('ok',true,'decision',p_decision,'user_id',r.user_id,'role',r.requested_role);
  end if;
  -- A rejection changes no role, so admins may safely reject any pending request.
  update public.role_requests set status='rejected', reviewed_by=auth.uid(), reviewed_at=now(), review_reason=left(p_reason,1000) where id=r.id;
  insert into public.owner_audit_log(actor_id,target_user_id,action,old_role,new_role,reason)
    values(auth.uid(),r.user_id,'role_request_rejected',v_old_role,v_old_role,left(p_reason,1000));
  insert into public.notifications(user_id,title,body,link)
    values(r.user_id,'Demande de rôle refusée','Ta demande de rôle a été refusée. Motif : '||left(p_reason,1000),'/');
  return jsonb_build_object('ok',true,'decision',p_decision,'user_id',r.user_id,'role',v_old_role);
end; $$;
revoke execute on function public.review_role_request(uuid,text,text) from public, anon;
grant execute on function public.review_role_request(uuid,text,text) to authenticated;

-- 2) Course enrolment requires trainer approval. Existing active enrolments remain active.
alter table public.enrollments drop constraint if exists enrollments_status_check;
alter table public.enrollments add constraint enrollments_status_check
  check (status in ('pending','active','completed','cancelled','rejected'));
drop policy if exists enrollments_insert_self on public.enrollments;
create policy enrollments_insert_self on public.enrollments for insert to authenticated
  with check (student_id=auth.uid() and status='pending' and public.current_role()='student'
    and exists(select 1 from public.courses c where c.id=course_id and c.status='published'));

create or replace function public.review_course_enrollment(
  p_enrollment_id uuid, p_decision text, p_reason text default ''
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare e public.enrollments%rowtype; v_title text; v_status text;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_decision is null or p_decision not in ('approve','reject') then raise exception 'INVALID_DECISION'; end if;
  select en.* into e from public.enrollments en where en.id=p_enrollment_id for update;
  if not found then raise exception 'ENROLLMENT_NOT_FOUND'; end if;
  if not public.can_manage_course(e.course_id) then raise exception 'COURSE_MANAGER_REQUIRED'; end if;
  if e.status <> 'pending' then raise exception 'ENROLLMENT_ALREADY_REVIEWED'; end if;
  if length(trim(coalesce(p_reason,''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  v_status := case when p_decision='approve' then 'active' else 'rejected' end;
  update public.enrollments set status=v_status where id=e.id;
  select title into v_title from public.courses where id=e.course_id;
  insert into public.notifications(user_id,title,body,link)
  values(e.student_id,
    case when p_decision='approve' then 'Inscription approuvée' else 'Inscription refusée' end,
    case when p_decision='approve' then 'Ton accès à la formation « '||coalesce(v_title,'')||' » est activé.'
         else 'Ta demande pour « '||coalesce(v_title,'')||' » a été refusée. Motif : '||left(p_reason,800) end,
    '/');
  return jsonb_build_object('ok',true,'status',v_status,'enrollment_id',e.id);
end; $$;
revoke execute on function public.review_course_enrollment(uuid,text,text) from public, anon;
grant execute on function public.review_course_enrollment(uuid,text,text) to authenticated;

-- 3) Assessment engine: QCM, exact text, drag-and-drop ordering. The maximum is the sum of points (N).
alter table public.quiz_questions add column if not exists question_type text not null default 'choice';
alter table public.quiz_questions add column if not exists expected_answer text;
alter table public.quiz_questions add column if not exists expected_order jsonb;
alter table public.quiz_questions drop constraint if exists quiz_questions_question_type_check;
alter table public.quiz_questions add constraint quiz_questions_question_type_check
  check (question_type in ('choice','exact','ordering'));

create or replace function public.get_quiz_questions(p_quiz_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_course uuid; result jsonb;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select course_id into v_course from public.quizzes where id=p_quiz_id and is_published=true;
  if v_course is null or not public.can_access_course(v_course) then raise exception 'QUIZ_ACCESS_DENIED'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',q.id,'prompt',q.prompt,'options',q.options,'points',q.points,'question_type',q.question_type
  ) order by q.sort_order),'[]'::jsonb)
  into result from public.quiz_questions q where q.quiz_id=p_quiz_id;
  return result;
end; $$;

create or replace function public.submit_quiz(p_quiz_id uuid,p_answers jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_course uuid; v_pass_percent integer; v_score numeric:=0; v_total numeric:=0;
  v_passed boolean; v_attempt uuid; q public.quiz_questions%rowtype;
  v_answer jsonb; v_is_correct boolean;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select course_id,pass_percent into v_course,v_pass_percent
  from public.quizzes where id=p_quiz_id and is_published=true;
  if v_course is null or not public.can_access_course(v_course) then raise exception 'QUIZ_ACCESS_DENIED'; end if;
  if public.current_role() in ('teacher','admin','owner')
    and not exists(select 1 from public.enrollments where course_id=v_course and student_id=auth.uid() and status in ('active','completed'))
  then raise exception 'STUDENT_ATTEMPT_ONLY'; end if;

  for q in select * from public.quiz_questions where quiz_id=p_quiz_id loop
    v_total := v_total + q.points;
    v_answer := p_answers -> q.id::text;
    v_is_correct := false;
    if q.question_type='choice' then
      v_is_correct := lower(trim(coalesce(v_answer #>> '{}',''))) = lower(trim(q.correct_option));
    elsif q.question_type='exact' then
      v_is_correct := lower(trim(coalesce(v_answer #>> '{}',''))) = lower(trim(coalesce(q.expected_answer,q.correct_option)));
    elsif q.question_type='ordering' then
      v_is_correct := v_answer = q.expected_order;
    end if;
    if v_is_correct then v_score := v_score + q.points; end if;
  end loop;

  if v_total <= 0 then raise exception 'QUIZ_EMPTY'; end if;
  v_passed := (v_score/v_total*100) >= v_pass_percent;
  insert into public.quiz_attempts(quiz_id,student_id,answers,score,total_points,passed)
  values(p_quiz_id,auth.uid(),coalesce(p_answers,'{}'::jsonb),v_score,v_total,v_passed)
  returning id into v_attempt;
  return jsonb_build_object('attempt_id',v_attempt,'score',v_score,'total',v_total,
    'percent',round(v_score/v_total*100,1),'passed',v_passed);
end; $$;
revoke execute on function public.get_quiz_questions(uuid) from public, anon;
revoke execute on function public.submit_quiz(uuid,jsonb) from public, anon;
grant execute on function public.get_quiz_questions(uuid) to authenticated;
grant execute on function public.submit_quiz(uuid,jsonb) to authenticated;

-- 4) Public community: forum topics/replies and a general chat, separate from classroom chat.
create table if not exists public.community_posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 4 and 180),
  body text not null check (length(trim(body)) between 5 and 12000),
  category text not null default 'Général',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists community_posts_created_idx on public.community_posts(created_at desc);
create table if not exists public.community_replies (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (length(trim(body)) between 1 and 6000),
  created_at timestamptz not null default now()
);
create index if not exists community_replies_post_idx on public.community_replies(post_id,created_at);
create table if not exists public.community_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (length(trim(message)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists community_messages_created_idx on public.community_messages(created_at desc);

alter table public.community_posts enable row level security;
alter table public.community_replies enable row level security;
alter table public.community_messages enable row level security;
drop policy if exists community_posts_read on public.community_posts;
create policy community_posts_read on public.community_posts for select to authenticated
  using (exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));
drop policy if exists community_posts_insert on public.community_posts;
create policy community_posts_insert on public.community_posts for insert to authenticated
  with check (author_id=auth.uid() and exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));
drop policy if exists community_posts_update on public.community_posts;
create policy community_posts_update on public.community_posts for update to authenticated
  using (author_id=auth.uid() or public.is_admin_or_owner()) with check (author_id=auth.uid() or public.is_admin_or_owner());
drop policy if exists community_posts_delete on public.community_posts;
create policy community_posts_delete on public.community_posts for delete to authenticated
  using (author_id=auth.uid() or public.is_admin_or_owner());
drop policy if exists community_replies_read on public.community_replies;
create policy community_replies_read on public.community_replies for select to authenticated
  using (exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));
drop policy if exists community_replies_insert on public.community_replies;
create policy community_replies_insert on public.community_replies for insert to authenticated
  with check (author_id=auth.uid() and exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));
drop policy if exists community_replies_delete on public.community_replies;
create policy community_replies_delete on public.community_replies for delete to authenticated
  using (author_id=auth.uid() or public.is_admin_or_owner());
drop policy if exists community_messages_read on public.community_messages;
create policy community_messages_read on public.community_messages for select to authenticated
  using (exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));
drop policy if exists community_messages_insert on public.community_messages;
create policy community_messages_insert on public.community_messages for insert to authenticated
  with check (user_id=auth.uid() and exists(select 1 from public.profiles p where p.id=auth.uid() and p.account_status='active'));

grant select,insert,update,delete on public.community_posts,public.community_replies,public.community_messages to authenticated;

-- Enrollment notifications now distinguish a pending application from an approved enrolment.
create or replace function public.notify_course_activity()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_course_id uuid; v_title text; v_teacher uuid; rec record;
begin
  if tg_table_name='enrollments' and tg_op='INSERT' then
    select id,title,teacher_id into v_course_id,v_title,v_teacher from public.courses where id=new.course_id;
    if v_teacher is not null then
      insert into public.notifications(user_id,title,body,link)
      values(v_teacher,case when new.status='pending' then 'Demande d’inscription à valider' else 'Nouvelle inscription' end,
        case when new.status='pending' then 'Un apprenant demande l’accès à « '||v_title||' ». Ouvre le suivi des apprenants pour valider ou refuser.'
             else 'Un apprenant a rejoint « '||v_title||' »' end,'/');
    end if;
  elsif tg_table_name='live_sessions' and tg_op='INSERT' then
    select title into v_title from public.courses where id=new.course_id;
    for rec in select student_id from public.enrollments where course_id=new.course_id and status in ('active','completed') loop
      insert into public.notifications(user_id,title,body,link)
      values(rec.student_id,'Nouvelle classe virtuelle','« '||new.title||' » est programmée pour '||to_char(new.starts_at at time zone 'UTC','DD/MM/YYYY HH24:MI')||' UTC.','/');
    end loop;
  elsif tg_table_name='announcements' and tg_op='INSERT' then
    if new.course_id is not null then
      for rec in select student_id from public.enrollments where course_id=new.course_id and status in ('active','completed') loop
        insert into public.notifications(user_id,title,body,link) values(rec.student_id,'Annonce de formation : '||new.title,left(new.body,2000),'/');
      end loop;
    end if;
  end if;
  return new;
end; $$;

-- Public member directory exposes only names/avatars, never emails or credentials.
create or replace view public.community_members as
  select id,display_name,avatar_url,role from public.profiles where account_status='active';
grant select on public.community_members to authenticated;

-- 5) Push subscriptions. Actual push delivery is done by the Worker using the service-role key and VAPID.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists push_subscriptions_self on public.push_subscriptions;
create policy push_subscriptions_self on public.push_subscriptions for select to authenticated using(user_id=auth.uid());
drop policy if exists push_subscriptions_insert_self on public.push_subscriptions;
create policy push_subscriptions_insert_self on public.push_subscriptions for insert to authenticated with check(user_id=auth.uid());
drop policy if exists push_subscriptions_delete_self on public.push_subscriptions;
create policy push_subscriptions_delete_self on public.push_subscriptions for delete to authenticated using(user_id=auth.uid());
grant select,insert,delete on public.push_subscriptions to authenticated;

-- Supabase Realtime publication; ignore already-added tables.
do $$ begin
  alter publication supabase_realtime add table public.community_posts;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.community_replies;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.community_messages;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; when undefined_object then null; end $$;

commit;
