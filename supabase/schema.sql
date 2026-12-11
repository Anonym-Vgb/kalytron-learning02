-- KALYTRON Learning — schéma complet (v2). Idempotent : à exécuter intégralement dans Supabase > SQL Editor.
-- Peut être exécuté par-dessus la v1 sans perte de données.
create extension if not exists pgcrypto;

-- ───────── TABLES ─────────
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'student' check (role in ('student','teacher','admin')),
  created_at timestamptz not null default now()
);
create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  category text not null default 'Informatique',
  duration text,
  mode text not null default 'En ligne',
  published boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.enrollments (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  enrolled_at timestamptz not null default now(),
  unique(course_id,user_id)
);
create table if not exists public.lessons (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  description text,
  content_url text,
  position integer not null default 0,
  published boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.lessons add column if not exists body text;
alter table public.lessons add column if not exists file_path text;

create table if not exists public.live_sessions (
  id uuid primary key default gen_random_uuid(),
  course_id uuid references public.courses(id) on delete set null,
  title text not null,
  room_name text not null unique,
  starts_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.live_sessions add column if not exists duration_min integer not null default 60;
alter table public.live_sessions add column if not exists status text not null default 'scheduled';
alter table public.live_sessions drop constraint if exists live_sessions_status_chk;
alter table public.live_sessions add constraint live_sessions_status_chk check (status in ('scheduled','live','ended','cancelled'));
update public.live_sessions set starts_at = now() where starts_at is null;
alter table public.live_sessions alter column starts_at set not null;
alter table public.live_sessions alter column starts_at set default now();
alter table public.live_sessions alter column room_name set default ('kl-' || replace(gen_random_uuid()::text,'-',''));
alter table public.live_sessions alter column created_by set default auth.uid();

create table if not exists public.session_attendance (
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (session_id, user_id)
);
create table if not exists public.session_messages (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.live_sessions(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  author_name text,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists session_messages_session_idx on public.session_messages(session_id, created_at);

create table if not exists public.lesson_progress (
  user_id uuid not null references public.profiles(id) on delete cascade,
  lesson_id uuid not null references public.lessons(id) on delete cascade,
  done_at timestamptz not null default now(),
  primary key (user_id, lesson_id)
);
create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  prompt text not null,
  options jsonb not null,
  correct integer not null,
  position integer not null default 0
);
create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  score integer not null,
  total integer not null,
  created_at timestamptz not null default now()
);
create table if not exists public.certificates (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  code text not null unique,
  issued_at timestamptz not null default now(),
  unique(course_id, user_id)
);
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  body text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications(user_id, created_at desc);
create table if not exists public.role_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  requested_role text not null check (requested_role in ('teacher','admin')),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now()
);
create unique index if not exists one_pending_role_request on public.role_requests(user_id) where status = 'pending';

-- ───────── FONCTIONS D'AUTORISATION ─────────
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','teacher'));
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;
-- Admin : tous les cours. Formateur : uniquement les siens.
create or replace function public.can_manage_course(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.courses c join public.profiles p on p.id = auth.uid()
    where c.id = cid and p.role = 'teacher' and c.created_by = p.id);
$$;
create or replace function public.is_enrolled(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.enrollments where course_id = cid and user_id = auth.uid());
$$;
create or replace function public.can_manage_session(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.live_sessions s where s.id = sid and public.can_manage_course(s.course_id));
$$;
create or replace function public.can_access_session(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.can_manage_session(sid) or exists (
    select 1 from public.live_sessions s join public.enrollments e on e.course_id = s.course_id
    where s.id = sid and e.user_id = auth.uid());
$$;
create or replace function public.teaches_user(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.enrollments e join public.courses c on c.id = e.course_id
    where e.user_id = uid and c.created_by = auth.uid());
$$;
-- Fichiers de cours : dossier = id du cours (ex. <course_id>/support.pdf)
create or replace function public.can_read_course_file(path text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when split_part(path,'/',1) ~ '^[0-9a-f-]{36}$'
    then (public.can_manage_course(split_part(path,'/',1)::uuid) or public.is_enrolled(split_part(path,'/',1)::uuid))
    else false end;
$$;
create or replace function public.can_write_course_file(path text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when split_part(path,'/',1) ~ '^[0-9a-f-]{36}$'
    then public.can_manage_course(split_part(path,'/',1)::uuid) else false end;
$$;

-- ───────── TRIGGERS ─────────
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name',''))
  on conflict (id) do nothing;
  if (new.raw_user_meta_data->>'requested_role') in ('teacher','admin') then
    insert into public.role_requests (user_id, requested_role)
    values (new.id, new.raw_user_meta_data->>'requested_role') on conflict do nothing;
  end if;
  return new;
end; $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.handle_new_user();

create or replace function public.set_message_author() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select coalesce(nullif(full_name,''),'Participant') into new.author_name from public.profiles where id = new.user_id;
  return new;
end; $$;
drop trigger if exists session_message_author on public.session_messages;
create trigger session_message_author before insert on public.session_messages
for each row execute procedure public.set_message_author();

create or replace function public.notify_new_session() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (user_id, title, body)
  select e.user_id, 'Nouvelle classe virtuelle', new.title || ' — ' || to_char(new.starts_at at time zone 'UTC','DD/MM/YYYY "à" HH24:MI') || ' (UTC)'
  from public.enrollments e where e.course_id = new.course_id and e.user_id <> coalesce(new.created_by, '00000000-0000-0000-0000-000000000000'::uuid);
  return new;
end; $$;
drop trigger if exists on_session_created on public.live_sessions;
create trigger on_session_created after insert on public.live_sessions
for each row execute procedure public.notify_new_session();

-- ───────── RLS ─────────
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.enrollments enable row level security;
alter table public.lessons enable row level security;
alter table public.live_sessions enable row level security;
alter table public.session_attendance enable row level security;
alter table public.session_messages enable row level security;
alter table public.lesson_progress enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.certificates enable row level security;
alter table public.notifications enable row level security;
alter table public.role_requests enable row level security;

-- profiles
drop policy if exists "profile read self or staff" on public.profiles;
drop policy if exists "profile read" on public.profiles;
create policy "profile read" on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin() or public.teaches_user(id));
revoke update on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;
drop policy if exists "profile update self" on public.profiles;
create policy "profile update self" on public.profiles for update to authenticated
using (id = auth.uid()) with check (id = auth.uid());

-- courses
drop policy if exists "published courses readable" on public.courses;
create policy "published courses readable" on public.courses for select to anon, authenticated
using (published = true or public.can_manage_course(id));
drop policy if exists "staff creates courses" on public.courses;
create policy "staff creates courses" on public.courses for insert to authenticated
with check (public.is_staff() and created_by = auth.uid());
drop policy if exists "staff updates courses" on public.courses;
create policy "staff updates courses" on public.courses for update to authenticated
using (public.can_manage_course(id)) with check (public.can_manage_course(id));
drop policy if exists "staff deletes courses" on public.courses;
create policy "staff deletes courses" on public.courses for delete to authenticated
using (public.can_manage_course(id));

-- enrollments
drop policy if exists "student reads own enrollments" on public.enrollments;
create policy "student reads own enrollments" on public.enrollments for select to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));
drop policy if exists "student enrolls self in published course" on public.enrollments;
create policy "student enrolls self in published course" on public.enrollments for insert to authenticated
with check (user_id = auth.uid() and exists (select 1 from public.courses c where c.id = course_id and c.published = true));
drop policy if exists "student cancels own enrollment" on public.enrollments;
create policy "student cancels own enrollment" on public.enrollments for delete to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));

-- lessons
drop policy if exists "published lessons readable by enrolled students" on public.lessons;
create policy "published lessons readable by enrolled students" on public.lessons for select to authenticated
using (public.can_manage_course(course_id) or (published = true and public.is_enrolled(course_id)));
drop policy if exists "staff manages lessons" on public.lessons;
create policy "staff manages lessons" on public.lessons for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));

-- classes virtuelles
drop policy if exists "live sessions readable" on public.live_sessions;
create policy "live sessions readable" on public.live_sessions for select to authenticated
using (public.can_access_session(id));
drop policy if exists "staff manages live sessions" on public.live_sessions;
create policy "staff manages live sessions" on public.live_sessions for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));

drop policy if exists "attendance read" on public.session_attendance;
create policy "attendance read" on public.session_attendance for select to authenticated
using (user_id = auth.uid() or public.can_manage_session(session_id));
drop policy if exists "attendance insert self" on public.session_attendance;
create policy "attendance insert self" on public.session_attendance for insert to authenticated
with check (user_id = auth.uid() and public.can_access_session(session_id));

drop policy if exists "messages read" on public.session_messages;
create policy "messages read" on public.session_messages for select to authenticated
using (public.can_access_session(session_id));
drop policy if exists "messages insert" on public.session_messages;
create policy "messages insert" on public.session_messages for insert to authenticated
with check (user_id = auth.uid() and public.can_access_session(session_id));

-- progression
drop policy if exists "progress read" on public.lesson_progress;
create policy "progress read" on public.lesson_progress for select to authenticated
using (user_id = auth.uid() or exists (select 1 from public.lessons l where l.id = lesson_id and public.can_manage_course(l.course_id)));
drop policy if exists "progress insert" on public.lesson_progress;
create policy "progress insert" on public.lesson_progress for insert to authenticated
with check (user_id = auth.uid() and exists (select 1 from public.lessons l where l.id = lesson_id and l.published and public.is_enrolled(l.course_id)));
drop policy if exists "progress delete" on public.lesson_progress;
create policy "progress delete" on public.lesson_progress for delete to authenticated using (user_id = auth.uid());

-- évaluations (la bonne réponse n'est jamais lisible côté client)
drop policy if exists "quizzes read" on public.quizzes;
create policy "quizzes read" on public.quizzes for select to authenticated
using (public.can_manage_course(course_id) or public.is_enrolled(course_id));
drop policy if exists "quizzes manage" on public.quizzes;
create policy "quizzes manage" on public.quizzes for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
drop policy if exists "questions read" on public.quiz_questions;
create policy "questions read" on public.quiz_questions for select to authenticated
using (exists (select 1 from public.quizzes q where q.id = quiz_id and (public.can_manage_course(q.course_id) or public.is_enrolled(q.course_id))));
drop policy if exists "questions manage" on public.quiz_questions;
create policy "questions manage" on public.quiz_questions for all to authenticated
using (exists (select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)))
with check (exists (select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)));
revoke select on public.quiz_questions from authenticated, anon;
grant select (id, quiz_id, prompt, options, position) on public.quiz_questions to authenticated;
drop policy if exists "attempts read" on public.quiz_attempts;
create policy "attempts read" on public.quiz_attempts for select to authenticated
using (user_id = auth.uid() or exists (select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)));

-- certificats, notifications, demandes de rôle
drop policy if exists "certificates read" on public.certificates;
create policy "certificates read" on public.certificates for select to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));
drop policy if exists "notifications read own" on public.notifications;
create policy "notifications read own" on public.notifications for select to authenticated using (user_id = auth.uid());
revoke update on public.notifications from authenticated;
grant update (read) on public.notifications to authenticated;
drop policy if exists "notifications mark own" on public.notifications;
create policy "notifications mark own" on public.notifications for update to authenticated
using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "role requests read" on public.role_requests;
create policy "role requests read" on public.role_requests for select to authenticated
using (user_id = auth.uid() or public.is_admin());
drop policy if exists "role requests insert" on public.role_requests;
create policy "role requests insert" on public.role_requests for insert to authenticated
with check (user_id = auth.uid() and status = 'pending'
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'student'));

-- ───────── FONCTIONS MÉTIER (RPC) ─────────
create or replace function public.submit_quiz(p_quiz uuid, p_answers integer[]) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_course uuid; v_score integer := 0; v_total integer := 0; r record;
begin
  select course_id into v_course from public.quizzes where id = p_quiz;
  if v_course is null or not public.is_enrolled(v_course) then raise exception 'Accès refusé.'; end if;
  for r in select correct from public.quiz_questions where quiz_id = p_quiz order by position, id loop
    v_total := v_total + 1;
    if p_answers[v_total] is not distinct from r.correct then v_score := v_score + 1; end if;
  end loop;
  insert into public.quiz_attempts (quiz_id, user_id, score, total) values (p_quiz, auth.uid(), v_score, v_total);
  return jsonb_build_object('score', v_score, 'total', v_total);
end; $$;

create or replace function public.issue_certificate(p_course uuid) returns public.certificates
language plpgsql security definer set search_path = public as $$
declare n_lessons integer; n_done integer; c public.certificates;
begin
  if not public.is_enrolled(p_course) then raise exception 'Tu dois être inscrit à cette formation.'; end if;
  select count(*) into n_lessons from public.lessons where course_id = p_course and published;
  select count(*) into n_done from public.lesson_progress lp join public.lessons l on l.id = lp.lesson_id
    where l.course_id = p_course and l.published and lp.user_id = auth.uid();
  if n_lessons = 0 or n_done < n_lessons then raise exception 'Termine toutes les leçons avant d''obtenir ton certificat.'; end if;
  if exists (select 1 from public.quizzes q where q.course_id = p_course and not exists (
      select 1 from public.quiz_attempts a where a.quiz_id = q.id and a.user_id = auth.uid() and a.total > 0 and a.score * 2 >= a.total))
  then raise exception 'Réussis chaque quiz (au moins la moitié des points) avant d''obtenir ton certificat.'; end if;
  insert into public.certificates (course_id, user_id, code)
  values (p_course, auth.uid(), upper(substr(replace(gen_random_uuid()::text,'-',''),1,12))) on conflict (course_id, user_id) do nothing;
  select * into c from public.certificates where course_id = p_course and user_id = auth.uid();
  return c;
end; $$;

create or replace function public.notify_course(p_course uuid, p_title text, p_body text) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.can_manage_course(p_course) then raise exception 'Accès refusé.'; end if;
  insert into public.notifications (user_id, title, body)
  select user_id, p_title, p_body from public.enrollments where course_id = p_course;
  get diagnostics n = row_count;
  return n;
end; $$;

create or replace function public.review_role_request(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare r public.role_requests;
begin
  if not public.is_admin() then raise exception 'Réservé aux administrateurs.'; end if;
  select * into r from public.role_requests where id = p_id and status = 'pending';
  if not found then raise exception 'Demande introuvable.'; end if;
  update public.role_requests set status = case when p_approve then 'approved' else 'rejected' end where id = p_id;
  if p_approve then update public.profiles set role = r.requested_role where id = r.user_id; end if;
  insert into public.notifications (user_id, title, body) values (r.user_id,
    case when p_approve then 'Rôle accordé' else 'Demande de rôle refusée' end,
    case when p_approve then 'Ton rôle a été activé. Déconnecte-toi puis reconnecte-toi.' else 'Ta demande n''a pas été retenue.' end);
end; $$;

create or replace function public.set_user_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Réservé aux administrateurs.'; end if;
  if p_user = auth.uid() then raise exception 'Tu ne peux pas modifier ton propre rôle.'; end if;
  if p_role not in ('student','teacher','admin') then raise exception 'Rôle invalide.'; end if;
  update public.profiles set role = p_role where id = p_user;
end; $$;

create or replace function public.admin_stats() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Réservé aux administrateurs.'; end if;
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'teachers', (select count(*) from public.profiles where role = 'teacher'),
    'courses', (select count(*) from public.courses),
    'enrollments', (select count(*) from public.enrollments),
    'sessions', (select count(*) from public.live_sessions),
    'certificates', (select count(*) from public.certificates));
end; $$;

-- ───────── STOCKAGE DES FICHIERS DE COURS (privé) ─────────
insert into storage.buckets (id, name, public) values ('course-files', 'course-files', false) on conflict (id) do nothing;
drop policy if exists "course files read" on storage.objects;
create policy "course files read" on storage.objects for select to authenticated
using (bucket_id = 'course-files' and public.can_read_course_file(name));
drop policy if exists "course files write" on storage.objects;
create policy "course files write" on storage.objects for insert to authenticated
with check (bucket_id = 'course-files' and public.can_write_course_file(name));
drop policy if exists "course files delete" on storage.objects;
create policy "course files delete" on storage.objects for delete to authenticated
using (bucket_id = 'course-files' and public.can_write_course_file(name));

-- ───────── TEMPS RÉEL (chat) ─────────
do $$ begin
  alter publication supabase_realtime add table public.session_messages;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- Premier administrateur : crée ton compte, puis (en remplaçant l'e-mail) :
-- update public.profiles set role = 'admin' where id = (select id from auth.users where email = 'VOTRE_EMAIL');
