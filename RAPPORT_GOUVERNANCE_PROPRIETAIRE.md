# Rapport de mise à niveau — Gouvernance propriétaire KALYTRON Learning

## Référence utilisée

L'archive `-Academie-numerique00-main.zip` a été étudiée comme référence. Les idées reprises sont le centre de commandement propriétaire, la séparation nette entre les décisions propriétaire et administrateur, la traçabilité des décisions, la recherche de comptes et l'obligation d'un motif pour les actions sensibles. Les modules commerciaux, portefeuille et paiements de l'Académie n'ont pas été importés car ils ne correspondent pas au périmètre actuel de KALYTRON Learning.

## Correctifs

- Ajout d'un journal SQL `role_change_audit` protégé par RLS ; lecture réservée au propriétaire.
- Ajout des champs `reviewed_at`, `reviewed_by`, `decision_note` à `role_requests`.
- Ajout de RPC propriétaires explicites : `owner_review_role_request`, `owner_set_user_role`, `owner_role_audit`, `owner_governance_summary`.
- Conservation de `review_role_request` et `set_user_role` pour les administrateurs non propriétaires, avec permissions réduites : les administrateurs ne peuvent pas accorder ou refuser une demande Administrateur ni attribuer les rôles Administrateur/Propriétaire.
- Un propriétaire ne peut pas modifier son propre rôle depuis l'interface ; il ne peut pas rétrograder le dernier propriétaire.
- Les décisions sont transactionnelles et verrouillées afin de réduire les conflits quand deux réviseurs agissent en même temps.
- L'interface demande une confirmation, exige un motif pour les changements manuels du propriétaire, affiche les comptes par rôle, propose une recherche et rend l'historique des décisions consultable.
- Aucun `UPDATE` direct sur `profiles.role` n'est accordé au client : les changements doivent passer par les RPC sécurisées.

## Tests locaux effectués

- `node --check public/app.js` : réussi.
- `node --check public/features.js` : réussi.
- Contrôle statique des références aux nouvelles RPC, politiques RLS, colonnes, grants et noms de fonctions : réussi.
- Vérification structurelle SQL : blocs dollar-quotés et parenthèses équilibrés.

## Limites

- Aucun accès au projet Supabase réel n'a été fourni ; les migrations n'ont pas été exécutées sur la base distante.
- Aucun test authentifié réel avec les quatre rôles n'a pu être effectué.
- Le déploiement Cloudflare et les essais navigateur en production restent à faire.

## Déploiement recommandé

1. Sauvegarder la base Supabase.
2. Exécuter l'intégralité de `supabase/schema.sql` dans SQL Editor.
3. Vérifier que les quatre nouvelles RPC propriétaire existent.
4. Vérifier que le compte du propriétaire a `profiles.role = 'owner'`.
5. Déployer le Worker avec `npx wrangler deploy` (la logique LiveKit n'a pas été modifiée dans cette mise à jour).
6. Se déconnecter/reconnecter puis tester les demandes Formateur et Administrateur ainsi que les changements de rôles sur des comptes de test.
