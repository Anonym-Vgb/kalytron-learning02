-- Diagnostic non destructif des privilèges propriétaire KALYTRON Learning.
-- Remplace l'adresse e-mail avant exécution.

-- 1) Le profil du propriétaire doit exister et avoir role = owner.
select p.id, u.email, p.role, p.created_at
from public.profiles p
join auth.users u on u.id = p.id
where lower(u.email) = lower('ton-adresse@email.com');

-- 2) Les RPC propriétaires doivent exister et être exécutables par authenticated.
select p.oid::regprocedure as function_name,
       p.prosecdef as security_definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('owner_set_user_role','owner_review_role_request','owner_role_audit','owner_governance_summary')
order by p.proname;

-- 3) Le navigateur ne doit PAS avoir de droit UPDATE direct sur profiles.role.
select has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') as direct_role_update_allowed;

-- 4) L'historique doit être protégé par RLS et ne pas être lisible en anonyme.
select c.relname as table_name, c.relrowsecurity as rls_enabled,
       has_table_privilege('anon', 'public.role_change_audit', 'SELECT') as anon_can_read,
       has_table_privilege('authenticated', 'public.role_change_audit', 'SELECT') as authenticated_has_select_grant
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'role_change_audit';

-- 5) Dernières décisions (à exécuter en étant connecté comme propriétaire dans l'application
-- via RPC owner_role_audit ; cette requête directe n'est pas destinée à un compte apprenant).
select id, actor_id, target_user_id, action, previous_role, new_role, reason, created_at
from public.role_change_audit
order by created_at desc
limit 20;
