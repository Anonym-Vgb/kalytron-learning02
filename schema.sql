-- KALYTRON Learning — schéma complet (v2). Idempotent : à exécuter intégralement dans Supabase > SQL Editor.
-- Peut être exécuté par-dessus la v1 sans perte de données.
create extension if not exists pgcrypto;

-- ───────── TABLES ─────────
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'student' check (role in ('student','teacher','admin','owner')),
  created_at timestamptz not null default now()
);
-- Migration des privilèges : le rôle propriétaire est réservé à l'attribution contrôlée.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.profiles alter column role set default 'student';
alter table public.profiles add constraint profiles_role_allowed
  check (role in ('student','teacher','admin','owner'));
-- Répare les anciens comptes dont le trigger de création n'aurait pas créé le profil.
insert into public.profiles (id, full_name)
select u.id, coalesce(u.raw_user_meta_data->>'full_name', '')
from auth.users u
on conflict (id) do nothing;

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
  course_id uuid references public.courses(id) on delete cascade,
  title text not null,
  room_name text not null unique,
  starts_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
-- Supprime l'ancienne FK ON DELETE SET NULL puis la recrée en cascade : une séance ne peut pas exister sans cours.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.live_sessions'::regclass
      and confrelid = 'public.courses'::regclass
      and contype = 'f'
      and conkey = array[(select attnum from pg_attribute where attrelid = 'public.live_sessions'::regclass and attname = 'course_id')]::smallint[]
  loop
    execute format('alter table public.live_sessions drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.live_sessions add constraint live_sessions_course_id_fkey
  foreign key (course_id) references public.courses(id) on delete cascade;
alter table public.live_sessions add column if not exists duration_min integer not null default 60;
alter table public.live_sessions add column if not exists status text not null default 'scheduled';
alter table public.live_sessions add column if not exists room_closed_at timestamptz;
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
alter table public.quiz_questions drop constraint if exists quiz_questions_options_correct_chk;
alter table public.quiz_questions add constraint quiz_questions_options_correct_chk
  check (case when jsonb_typeof(options) = 'array'
    then jsonb_array_length(options) >= 2 and correct >= 0 and correct < jsonb_array_length(options)
    else false end);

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

-- Historique de gouvernance : toutes les décisions et promotions sont traçables.
alter table public.role_requests add column if not exists reviewed_at timestamptz;
alter table public.role_requests add column if not exists reviewed_by uuid references public.profiles(id) on delete set null;
alter table public.role_requests add column if not exists decision_note text;

create table if not exists public.role_change_audit (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles(id) on delete set null,
  target_user_id uuid not null references public.profiles(id) on delete cascade,
  action text not null check (action in ('request_approved','request_rejected','role_changed')),
  previous_role text,
  new_role text,
  request_id uuid references public.role_requests(id) on delete set null,
  reason text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists role_change_audit_created_idx on public.role_change_audit(created_at desc);
create index if not exists role_change_audit_target_idx on public.role_change_audit(target_user_id, created_at desc);

-- Récupère les demandes de rôle déclarées à l'inscription avant l'installation du trigger.
insert into public.role_requests (user_id, requested_role)
select u.id, u.raw_user_meta_data->>'requested_role'
from auth.users u
join public.profiles p on p.id = u.id
where p.role = 'student' and u.raw_user_meta_data->>'requested_role' in ('teacher','admin')
on conflict do nothing;

-- ───────── FONCTIONS D'AUTORISATION ─────────
-- Les fonctions lisent le profil courant en SECURITY DEFINER pour éviter la récursion RLS.
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'owner');
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','owner'));
$$;
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('teacher','admin','owner'));
$$;
-- Le propriétaire et les administrateurs gèrent toute la plateforme ; un formateur uniquement ses cours.
create or replace function public.can_manage_course(cid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.is_admin() or exists (
    select 1 from public.courses c
    where c.id = cid and c.created_by = auth.uid()
      and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'teacher')
  );
$$;
create or replace function public.is_enrolled(cid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select auth.uid() is not null and exists (
    select 1 from public.enrollments where course_id = cid and user_id = auth.uid()
  );
$$;
create or replace function public.can_manage_session(sid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.live_sessions s where s.id = sid and public.can_manage_course(s.course_id));
$$;
create or replace function public.can_access_session(sid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_manage_session(sid) or exists (
    select 1 from public.live_sessions s
    where s.id = sid and s.course_id is not null and public.is_enrolled(s.course_id)
  );
$$;
-- La présence et le chat ne peuvent être créés que pendant la fenêtre autorisée de la salle.
create or replace function public.can_join_session(sid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_access_session(sid) and exists (
    select 1 from public.live_sessions s
    where s.id = sid and s.status in ('scheduled','live')
      and now() >= s.starts_at - interval '15 minutes'
      and now() < s.starts_at + make_interval(mins => s.duration_min + 120)
  );
$$;
create or replace function public.can_post_session_message(sid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.can_join_session(sid);
$$;
create or replace function public.teaches_user(uid uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.enrollments e join public.courses c on c.id = e.course_id
    where e.user_id = uid and c.created_by = auth.uid()
  );
$$;
-- Fichiers de cours : dossier = id du cours (ex. <course_id>/support.pdf)
create or replace function public.can_read_course_file(path text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case when split_part(path,'/',1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (public.can_manage_course(split_part(path,'/',1)::uuid) or public.is_enrolled(split_part(path,'/',1)::uuid))
    else false end;
$$;
create or replace function public.can_write_course_file(path text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case when split_part(path,'/',1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.can_manage_course(split_part(path,'/',1)::uuid) else false end;
$$;

-- Données de salle exposées uniquement aux membres autorisés. Le nom de salle n'est pas libre côté navigateur.
create or replace function public.get_live_session_token_data(p_session_id uuid)
returns table(session_id uuid, title text, course_id uuid, room_name text, starts_at timestamptz,
              duration_min integer, status text, caller_role text, can_manage boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Connexion requise.'; end if;
  return query
    select s.id, s.title, s.course_id, s.room_name, s.starts_at, s.duration_min, s.status,
           p.role, public.can_manage_course(s.course_id)
    from public.live_sessions s
    join public.profiles p on p.id = auth.uid()
    where s.id = p_session_id
      and s.course_id is not null
      and public.can_access_session(s.id);
end;
$$;

-- ───────── TRIGGERS ─────────
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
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

create or replace function public.prepare_live_session() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.course_id is null then raise exception 'Une séance doit être liée à une formation.'; end if;
  if nullif(trim(new.title), '') is null then raise exception 'Le titre de la séance est obligatoire.'; end if;
  if new.duration_min < 15 or new.duration_min > 480 then raise exception 'La durée doit être comprise entre 15 et 480 minutes.'; end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.room_name := 'kl-' || replace(gen_random_uuid()::text, '-', '');
    new.status := 'scheduled';
    new.room_closed_at := null;
  else
    -- Une séance terminée/annulée est définitive ; sa formation, son créateur
    -- et son nom de salle ne peuvent pas être remplacés par le client.
    if old.status in ('ended','cancelled') and new.status is distinct from old.status then
      raise exception 'Une séance terminée ou annulée ne peut pas être réactivée.';
    end if;
    if new.course_id is distinct from old.course_id then
      raise exception 'La formation associée à une séance ne peut pas être modifiée.';
    end if;
    new.created_by := old.created_by;
    new.room_name := old.room_name;
  end if;
  return new;
end; $$;
drop trigger if exists prepare_live_session_before_write on public.live_sessions;
create trigger prepare_live_session_before_write before insert or update on public.live_sessions
for each row execute procedure public.prepare_live_session();

create or replace function public.set_message_author() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select coalesce(nullif(full_name,''),'Participant') into new.author_name from public.profiles where id = new.user_id;
  return new;
end; $$;
drop trigger if exists session_message_author on public.session_messages;
create trigger session_message_author before insert on public.session_messages
for each row execute procedure public.set_message_author();

create or replace function public.notify_new_session() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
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
alter table public.role_change_audit enable row level security;

-- Supprime toutes les anciennes policies de ces tables : les policies permissives se cumulent en OR.
do $$
declare r record;
begin
  for r in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename = any(array['profiles','courses','enrollments','lessons','live_sessions',
        'session_attendance','session_messages','lesson_progress','quizzes','quiz_questions',
        'quiz_attempts','certificates','notifications','role_requests','role_change_audit'])
  loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- profiles
create policy "profiles read scoped" on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin() or public.teaches_user(id));
revoke update on public.profiles from anon, authenticated;
revoke update (id, full_name, role, created_at) on public.profiles from anon, authenticated;
grant update (full_name) on public.profiles to authenticated;
create policy "profiles update self or owner" on public.profiles for update to authenticated
using (id = auth.uid() or public.is_owner())
with check (id = auth.uid() or public.is_owner());

-- courses : catalogue public, gestion limitée au formateur propriétaire du cours / staff global.
create policy "courses public catalog" on public.courses for select to anon, authenticated
using (published = true or public.can_manage_course(id) or public.is_enrolled(id));
create policy "courses staff insert" on public.courses for insert to authenticated
with check (public.is_staff() and created_by = auth.uid());
create policy "courses scoped update" on public.courses for update to authenticated
using (public.can_manage_course(id))
with check (
  public.is_admin()
  or (created_by = auth.uid() and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'teacher'))
);
create policy "courses scoped delete" on public.courses for delete to authenticated
using (public.can_manage_course(id));

-- enrollments
create policy "enrollments read own or manager" on public.enrollments for select to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));
create policy "enrollments self insert published" on public.enrollments for insert to authenticated
with check (user_id = auth.uid() and exists (
  select 1 from public.courses c where c.id = course_id and c.published = true
));
create policy "enrollments self cancel" on public.enrollments for delete to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));
create policy "enrollments manager full access" on public.enrollments for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));

-- lessons
create policy "lessons read published enrolled or manager" on public.lessons for select to authenticated
using (public.can_manage_course(course_id) or (published = true and public.is_enrolled(course_id)));
create policy "lessons manager full access" on public.lessons for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));

-- classes virtuelles
create policy "live sessions read authorized" on public.live_sessions for select to authenticated
using (public.can_access_session(id));
create policy "live sessions manager full access" on public.live_sessions for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));

create policy "attendance read self or manager" on public.session_attendance for select to authenticated
using (user_id = auth.uid() or public.can_manage_session(session_id));
create policy "attendance insert self authorized" on public.session_attendance for insert to authenticated
with check (user_id = auth.uid() and public.can_join_session(session_id));

create policy "messages read authorized" on public.session_messages for select to authenticated
using (public.can_access_session(session_id));
create policy "messages insert authorized self" on public.session_messages for insert to authenticated
with check (user_id = auth.uid() and public.can_post_session_message(session_id));

-- progression
create policy "progress read self or manager" on public.lesson_progress for select to authenticated
using (user_id = auth.uid() or exists (
  select 1 from public.lessons l where l.id = lesson_id and public.can_manage_course(l.course_id)
));
create policy "progress insert self enrolled" on public.lesson_progress for insert to authenticated
with check (user_id = auth.uid() and exists (
  select 1 from public.lessons l where l.id = lesson_id and l.published and public.is_enrolled(l.course_id)
));
create policy "progress delete self" on public.lesson_progress for delete to authenticated
using (user_id = auth.uid());

-- évaluations : les réponses correctes ne sont jamais lisibles par les apprenants.
create policy "quizzes read enrolled or manager" on public.quizzes for select to authenticated
using (public.can_manage_course(course_id) or public.is_enrolled(course_id));
create policy "quizzes manager full access" on public.quizzes for all to authenticated
using (public.can_manage_course(course_id)) with check (public.can_manage_course(course_id));
create policy "questions read enrolled or manager" on public.quiz_questions for select to authenticated
using (exists (
  select 1 from public.quizzes q where q.id = quiz_id
    and (public.can_manage_course(q.course_id) or public.is_enrolled(q.course_id))
));
create policy "questions manager full access" on public.quiz_questions for all to authenticated
using (exists (select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)))
with check (exists (select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)));
revoke all on public.quiz_questions from anon, authenticated;
revoke select (id, quiz_id, prompt, options, correct, position) on public.quiz_questions from anon, authenticated;
grant select (id, quiz_id, prompt, options, position) on public.quiz_questions to authenticated;
grant insert, update, delete on public.quiz_questions to authenticated;

create policy "attempts read self or manager" on public.quiz_attempts for select to authenticated
using (user_id = auth.uid() or exists (
  select 1 from public.quizzes q where q.id = quiz_id and public.can_manage_course(q.course_id)
));

-- certificats, notifications, demandes de rôle
create policy "certificates read self or manager" on public.certificates for select to authenticated
using (user_id = auth.uid() or public.can_manage_course(course_id));
create policy "notifications read own or admin" on public.notifications for select to authenticated
using (user_id = auth.uid() or public.is_admin());
revoke update on public.notifications from anon, authenticated;
revoke update (user_id, title, body, read, created_at) on public.notifications from anon, authenticated;
grant update (read) on public.notifications to authenticated;
create policy "notifications mark own or admin" on public.notifications for update to authenticated
using (user_id = auth.uid() or public.is_admin())
with check (user_id = auth.uid() or public.is_admin());
create policy "role requests read own or admin" on public.role_requests for select to authenticated
using (user_id = auth.uid() or public.is_admin());
create policy "role requests insert own" on public.role_requests for insert to authenticated
with check (user_id = auth.uid() and status = 'pending'
  and requested_role in ('teacher','admin')
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'student'));
create policy "role audit owner read" on public.role_change_audit for select to authenticated
using (public.is_owner());

-- Droits SQL explicites : la RLS décide ensuite quelles lignes chaque rôle peut toucher.
-- Cela évite de dépendre des privilèges par défaut ou historiques du projet Supabase.
grant usage on schema public to anon, authenticated;
revoke all on table public.profiles, public.courses, public.enrollments, public.lessons,
  public.live_sessions, public.session_attendance, public.session_messages,
  public.lesson_progress, public.quizzes, public.quiz_attempts, public.certificates,
  public.notifications, public.role_requests, public.role_change_audit from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (full_name) on public.profiles to authenticated;
grant select on public.courses to anon, authenticated;
grant insert, update, delete on public.courses to authenticated;
grant select, insert, delete on public.enrollments to authenticated;
grant select, insert, update, delete on public.lessons to authenticated;
grant select, insert, delete on public.live_sessions to authenticated;
grant update (title, starts_at, duration_min, status) on public.live_sessions to authenticated;
grant select, insert on public.session_attendance to authenticated;
grant select, insert on public.session_messages to authenticated;
grant select, insert, delete on public.lesson_progress to authenticated;
grant select, insert, update, delete on public.quizzes to authenticated;
grant select on public.quiz_attempts to authenticated;
grant select on public.certificates to authenticated;
grant select on public.notifications to authenticated;
grant update (read) on public.notifications to authenticated;
grant select, insert on public.role_requests to authenticated;
grant select on public.role_change_audit to authenticated;

-- quiz_questions reste volontairement limité en colonnes : `correct` n'est pas lisible par les apprenants.

-- ───────── FONCTIONS MÉTIER (RPC) ─────────
create or replace function public.submit_quiz(p_quiz uuid, p_answers integer[]) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_course uuid; v_score integer := 0; v_total integer := 0; r record;
begin
  if auth.uid() is null then raise exception 'Connexion requise.'; end if;
  select course_id into v_course from public.quizzes where id = p_quiz;
  if v_course is null or not public.is_enrolled(v_course) then raise exception 'Accès refusé.'; end if;
  select count(*) into v_total from public.quiz_questions where quiz_id = p_quiz;
  if v_total = 0 then raise exception 'Ce QCM ne contient aucune question.'; end if;
  if p_answers is null or coalesce(array_lower(p_answers, 1), 0) <> 1
    or coalesce(array_length(p_answers, 1), 0) <> v_total then
    raise exception 'Le nombre de réponses ne correspond pas au nombre de questions.';
  end if;
  v_total := 0;
  for r in
    select correct, jsonb_array_length(options) as option_count
    from public.quiz_questions where quiz_id = p_quiz order by position, id
  loop
    v_total := v_total + 1;
    if p_answers[v_total] is null or p_answers[v_total] < 0 or p_answers[v_total] >= r.option_count then
      raise exception 'Une réponse sélectionnée est invalide.';
    end if;
    if p_answers[v_total] = r.correct then v_score := v_score + 1; end if;
  end loop;
  insert into public.quiz_attempts (quiz_id, user_id, score, total)
  values (p_quiz, auth.uid(), v_score, v_total);
  return jsonb_build_object('score', v_score, 'total', v_total);
end; $$;

create or replace function public.issue_certificate(p_course uuid) returns public.certificates
language plpgsql security definer set search_path = public, pg_temp as $$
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
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if not public.can_manage_course(p_course) then raise exception 'Accès refusé.'; end if;
  if nullif(trim(p_title), '') is null or char_length(p_title) > 120 then raise exception 'Titre d’annonce invalide.'; end if;
  if nullif(trim(p_body), '') is null or char_length(p_body) > 2000 then raise exception 'Message d’annonce invalide.'; end if;
  insert into public.notifications (user_id, title, body)
  select user_id, p_title, p_body from public.enrollments where course_id = p_course;
  get diagnostics n = row_count;
  return n;
end; $$;

-- Fonction interne commune : non exécutable directement par le navigateur.
create or replace function public._apply_role_request_decision(
  p_id uuid, p_approve boolean, p_note text, p_owner_only boolean
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.role_requests; old_role text; new_status text; clean_note text;
begin
  if p_approve is null then raise exception 'Décision invalide.'; end if;
  if p_owner_only then
    if not public.is_owner() then raise exception 'Action réservée au propriétaire.'; end if;
    if not p_approve and char_length(trim(coalesce(p_note,''))) < 4 then
      raise exception 'Un motif de quatre caractères minimum est obligatoire pour refuser une demande.';
    end if;
  elsif not public.is_admin() then
    raise exception 'Réservé au personnel administratif.';
  end if;

  select * into r from public.role_requests where id = p_id and status = 'pending' for update;
  if not found then raise exception 'Demande introuvable ou déjà traitée. Actualise la liste.'; end if;

  -- Une nomination administrative doit toujours être décidée par le propriétaire,
  -- qu'il s'agisse d'une approbation ou d'un refus.
  if r.requested_role = 'admin' and not public.is_owner() then
    raise exception 'Seul le propriétaire peut décider d’une demande administrateur.';
  end if;
  if r.requested_role not in ('teacher','admin') then
    raise exception 'Rôle demandé invalide.';
  end if;

  select role into old_role from public.profiles where id = r.user_id for update;
  if not found then raise exception 'Le profil associé à cette demande est introuvable.'; end if;

  if p_approve then
    if old_role <> 'student' then
      raise exception 'Le compte a déjà changé de rôle. Actualise la liste des demandes.';
    end if;
    update public.profiles set role = r.requested_role where id = r.user_id and role = 'student';
    if not found then raise exception 'Le rôle du compte a changé pendant le traitement. Réessaie.'; end if;
    new_status := 'approved';
  else
    new_status := 'rejected';
  end if;

  clean_note := left(coalesce(nullif(trim(p_note), ''), ''), 500);
  update public.role_requests
    set status = new_status, reviewed_at = now(), reviewed_by = auth.uid(), decision_note = clean_note
    where id = p_id and status = 'pending';
  if not found then raise exception 'La demande a déjà été traitée par une autre personne.'; end if;

  insert into public.role_change_audit(actor_id, target_user_id, action, previous_role, new_role, request_id, reason)
  values (auth.uid(), r.user_id,
    case when p_approve then 'request_approved' else 'request_rejected' end,
    old_role, case when p_approve then r.requested_role else old_role end, r.id, clean_note);

  insert into public.notifications (user_id, title, body)
  values (r.user_id,
    case when p_approve then 'Demande de rôle approuvée' else 'Demande de rôle refusée' end,
    case when p_approve
      then 'Ton rôle est maintenant ' || case r.requested_role when 'teacher' then 'Formateur' else 'Administrateur' end || '. Reconnecte-toi pour actualiser tes accès.'
      else 'Ta demande de rôle n’a pas été retenue.' || case when clean_note <> '' then ' Motif : ' || clean_note else '' end
    end);
end; $$;

create or replace function public.review_role_request(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.is_owner() then raise exception 'Le propriétaire doit utiliser owner_review_role_request afin de journaliser sa décision.'; end if;
  if not public.is_admin() then raise exception 'Réservé au personnel administratif.'; end if;
  perform public._apply_role_request_decision(p_id, p_approve, '', false);
end; $$;

create or replace function public.owner_review_role_request(p_id uuid, p_approve boolean, p_note text default '') returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_owner() then raise exception 'Action réservée au propriétaire.'; end if;
  perform public._apply_role_request_decision(p_id, p_approve, p_note, true);
end; $$;

-- Fonction interne commune pour toutes les modifications de rôle.
create or replace function public._apply_user_role_change(p_user uuid, p_role text, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare old_role text; owner_count integer; clean_reason text; req record;
begin
  if not public.is_admin() then raise exception 'Réservé au personnel administratif.'; end if;
  if p_role is null or p_role not in ('student','teacher','admin','owner') then raise exception 'Rôle invalide.'; end if;
  if p_user is null then raise exception 'Utilisateur non spécifié.'; end if;

  -- Sérialise les changements de propriétaires pour empêcher deux rétrogradations concurrentes.
  if public.is_owner() then perform pg_advisory_xact_lock(72831, 1); end if;

  select role into old_role from public.profiles where id = p_user for update;
  if not found then raise exception 'Utilisateur introuvable.'; end if;
  if old_role = p_role then raise exception 'Cet utilisateur possède déjà ce rôle.'; end if;

  if not public.is_owner() then
    if p_user = auth.uid() then raise exception 'Tu ne peux pas modifier ton propre rôle.'; end if;
    if p_role in ('admin','owner') then raise exception 'Seul le propriétaire peut attribuer ce rôle.'; end if;
    if old_role in ('admin','owner') then raise exception 'Seul le propriétaire peut modifier un compte administratif.'; end if;
  else
    if p_user = auth.uid() then raise exception 'Pour protéger la session propriétaire, modifie ce rôle depuis un autre compte propriétaire.'; end if;
    if old_role = 'owner' and p_role <> 'owner' then
      select count(*) into owner_count from public.profiles where role = 'owner';
      if owner_count <= 1 then raise exception 'Impossible de retirer le dernier propriétaire.'; end if;
    end if;
  end if;

  clean_reason := left(coalesce(nullif(trim(p_reason), ''), 'Modification de rôle par le propriétaire'), 500);
  update public.profiles set role = p_role where id = p_user;

  -- Les demandes ouvertes sont résolues dans la même transaction.
  for req in
    update public.role_requests
      set status = case when requested_role = p_role then 'approved' else 'rejected' end,
          reviewed_at = now(), reviewed_by = auth.uid(), decision_note = clean_reason
      where user_id = p_user and status = 'pending'
      returning id, status
  loop
    insert into public.role_change_audit(actor_id, target_user_id, action, previous_role, new_role, request_id, reason)
    values (auth.uid(), p_user,
      case when req.status = 'approved' then 'request_approved' else 'request_rejected' end,
      old_role, p_role, req.id, clean_reason);
  end loop;

  insert into public.role_change_audit(actor_id, target_user_id, action, previous_role, new_role, reason)
  values (auth.uid(), p_user, 'role_changed', old_role, p_role, clean_reason);

  insert into public.notifications (user_id, title, body)
  values (p_user, 'Rôle mis à jour',
    'Ton rôle sur KALYTRON Learning est maintenant : ' ||
    case p_role when 'owner' then 'Propriétaire' when 'admin' then 'Administrateur'
      when 'teacher' then 'Formateur' else 'Apprenant' end || '. Reconnecte-toi pour actualiser tes accès.');
end; $$;

create or replace function public.set_user_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.is_owner() then raise exception 'Le propriétaire doit utiliser owner_set_user_role afin de journaliser le motif.'; end if;
  if not public.is_admin() then raise exception 'Réservé au personnel administratif.'; end if;
  perform public._apply_user_role_change(p_user, p_role, 'Modification de rôle par un administrateur');
end; $$;

create or replace function public.owner_set_user_role(p_user uuid, p_role text, p_reason text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_owner() then raise exception 'Action réservée au propriétaire.'; end if;
  if char_length(trim(coalesce(p_reason,''))) < 4 then
    raise exception 'Un motif de quatre caractères minimum est obligatoire pour cette action.';
  end if;
  perform public._apply_user_role_change(p_user, p_role, p_reason);
end; $$;

create or replace function public.owner_role_audit(p_limit integer default 30)
returns table(id bigint, action text, actor_name text, target_name text,
              previous_role text, new_role text, request_id uuid, reason text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_owner() then raise exception 'Historique réservé au propriétaire.'; end if;
  return query
    select a.id, a.action, coalesce(actor.full_name,'Compte supprimé'),
           coalesce(target.full_name,'Utilisateur'), a.previous_role, a.new_role,
           a.request_id, a.reason, a.created_at
    from public.role_change_audit a
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles target on target.id = a.target_user_id
    order by a.created_at desc, a.id desc
    limit greatest(1, least(coalesce(p_limit,30),100));
end; $$;

create or replace function public.owner_governance_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_owner() then raise exception 'Tableau de gouvernance réservé au propriétaire.'; end if;
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'students', (select count(*) from public.profiles where role = 'student'),
    'teachers', (select count(*) from public.profiles where role = 'teacher'),
    'admins', (select count(*) from public.profiles where role = 'admin'),
    'owners', (select count(*) from public.profiles where role = 'owner'),
    'pending_teacher_requests', (select count(*) from public.role_requests where status = 'pending' and requested_role = 'teacher'),
    'pending_admin_requests', (select count(*) from public.role_requests where status = 'pending' and requested_role = 'admin')
  );
end; $$;

create or replace function public.admin_stats() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_admin() then raise exception 'Réservé aux administrateurs.'; end if;
  return jsonb_build_object(
    'users', (select count(*) from public.profiles),
    'students', (select count(*) from public.profiles where role = 'student'),
    'teachers', (select count(*) from public.profiles where role = 'teacher'),
    'admins', (select count(*) from public.profiles where role = 'admin'),
    'owners', (select count(*) from public.profiles where role = 'owner'),
    'pending_roles', (select count(*) from public.role_requests where status = 'pending'),
    'courses', (select count(*) from public.courses),
    'enrollments', (select count(*) from public.enrollments),
    'sessions', (select count(*) from public.live_sessions),
    'certificates', (select count(*) from public.certificates));
end; $$;

-- Liste les salles à fermer automatiquement. Cette RPC est réservée au Worker (service_role).
create or replace function public.list_live_rooms_to_close()
returns table(session_id uuid, room_name text, status text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, s.room_name, s.status
  from public.live_sessions s
  where s.room_closed_at is null
    and (
      s.status in ('ended','cancelled')
      or (s.status in ('scheduled','live')
          and now() >= s.starts_at + make_interval(mins => s.duration_min + 120))
    )
  order by s.starts_at asc
  limit 500;
$$;

-- Clôture les séances dont la fenêtre d'accès est dépassée, dans le périmètre géré par l'appelant.
create or replace function public.close_expired_sessions() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if not public.is_staff() then raise exception 'Réservé au personnel.'; end if;
  update public.live_sessions s
    set status = 'ended'
    where s.status in ('scheduled','live')
      and s.starts_at + make_interval(mins => s.duration_min + 120) < now()
      and public.can_manage_course(s.course_id);
  get diagnostics n = row_count;
  return n;
end; $$;

-- ───────── STOCKAGE DES FICHIERS DE COURS (privé) ─────────
do $$
declare r record;
begin
  for r in
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (
        coalesce(qual, '') ilike '%course-files%'
        or coalesce(with_check, '') ilike '%course-files%'
        or (qual is not null and qual not ilike '%bucket_id%')
        or (with_check is not null and with_check not ilike '%bucket_id%')
      )
  loop
    execute format('drop policy if exists %I on storage.objects', r.policyname);
  end loop;
end $$;
insert into storage.buckets (id, name, public) values ('course-files', 'course-files', false) on conflict (id) do update set public = false;
drop policy if exists "course files read" on storage.objects;
create policy "course files read" on storage.objects for select to authenticated
using (bucket_id = 'course-files' and public.can_read_course_file(name));
drop policy if exists "course files write" on storage.objects;
create policy "course files write" on storage.objects for insert to authenticated
with check (bucket_id = 'course-files' and public.can_write_course_file(name));
drop policy if exists "course files delete" on storage.objects;
create policy "course files delete" on storage.objects for delete to authenticated
using (bucket_id = 'course-files' and public.can_write_course_file(name));
drop policy if exists "course files update" on storage.objects;
create policy "course files update" on storage.objects for update to authenticated
using (bucket_id = 'course-files' and public.can_write_course_file(name))
with check (bucket_id = 'course-files' and public.can_write_course_file(name));

-- ───────── TEMPS RÉEL (chat) ─────────
do $$ begin
  alter publication supabase_realtime add table public.session_messages;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- Fonctions d'autorisation : pas d'exécution anonyme sauf helpers requis par le catalogue public.
revoke all on function public.is_owner() from public, anon;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.can_manage_course(uuid) from public, anon;
revoke all on function public.is_enrolled(uuid) from public, anon;
revoke all on function public.can_manage_session(uuid) from public, anon;
revoke all on function public.can_access_session(uuid) from public, anon;
revoke all on function public.can_join_session(uuid) from public, anon;
revoke all on function public.can_post_session_message(uuid) from public, anon;
revoke all on function public.teaches_user(uuid) from public, anon;
revoke all on function public.can_read_course_file(text) from public, anon;
revoke all on function public.can_write_course_file(text) from public, anon;
grant execute on function public.is_owner() to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_staff() to authenticated;
grant execute on function public.can_manage_course(uuid) to authenticated;
grant execute on function public.can_manage_course(uuid) to anon;
grant execute on function public.is_enrolled(uuid) to authenticated;
grant execute on function public.is_enrolled(uuid) to anon;
grant execute on function public.can_manage_session(uuid) to authenticated;
grant execute on function public.can_access_session(uuid) to authenticated;
grant execute on function public.can_join_session(uuid) to authenticated;
grant execute on function public.can_post_session_message(uuid) to authenticated;
grant execute on function public.teaches_user(uuid) to authenticated;
grant execute on function public.can_read_course_file(text) to authenticated;
grant execute on function public.can_write_course_file(text) to authenticated;

-- Permissions explicites des RPC métier ; les helpers sont appelés par les policies et par le Worker.
revoke all on function public.get_live_session_token_data(uuid) from public, anon;
grant execute on function public.get_live_session_token_data(uuid) to authenticated;
revoke all on function public.submit_quiz(uuid, integer[]) from public, anon;
grant execute on function public.submit_quiz(uuid, integer[]) to authenticated;
revoke all on function public.issue_certificate(uuid) from public, anon;
grant execute on function public.issue_certificate(uuid) to authenticated;
revoke all on function public.notify_course(uuid, text, text) from public, anon;
grant execute on function public.notify_course(uuid, text, text) to authenticated;
revoke all on function public._apply_role_request_decision(uuid, boolean, text, boolean) from public, anon, authenticated;
revoke all on function public.review_role_request(uuid, boolean) from public, anon;
grant execute on function public.review_role_request(uuid, boolean) to authenticated;
revoke all on function public.owner_review_role_request(uuid, boolean, text) from public, anon;
grant execute on function public.owner_review_role_request(uuid, boolean, text) to authenticated;
revoke all on function public._apply_user_role_change(uuid, text, text) from public, anon, authenticated;
revoke all on function public.set_user_role(uuid, text) from public, anon;
grant execute on function public.set_user_role(uuid, text) to authenticated;
revoke all on function public.owner_set_user_role(uuid, text, text) from public, anon;
grant execute on function public.owner_set_user_role(uuid, text, text) to authenticated;
revoke all on function public.owner_role_audit(integer) from public, anon;
grant execute on function public.owner_role_audit(integer) to authenticated;
revoke all on function public.owner_governance_summary() from public, anon;
grant execute on function public.owner_governance_summary() to authenticated;
revoke all on function public.admin_stats() from public, anon;
grant execute on function public.admin_stats() to authenticated;
revoke all on function public.close_expired_sessions() from public, anon;
grant execute on function public.close_expired_sessions() to authenticated;
revoke all on function public.list_live_rooms_to_close() from public, anon, authenticated;
grant execute on function public.list_live_rooms_to_close() to service_role;

-- Premier propriétaire : crée ton compte, puis exécute dans SQL Editor (remplace l'adresse) :
-- update public.profiles
-- set role = 'owner'
-- where id = (select id from auth.users where email = 'VOTRE_EMAIL');
-- Ne partage jamais ce rôle. Le propriétaire pourra ensuite nommer les administrateurs depuis l'interface.

-- Actualise le cache des fonctions et des relations PostgREST/Supabase.
notify pgrst, 'reload schema';
