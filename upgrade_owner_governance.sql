-- Migration ciblée : gouvernance propriétaire KALYTRON Learning.
-- À utiliser sur une base disposant déjà des tables/procédures de KALYTRON v2.
-- Idempotente : peut être relancée sans supprimer les comptes ou cours.
-- Sauvegarde Supabase recommandée avant exécution.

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


alter table public.role_change_audit enable row level security;
drop policy if exists "role audit owner read" on public.role_change_audit;
create policy "role audit owner read" on public.role_change_audit for select to authenticated
using (public.is_owner());
revoke all on table public.role_change_audit from anon, authenticated;
grant select on public.role_change_audit to authenticated;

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

-- Actualise le cache des fonctions et des relations PostgREST/Supabase.
notify pgrst, 'reload schema';
