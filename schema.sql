-- KALYTRON Learning — Supabase schema (new project)
-- Roles: student, teacher, admin, owner. Public signup can NEVER assign an elevated role.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text not null default 'Apprenant',
  avatar_url text,
  bio text,
  role text not null default 'student' check (role in ('student','teacher','admin','owner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, auth as $$
begin
  insert into public.profiles(id,email,display_name,role)
  values (new.id, new.email, coalesce(nullif(new.raw_user_meta_data->>'display_name',''), split_part(coalesce(new.email,'Apprenant'),'@',1)), 'student')
  on conflict (id) do update set email=excluded.email;
  return new;
end; $$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.current_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;
create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role() = 'owner', false)
$$;
create or replace function public.is_admin_or_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role() in ('admin','owner'), false)
$$;
create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.current_role() in ('teacher','admin','owner'), false)
$$;

create table if not exists public.owner_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  target_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  old_role text,
  new_role text,
  reason text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.role_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requested_role text not null check (requested_role in ('teacher','admin')),
  message text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_reason text,
  created_at timestamptz not null default now()
);
create unique index if not exists role_requests_one_pending_per_role
on public.role_requests(user_id, requested_role) where status='pending';

create or replace function public.request_role_change(p_requested_role text, p_message text default '')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_requested_role not in ('teacher','admin') then raise exception 'ROLE_NOT_REQUESTABLE'; end if;
  if public.current_role() in ('owner','admin') then raise exception 'ROLE_ALREADY_PRIVILEGED'; end if;
  if p_requested_role=public.current_role() then raise exception 'ROLE_ALREADY_ASSIGNED'; end if;
  insert into public.role_requests(user_id,requested_role,message)
  values(auth.uid(),p_requested_role,left(coalesce(p_message,''),2000)) returning id into v_id;
  return v_id;
end; $$;

create or replace function public.review_role_request(p_request_id uuid, p_decision text, p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.role_requests%rowtype; v_old_role text; v_actor_role text;
begin
  v_actor_role := public.current_role();
  if auth.uid() is null or v_actor_role not in ('admin','owner') then raise exception 'OWNER_OR_ADMIN_REQUIRED'; end if;
  select * into r from public.role_requests where id=p_request_id for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if r.status <> 'pending' then raise exception 'REQUEST_ALREADY_REVIEWED'; end if;
  if r.requested_role='admin' and v_actor_role <> 'owner' then raise exception 'OWNER_REQUIRED_FOR_ADMIN_ROLE'; end if;
  if length(trim(coalesce(p_reason,''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  select role into v_old_role from public.profiles where id=r.user_id for update;
  if v_old_role in ('admin','owner') then raise exception 'PRIVILEGED_TARGET_REQUIRES_OWNER_ROLE_MANAGER'; end if;
  if p_decision='approve' then
    update public.profiles set role=r.requested_role, updated_at=now() where id=r.user_id;
    update public.role_requests set status='approved', reviewed_by=auth.uid(), reviewed_at=now(), review_reason=left(p_reason,1000) where id=r.id;
    insert into public.owner_audit_log(actor_id,target_user_id,action,old_role,new_role,reason)
    values(auth.uid(),r.user_id,'role_request_approved',v_old_role,r.requested_role,left(p_reason,1000));
    insert into public.notifications(user_id,title,body,link)
    values(r.user_id,'Demande de rôle approuvée','Ta demande de rôle '||r.requested_role||' a été approuvée.','/');
  elsif p_decision='reject' then
    update public.role_requests set status='rejected', reviewed_by=auth.uid(), reviewed_at=now(), review_reason=left(p_reason,1000) where id=r.id;
    insert into public.owner_audit_log(actor_id,target_user_id,action,old_role,new_role,reason)
    values(auth.uid(),r.user_id,'role_request_rejected',v_old_role,v_old_role,left(p_reason,1000));
    insert into public.notifications(user_id,title,body,link)
    values(r.user_id,'Demande de rôle refusée','Ta demande de rôle a été refusée. Motif : '||left(p_reason,1000),'/');
  else raise exception 'INVALID_DECISION'; end if;
  return jsonb_build_object('ok',true,'decision',p_decision,'user_id',r.user_id,'role',case when p_decision='approve' then r.requested_role else v_old_role end);
end; $$;

create or replace function public.owner_set_user_role(p_user_id uuid, p_new_role text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old_role text; v_owner_count integer;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'OWNER_REQUIRED'; end if;
  -- Serialize owner role mutations so concurrent demotions cannot remove every owner.
  perform pg_advisory_xact_lock(867530901);
  if p_new_role not in ('student','teacher','admin','owner') then raise exception 'INVALID_ROLE'; end if;
  if length(trim(coalesce(p_reason,''))) < 5 then raise exception 'REASON_REQUIRED'; end if;
  select role into v_old_role from public.profiles where id=p_user_id for update;
  if not found then raise exception 'USER_NOT_FOUND'; end if;
  if v_old_role='owner' and p_new_role <> 'owner' then
    select count(*) into v_owner_count from public.profiles where role='owner';
    if v_owner_count <= 1 then raise exception 'LAST_OWNER_PROTECTED'; end if;
  end if;
  update public.profiles set role=p_new_role, updated_at=now() where id=p_user_id;
  insert into public.owner_audit_log(actor_id,target_user_id,action,old_role,new_role,reason)
  values(auth.uid(),p_user_id,'owner_role_changed',v_old_role,p_new_role,left(p_reason,1000));
  insert into public.notifications(user_id,title,body,link)
  values(p_user_id,'Ton rôle a été mis à jour','Ton rôle de plateforme est maintenant : '||p_new_role||'. Motif : '||left(p_reason,1000),'/');
  return jsonb_build_object('ok',true,'user_id',p_user_id,'old_role',v_old_role,'new_role',p_new_role);
end; $$;

create or replace function public.owner_governance_summary()
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'OWNER_REQUIRED'; end if;
  select jsonb_build_object(
    'users',(select count(*) from public.profiles),
    'students',(select count(*) from public.profiles where role='student'),
    'teachers',(select count(*) from public.profiles where role='teacher'),
    'admins',(select count(*) from public.profiles where role='admin'),
    'owners',(select count(*) from public.profiles where role='owner'),
    'pending_role_requests',(select count(*) from public.role_requests where status='pending'),
    'courses',(select count(*) from public.courses),
    'live_sessions',(select count(*) from public.live_sessions)
  ) into result;
  return result;
end; $$;

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users(id) on delete restrict,
  title text not null check (length(trim(title)) between 3 and 180),
  slug text unique,
  description text not null default '',
  subject text not null default '',
  level text not null default 'Tous niveaux',
  cover_url text,
  status text not null default 'draft' check (status in ('draft','published','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.enrollments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('pending','active','completed','cancelled')),
  enrolled_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(course_id,student_id)
);

create or replace function public.can_access_course(p_course_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.courses c
    where c.id=p_course_id and (
      (c.teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner() or
      exists(select 1 from public.enrollments e where e.course_id=c.id and e.student_id=auth.uid() and e.status in ('active','completed'))
    )
  )
$$;
create or replace function public.can_manage_course(p_course_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.courses c where c.id=p_course_id and ((c.teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner()))
$$;


create table if not exists public.lessons (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  content text not null default '',
  video_url text,
  sort_order integer not null default 0,
  is_published boolean not null default false,
  duration_minutes integer not null default 0 check (duration_minutes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.resources (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  lesson_id uuid references public.lessons(id) on delete cascade,
  title text not null,
  file_path text not null,
  mime_type text,
  size_bytes bigint,
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.lesson_progress (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  completed boolean not null default false,
  completed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique(lesson_id,student_id)
);

create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  lesson_id uuid references public.lessons(id) on delete set null,
  title text not null,
  description text not null default '',
  pass_percent integer not null default 50 check (pass_percent between 1 and 100),
  is_required boolean not null default true,
  is_published boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  prompt text not null,
  options jsonb not null default '[]'::jsonb,
  correct_option text not null,
  points numeric(8,2) not null default 1 check (points > 0),
  sort_order integer not null default 0
);
create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  answers jsonb not null,
  score numeric(8,2) not null,
  total_points numeric(8,2) not null,
  passed boolean not null,
  submitted_at timestamptz not null default now()
);

create or replace function public.get_quiz_questions(p_quiz_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_course uuid; result jsonb;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select course_id into v_course from public.quizzes where id=p_quiz_id and is_published=true;
  if v_course is null or not public.can_access_course(v_course) then raise exception 'QUIZ_ACCESS_DENIED'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'prompt',q.prompt,'options',q.options,'points',q.points) order by q.sort_order),'[]'::jsonb)
  into result from public.quiz_questions q where q.quiz_id=p_quiz_id;
  return result;
end; $$;

create or replace function public.submit_quiz(p_quiz_id uuid,p_answers jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_course uuid; v_pass_percent integer; v_score numeric:=0; v_total numeric:=0; v_passed boolean; v_attempt uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select course_id,pass_percent into v_course,v_pass_percent from public.quizzes where id=p_quiz_id and is_published=true;
  if v_course is null or not public.can_access_course(v_course) then raise exception 'QUIZ_ACCESS_DENIED'; end if;
  if public.current_role() in ('teacher','admin','owner') and not exists(select 1 from public.enrollments where course_id=v_course and student_id=auth.uid()) then raise exception 'STUDENT_ATTEMPT_ONLY'; end if;
  select coalesce(sum(points),0),coalesce(sum(case when p_answers->>q.id::text=q.correct_option then points else 0 end),0)
  into v_total,v_score from public.quiz_questions q where q.quiz_id=p_quiz_id;
  if v_total <= 0 then raise exception 'QUIZ_EMPTY'; end if;
  v_passed := (v_score/v_total*100) >= v_pass_percent;
  insert into public.quiz_attempts(quiz_id,student_id,answers,score,total_points,passed)
  values(p_quiz_id,auth.uid(),coalesce(p_answers,'{}'::jsonb),v_score,v_total,v_passed) returning id into v_attempt;
  return jsonb_build_object('attempt_id',v_attempt,'score',v_score,'total',v_total,'percent',round(v_score/v_total*100,1),'passed',v_passed);
end; $$;

create table if not exists public.live_sessions (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  teacher_id uuid not null references auth.users(id) on delete restrict,
  title text not null,
  description text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  room_name text not null unique default ('kl-' || replace(gen_random_uuid()::text,'-','')),
  status text not null default 'scheduled' check (status in ('scheduled','live','completed','cancelled')),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create or replace function public.guard_live_session_teacher()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if public.current_role()='teacher' then
    if tg_op='INSERT' then
      if new.teacher_id <> auth.uid() then raise exception 'TEACHER_CANNOT_ASSIGN_ANOTHER_HOST'; end if;
      -- Never let a teacher choose a LiveKit room name from the browser.
      new.room_name := 'kl-' || replace(gen_random_uuid()::text,'-','');
    elsif tg_op='UPDATE' then
      if old.teacher_id <> auth.uid() or new.teacher_id <> old.teacher_id then
        raise exception 'TEACHER_CANNOT_REASSIGN_SESSION_HOST';
      end if;
      if new.room_name <> old.room_name then raise exception 'ROOM_NAME_IS_IMMUTABLE'; end if;
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists guard_live_session_teacher_trigger on public.live_sessions;
create trigger guard_live_session_teacher_trigger before insert or update on public.live_sessions
for each row execute function public.guard_live_session_teacher();

create or replace function public.can_access_live_session(p_session_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(
    select 1 from public.live_sessions s join public.courses c on c.id=s.course_id
    where s.id=p_session_id and s.status <> 'cancelled' and (
      public.is_admin_or_owner() or (public.current_role()='teacher' and (s.teacher_id=auth.uid() or c.teacher_id=auth.uid())) or
      exists(select 1 from public.enrollments e where e.course_id=c.id and e.student_id=auth.uid() and e.status in ('active','completed'))
    )
  )
$$;

create or replace function public.get_live_session_access(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare s public.live_sessions%rowtype; p public.profiles%rowtype; v_role text;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select * into s from public.live_sessions where id=p_session_id;
  if not found or s.status='cancelled' or s.status='completed' then raise exception 'SESSION_NOT_AVAILABLE'; end if;
  if not public.can_access_live_session(p_session_id) then raise exception 'SESSION_ACCESS_DENIED'; end if;
  if now() < s.starts_at - interval '15 minutes' or now() > s.ends_at + interval '15 minutes' then raise exception 'SESSION_NOT_AVAILABLE'; end if;
  select * into p from public.profiles where id=auth.uid();
  v_role := case
    when public.current_role() in ('admin','owner') then public.current_role()
    when public.current_role()='teacher' and (
      s.teacher_id=auth.uid() or exists(select 1 from public.courses c where c.id=s.course_id and c.teacher_id=auth.uid())
    ) then 'teacher'
    else 'student'
  end;
  return jsonb_build_object('user_id',auth.uid(),'role',v_role,'display_name',p.display_name,'room_name',s.room_name,'session_id',s.id);
end; $$;

create table if not exists public.live_chat_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  message text not null check (length(trim(message)) between 1 and 3000),
  created_at timestamptz not null default now()
);
create table if not exists public.live_attendance (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  unique(session_id,user_id,joined_at)
);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references public.courses(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete restrict,
  title text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists public.certificates (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  student_id uuid not null references auth.users(id) on delete cascade,
  certificate_code text not null unique default upper(substr(encode(gen_random_bytes(10),'hex'),1,16)),
  issued_at timestamptz not null default now(),
  unique(course_id,student_id)
);

create or replace function public.issue_course_certificate(p_course_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_total integer; v_done integer; v_required integer; v_passed integer; v_certificate public.certificates%rowtype;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  if not exists(select 1 from public.enrollments where course_id=p_course_id and student_id=auth.uid() and status in ('active','completed')) then raise exception 'NOT_ENROLLED'; end if;
  select count(*) into v_total from public.lessons where course_id=p_course_id and is_published=true;
  select count(*) into v_done from public.lesson_progress lp join public.lessons l on l.id=lp.lesson_id where l.course_id=p_course_id and lp.student_id=auth.uid() and lp.completed=true and l.is_published=true;
  select count(*) into v_required from public.quizzes where course_id=p_course_id and is_published=true and is_required=true;
  select count(distinct q.id) into v_passed from public.quizzes q join public.quiz_attempts a on a.quiz_id=q.id and a.student_id=auth.uid() and a.passed=true where q.course_id=p_course_id and q.is_published=true and q.is_required=true;
  if v_total=0 or v_done < v_total or v_passed < v_required then raise exception 'COURSE_REQUIREMENTS_NOT_MET'; end if;
  insert into public.certificates(course_id,student_id) values(p_course_id,auth.uid())
  on conflict(course_id,student_id) do update set course_id=excluded.course_id returning * into v_certificate;
  update public.enrollments set status='completed',completed_at=coalesce(completed_at,now()) where course_id=p_course_id and student_id=auth.uid();
  return to_jsonb(v_certificate);
end; $$;

-- RLS helpers: keep policies short and ensure a teacher can only touch their own courses.
alter table public.profiles enable row level security;
alter table public.owner_audit_log enable row level security;
alter table public.role_requests enable row level security;
alter table public.courses enable row level security;
alter table public.enrollments enable row level security;
alter table public.lessons enable row level security;
alter table public.resources enable row level security;
alter table public.lesson_progress enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.live_sessions enable row level security;
alter table public.live_chat_messages enable row level security;
alter table public.live_attendance enable row level security;
alter table public.announcements enable row level security;
alter table public.notifications enable row level security;
alter table public.certificates enable row level security;

-- Profiles: users may edit only their presentation fields. Role updates go through RPC only.
drop policy if exists profiles_read_self_or_managers on public.profiles;
create policy profiles_read_self_or_managers on public.profiles for select to authenticated using (id=auth.uid() or public.is_admin_or_owner());
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated using (id=auth.uid()) with check (id=auth.uid());
revoke update on public.profiles from authenticated;
grant update(display_name,avatar_url,bio) on public.profiles to authenticated;

-- Governance
create policy role_requests_insert_self on public.role_requests for insert to authenticated with check (user_id=auth.uid() and status='pending');
create policy role_requests_read_self_or_managers on public.role_requests for select to authenticated using (user_id=auth.uid() or public.is_admin_or_owner());
create policy owner_audit_read_owner on public.owner_audit_log for select to authenticated using (public.is_owner());

-- Courses and enrollments
create policy courses_read_published_or_related on public.courses for select to authenticated using (status='published' or (teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner() or exists(select 1 from public.enrollments e where e.course_id=id and e.student_id=auth.uid()));
create policy courses_insert_teacher on public.courses for insert to authenticated with check ((teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner());
create policy courses_update_owner_teacher on public.courses for update to authenticated using ((teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner()) with check ((teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner());
create policy courses_delete_owner_teacher on public.courses for delete to authenticated using ((teacher_id=auth.uid() and public.current_role()='teacher') or public.is_admin_or_owner());
create policy enrollments_read_related on public.enrollments for select to authenticated using (student_id=auth.uid() or public.can_manage_course(course_id));
create policy enrollments_insert_self on public.enrollments for insert to authenticated with check (student_id=auth.uid() and public.current_role()='student' and exists(select 1 from public.courses c where c.id=course_id and c.status='published'));
create policy enrollments_update_managers on public.enrollments for update to authenticated using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
create policy enrollments_delete_self_or_managers on public.enrollments for delete to authenticated using (student_id=auth.uid() or public.can_manage_course(course_id));

-- Learning content
create policy lessons_read_related on public.lessons for select to authenticated using ((is_published and public.can_access_course(course_id)) or public.can_manage_course(course_id));
create policy lessons_insert_managers on public.lessons for insert to authenticated with check (public.can_manage_course(course_id));
create policy lessons_update_managers on public.lessons for update to authenticated using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
create policy lessons_delete_managers on public.lessons for delete to authenticated using (public.can_manage_course(course_id));
create policy resources_read_related on public.resources for select to authenticated using (public.can_access_course(course_id) and (lesson_id is null or exists(select 1 from public.lessons l where l.id=lesson_id and l.is_published=true)));
create policy resources_insert_managers on public.resources for insert to authenticated with check (uploaded_by=auth.uid() and public.can_manage_course(course_id));
create policy resources_delete_managers on public.resources for delete to authenticated using (public.can_manage_course(course_id));
create policy progress_read_related on public.lesson_progress for select to authenticated using (student_id=auth.uid() or exists(select 1 from public.lessons l where l.id=lesson_id and public.can_manage_course(l.course_id)));
create policy progress_insert_self on public.lesson_progress for insert to authenticated with check (student_id=auth.uid() and exists(select 1 from public.lessons l where l.id=lesson_id and l.is_published=true and public.can_access_course(l.course_id)));
create policy progress_update_self on public.lesson_progress for update to authenticated using (student_id=auth.uid() and exists(select 1 from public.lessons l where l.id=lesson_id and l.is_published=true and public.can_access_course(l.course_id))) with check (student_id=auth.uid() and exists(select 1 from public.lessons l where l.id=lesson_id and l.is_published=true and public.can_access_course(l.course_id)));

-- Quizzes: quiz_questions are NOT selectable directly; students use get_quiz_questions() which strips answers.
create policy quizzes_read_related on public.quizzes for select to authenticated using ((is_published and public.can_access_course(course_id)) or public.can_manage_course(course_id));
create policy quizzes_manage on public.quizzes for all to authenticated using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
create policy quiz_questions_manage on public.quiz_questions for all to authenticated using (exists(select 1 from public.quizzes q where q.id=quiz_id and public.can_manage_course(q.course_id))) with check (exists(select 1 from public.quizzes q where q.id=quiz_id and public.can_manage_course(q.course_id)));
create policy attempts_read_related on public.quiz_attempts for select to authenticated using (student_id=auth.uid() or exists(select 1 from public.quizzes q where q.id=quiz_id and public.can_manage_course(q.course_id)));

-- Live rooms and chat
create policy live_sessions_read_related on public.live_sessions for select to authenticated using (public.can_access_live_session(id));
create policy live_sessions_insert_managers on public.live_sessions for insert to authenticated with check (teacher_id=auth.uid() and public.current_role()='teacher' and public.can_manage_course(course_id) or public.is_admin_or_owner());
create policy live_sessions_update_managers on public.live_sessions for update to authenticated using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
create policy live_sessions_delete_managers on public.live_sessions for delete to authenticated using (public.can_manage_course(course_id));
create policy live_chat_read_participants on public.live_chat_messages for select to authenticated using (public.can_access_live_session(session_id));
create policy live_chat_insert_participants on public.live_chat_messages for insert to authenticated with check (user_id=auth.uid() and public.can_access_live_session(session_id));
create policy attendance_read_related on public.live_attendance for select to authenticated using (user_id=auth.uid() or public.can_access_live_session(session_id) and public.is_staff());
create policy attendance_insert_self on public.live_attendance for insert to authenticated with check (user_id=auth.uid() and public.can_access_live_session(session_id));
create policy attendance_update_self on public.live_attendance for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());

-- Announcements / notifications / certificates
create policy announcements_read_related on public.announcements for select to authenticated using (course_id is null and public.is_admin_or_owner() or course_id is not null and public.can_access_course(course_id));
create policy announcements_insert_managers on public.announcements for insert to authenticated with check (author_id=auth.uid() and (public.is_admin_or_owner() or public.can_manage_course(course_id)));
create policy announcements_delete_managers on public.announcements for delete to authenticated using (public.is_admin_or_owner() or (author_id=auth.uid() and course_id is not null and public.can_manage_course(course_id)));
create policy notifications_read_self on public.notifications for select to authenticated using (user_id=auth.uid());
create policy notifications_update_self on public.notifications for update to authenticated using (user_id=auth.uid()) with check (user_id=auth.uid());
create policy certificates_read_related on public.certificates for select to authenticated using (student_id=auth.uid() or public.can_manage_course(course_id));

-- Minimal grants: no client-side direct access to audit writes, role elevation or answer keys.
grant select on public.profiles, public.role_requests, public.courses, public.enrollments, public.lessons,
  public.resources, public.lesson_progress, public.quizzes, public.quiz_attempts, public.live_sessions,
  public.live_chat_messages, public.live_attendance, public.announcements, public.notifications, public.certificates
  to authenticated;
grant insert, update, delete on public.courses, public.enrollments, public.lessons, public.resources,
  public.lesson_progress, public.quizzes, public.live_sessions, public.live_chat_messages,
  public.live_attendance, public.announcements, public.notifications to authenticated;
revoke update on public.notifications from authenticated;
grant update(read_at) on public.notifications to authenticated;
revoke all on public.quiz_questions from anon, authenticated;
revoke all on public.owner_audit_log from anon, authenticated;
revoke all on public.role_requests from anon;

grant execute on function public.request_role_change(text,text) to authenticated;
grant execute on function public.review_role_request(uuid,text,text) to authenticated;
grant execute on function public.owner_set_user_role(uuid,text,text) to authenticated;
grant execute on function public.owner_governance_summary() to authenticated;
grant execute on function public.get_quiz_questions(uuid) to authenticated;
grant execute on function public.submit_quiz(uuid,jsonb) to authenticated;
grant execute on function public.get_live_session_access(uuid) to authenticated;
grant execute on function public.issue_course_certificate(uuid) to authenticated;

-- Storage bucket for private course documents. Files are stored under: <course_uuid>/<filename>.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('course-resources','course-resources',false,52428800,null)
on conflict (id) do update set public=false, file_size_limit=52428800;
drop policy if exists course_resources_read on storage.objects;
create policy course_resources_read on storage.objects for select to authenticated
using (bucket_id='course-resources' and exists (
  select 1 from public.resources r where r.file_path=name and public.can_access_course(r.course_id)
));
drop policy if exists course_resources_insert on storage.objects;
create policy course_resources_insert on storage.objects for insert to authenticated
with check (bucket_id='course-resources' and exists (
  select 1 from public.courses c where c.id=split_part(name,'/',1)::uuid and (c.teacher_id=auth.uid() or public.is_admin_or_owner())
));
drop policy if exists course_resources_delete on storage.objects;
create policy course_resources_delete on storage.objects for delete to authenticated
using (bucket_id='course-resources' and exists (
  select 1 from public.courses c where c.id=split_part(name,'/',1)::uuid and (c.teacher_id=auth.uid() or public.is_admin_or_owner())
));

-- Realtime publications (safe to re-run if tables are already members).
do $$ begin
  alter publication supabase_realtime add table public.live_chat_messages;
exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- Privileged course staff may see only the profile cards of learners enrolled in their courses.
drop policy if exists profiles_read_teaching_learners on public.profiles;
create policy profiles_read_teaching_learners on public.profiles for select to authenticated using (
  exists(select 1 from public.enrollments e where e.student_id=id and public.can_manage_course(e.course_id))
);

grant insert, update, delete on public.quiz_questions to authenticated;

-- Notify the course teacher about a new enrolment and enrolled learners about newly scheduled classes.
create or replace function public.notify_course_activity()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_course_id uuid; v_title text; v_teacher uuid; rec record;
begin
  if tg_table_name='enrollments' and tg_op='INSERT' then
    select id,title,teacher_id into v_course_id,v_title,v_teacher from public.courses where id=new.course_id;
    if v_teacher is not null then
      insert into public.notifications(user_id,title,body,link)
      values(v_teacher,'Nouvelle inscription', 'Un apprenant vient de rejoindre « '||v_title||' ».','/');
    end if;
  elsif tg_table_name='live_sessions' and tg_op='INSERT' then
    select title into v_title from public.courses where id=new.course_id;
    for rec in select student_id from public.enrollments where course_id=new.course_id and status in ('active','completed') loop
      insert into public.notifications(user_id,title,body,link)
      values(rec.student_id,'Nouvelle classe virtuelle', '« '||new.title||' » est programmée pour '||to_char(new.starts_at at time zone 'UTC','DD/MM/YYYY HH24:MI')||' UTC.','/');
    end loop;
  elsif tg_table_name='announcements' and tg_op='INSERT' then
    if new.course_id is not null then
      for rec in select student_id from public.enrollments where course_id=new.course_id and status in ('active','completed') loop
        insert into public.notifications(user_id,title,body,link)
        values(rec.student_id,'Annonce de formation : '||new.title,left(new.body,2000),'/');
      end loop;
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists notify_on_enrolment on public.enrollments;
create trigger notify_on_enrolment after insert on public.enrollments for each row execute function public.notify_course_activity();
drop trigger if exists notify_on_live_session on public.live_sessions;
create trigger notify_on_live_session after insert on public.live_sessions for each row execute function public.notify_course_activity();
drop trigger if exists notify_on_announcement on public.announcements;
create trigger notify_on_announcement after insert on public.announcements for each row execute function public.notify_course_activity();

create or replace function public.notify_role_request()
returns trigger language plpgsql security definer set search_path=public as $$
declare rec record; v_name text;
begin
  select display_name into v_name from public.profiles where id=new.user_id;
  for rec in select id from public.profiles where role in ('owner','admin') loop
    insert into public.notifications(user_id,title,body,link)
    values(rec.id,'Demande de rôle à examiner',coalesce(v_name,'Un utilisateur')||' demande le rôle '||new.requested_role||'.','/');
  end loop;
  return new;
end; $$;
drop trigger if exists notify_on_role_request on public.role_requests;
create trigger notify_on_role_request after insert on public.role_requests for each row execute function public.notify_role_request();

-- Explicitly keep sensitive answer keys server-side while allowing teachers to author their own questions.
grant select, insert, update, delete on public.quiz_questions to authenticated;

create or replace function public.get_live_session_profiles(p_session_id uuid)
returns table(id uuid,display_name text,role text)
language plpgsql security definer set search_path=public as $$
begin
  if auth.uid() is null or not public.can_access_live_session(p_session_id) then raise exception 'SESSION_ACCESS_DENIED'; end if;
  return query
    select distinct p.id,p.display_name,p.role
    from public.profiles p
    join public.live_sessions s on s.id=p_session_id
    where p.id=auth.uid() or p.id=s.teacher_id or p.id in (
      select e.student_id from public.enrollments e where e.course_id=s.course_id and e.status in ('active','completed')
    );
end; $$;
grant execute on function public.get_live_session_profiles(uuid) to authenticated;

grant select on public.owner_audit_log to authenticated;


-- Close the default PUBLIC execute grant on security-sensitive RPCs and helpers.
-- Authenticated callers still invoke the functions through PostgREST.
revoke execute on function public.current_role() from public, anon;
revoke execute on function public.is_owner() from public, anon;
revoke execute on function public.is_admin_or_owner() from public, anon;
revoke execute on function public.is_staff() from public, anon;
revoke execute on function public.can_access_course(uuid) from public, anon;
revoke execute on function public.can_manage_course(uuid) from public, anon;
revoke execute on function public.can_access_live_session(uuid) from public, anon;
revoke execute on function public.request_role_change(text,text) from public, anon;
revoke execute on function public.review_role_request(uuid,text,text) from public, anon;
revoke execute on function public.owner_set_user_role(uuid,text,text) from public, anon;
revoke execute on function public.owner_governance_summary() from public, anon;
revoke execute on function public.get_quiz_questions(uuid) from public, anon;
revoke execute on function public.submit_quiz(uuid,jsonb) from public, anon;
revoke execute on function public.get_live_session_access(uuid) from public, anon;
revoke execute on function public.issue_course_certificate(uuid) from public, anon;
revoke execute on function public.get_live_session_profiles(uuid) from public, anon;

grant execute on function public.current_role() to authenticated;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.is_admin_or_owner() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.can_access_course(uuid) to authenticated;
grant execute on function public.can_manage_course(uuid) to authenticated;
grant execute on function public.can_access_live_session(uuid) to authenticated;
grant execute on function public.request_role_change(text,text) to authenticated;
grant execute on function public.review_role_request(uuid,text,text) to authenticated;
grant execute on function public.owner_set_user_role(uuid,text,text) to authenticated;
grant execute on function public.owner_governance_summary() to authenticated;
grant execute on function public.get_quiz_questions(uuid) to authenticated;
grant execute on function public.submit_quiz(uuid,jsonb) to authenticated;
grant execute on function public.get_live_session_access(uuid) to authenticated;
grant execute on function public.issue_course_certificate(uuid) to authenticated;
grant execute on function public.get_live_session_profiles(uuid) to authenticated;
