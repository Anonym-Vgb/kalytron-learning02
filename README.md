# KALYTRON Learning — version 2.1.0

Plateforme de formation avec authentification Supabase, catalogue, inscriptions, espace formateur, contenus pédagogiques, évaluations, certificats, notifications et classes virtuelles LiveKit.

## Version 2.1.0 — Gouvernance propriétaire

Cette version corrige le flux d'approbation et de changement de rôle. Elle ajoute une migration ciblée, un diagnostic SQL, une console de gouvernance propriétaire et un journal d'audit. Consulte `RAPPORT_GOUVERNANCE_PROPRIETAIRE.md`.

## Architecture

- **Frontend** : HTML, CSS et JavaScript natif, servi comme assets Cloudflare.
- **Supabase** : Auth, PostgreSQL, Row Level Security (RLS), Storage privé et Realtime.
- **LiveKit** : audio, caméra et partage d'écran.
- **Cloudflare Worker** : vérification de l'identité, contrôle des droits de séance, génération des jetons, fermeture effective des salles et tâche planifiée de nettoyage des salles expirées.

La clé `service_role` et la clé secrète LiveKit ne doivent jamais être placées dans le frontend. La clé `SUPABASE_SERVICE_ROLE_KEY` est utilisée exclusivement par la tâche planifiée du Worker pour fermer les salles expirées ; elle doit être enregistrée comme secret Cloudflare. Tu peux y mettre la nouvelle clé secrète Supabase (`sb_secret_…`) ou l'ancienne clé `service_role` si elle est encore activée.

## 1. Rôles et privilèges

| Rôle | Droits |
|---|---|
| Apprenant | Voir le catalogue, s'inscrire, accéder aux cours auxquels il est inscrit, suivre les leçons, passer les QCM, obtenir ses certificats et rejoindre les séances auxquelles il est inscrit. |
| Formateur | Tous les droits d'apprenant et gestion de ses propres formations, leçons, séances, QCM, annonces et suivi des apprenants. Il ne peut pas modifier les formations d'un autre formateur. |
| Administrateur | Gestion globale des formations, utilisateurs non administrateurs, demandes de rôles, séances, statistiques et contenus. Il ne peut pas nommer ou modifier un administrateur ou un propriétaire. |
| **Propriétaire** | Contrôle global de la plateforme : tous les droits administrateur, gestion des comptes administrateurs et attribution/révocation du rôle propriétaire. Le dernier propriétaire ne peut pas être rétrogradé. Les décisions sont inscrites dans un journal d’audit. |

Un utilisateur ne peut jamais s'attribuer lui-même un rôle privilégié depuis le navigateur. Le rôle propriétaire s'attribue uniquement depuis Supabase SQL Editor ou par un propriétaire déjà connecté.

## 2. Préparer Supabase

1. Ouvre le projet Supabase.
2. Dans **SQL Editor**, exécute intégralement `supabase/schema.sql`. Le script met à niveau les tables, les rôles, les règles RLS, les fonctions RPC et les règles du stockage sans supprimer les données métier.
3. Dans **Project Settings > API**, vérifie l'URL du projet et la clé publique `anon` / publishable configurées dans `public/app.js`.
4. Crée ton compte depuis la plateforme et confirme ton adresse e-mail si la confirmation est activée.
5. Dans SQL Editor, attribue le rôle propriétaire à ton compte. Remplace l'adresse par celle utilisée pour l'inscription :

```sql
update public.profiles
set role = 'owner'
where id = (
  select id from auth.users
  where lower(email) = lower('ton-adresse@email.com')
);
```

Vérifie que la requête a modifié exactement une ligne. Déconnecte-toi puis reconnecte-toi sur KALYTRON Learning. Le menu **Administration** devient accessible avec le rôle **Propriétaire**.

> Ne donne pas le rôle propriétaire à un compte qui ne doit pas contrôler toute la plateforme. Il est possible d'avoir plusieurs propriétaires, mais conserve au moins un propriétaire de confiance.

## 3. Préparer LiveKit

1. Crée un projet sur [LiveKit Cloud](https://cloud.livekit.io).
2. Récupère l'URL du serveur, l'API key et l'API secret.
3. Garde ces valeurs côté Worker uniquement.

Le Worker exige maintenant un `session_id`, puis appelle `get_live_session_token_data` dans Supabase avec le jeton de l'utilisateur. Cette fonction SQL vérifie l'inscription ou le rôle de gestionnaire avant de retourner le nom de salle. Le client ne peut pas choisir le nom de salle ou ses permissions.

- Un apprenant peut publier caméra et micro, recevoir les flux et utiliser le chat applicatif.
- Un formateur responsable du cours, un administrateur ou un propriétaire peut publier tous les médias, partager l'écran et administrer la salle.
- Les séances annulées, terminées, trop tôt ou hors de leur fenêtre sont refusées pour tous les rôles. Le jeton expire à la fin de cette fenêtre.
- Le formateur responsable, l'administrateur ou le propriétaire peut terminer ou annuler une séance ; le Worker met à jour Supabase puis appelle `RoomService/DeleteRoom` pour déconnecter les participants déjà présents. Cette opération utilise le nom de salle récupéré dans la base, jamais celui du navigateur.
- Une tâche Cloudflare s'exécute toutes les cinq minutes : elle ferme également les salles dont la fenêtre est dépassée, puis marque la fermeture en base. En cas d'indisponibilité de LiveKit, elle réessaie au prochain passage.

## 4. Déployer sur Cloudflare

Depuis le dossier du projet :

```bash
npm install -g wrangler
wrangler login
```

Configure les secrets (valeurs demandées une par une) :

```bash
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put LIVEKIT_URL
npx wrangler secret put LIVEKIT_API_KEY
npx wrangler secret put LIVEKIT_API_SECRET
```

Puis déploie :

```bash
npx wrangler deploy
```

Le schéma Supabase doit être exécuté avant le déploiement du Worker corrigé, car celui-ci utilise les fonctions SQL `get_live_session_token_data` et `list_live_rooms_to_close`. Le Worker doit être redéployé pour activer les routes `/api/livekit/token`, `/api/livekit/end` et la tâche cron de fermeture automatique. Le secret `SUPABASE_SERVICE_ROLE_KEY` est nécessaire pour cette dernière ; sans lui, les classes restent protégées mais la fermeture automatique périodique ne peut pas fonctionner.

## 5. Fonctionnalités présentes

- **Formations** : catalogue, recherche, inscriptions, création, publication, dépublication et suppression selon les droits.
- **Leçons et ressources** : texte, lien, fichier, lecteurs intégrés et progression individuelle.
- **Évaluations** : QCM à choix multiples, validation des réponses côté serveur et bonnes réponses masquées aux apprenants.
- **Certificats** : délivrance après achèvement de toutes les leçons publiées et réussite de chaque QCM à au moins 50 %.
- **Classes virtuelles** : programmation par formation, notifications, ouverture 15 minutes avant le début, salle LiveKit, chat avec historique, présence, annulation et historique complet avec pagination.
- **Notifications** : nouvelles séances, annonces des formateurs, décisions de demandes de rôle et changements de rôle.
- **Administration** : statistiques, demandes de rôle, gestion des rôles et supervision des utilisateurs.
- **Gouvernance propriétaire** : centre de commandement, compteurs par rôle, recherche paginée des utilisateurs, décisions réservées au propriétaire et historique d'audit consultable.
- **Stockage** : bucket `course-files` privé ; lecture réservée aux inscrits et aux personnes qui gèrent le cours.

## 6. Points de sécurité importants

- Les anciennes policies RLS des tables de la plateforme sont supprimées avant d'être recréées, car plusieurs policies permissives se cumulent avec un OR dans PostgreSQL.
- Les formateurs ne gèrent que les cours dont `created_by` correspond à leur compte.
- Seuls les propriétaires peuvent attribuer le rôle administrateur ou propriétaire.
- Le rôle ne peut pas être modifié directement depuis le navigateur ; les changements passent par des fonctions RPC dédiées et contrôlées (`owner_set_user_role`, `owner_review_role_request`).
- Le propriétaire dispose d'un centre de gouvernance avec recherche des comptes, synthèse des rôles, motif obligatoire lors d'un changement de rôle et journal des décisions.
- Toute demande de rôle Administrateur — approbation comme refus — est réservée au propriétaire. Les administrateurs peuvent traiter les demandes Formateur.
- Les colonnes `reviewed_at`, `reviewed_by` et `decision_note` conservent le traitement des demandes. La table `role_change_audit` conserve l'auteur, la cible, les rôles avant/après, le motif et l'horodatage.
- Les droits SQL directs sur `profiles.role` restent volontairement retirés : seul le code SQL `SECURITY DEFINER` validé peut modifier un rôle. La RLS ne remplace donc pas l'autorisation métier.
- Le nom de salle LiveKit est généré côté base de données et conservé lors des mises à jour.
- Les jetons LiveKit sont générés uniquement après vérification Supabase ; ils expirent à la fin de la fenêtre de la séance (durée prévue + marge de fermeture). La tâche cron ferme aussi les connexions déjà établies, car l'expiration du jeton ne suffit pas à interrompre une connexion active.
- Les bonnes réponses QCM ne sont pas accessibles par une requête normale du navigateur.
- Les fichiers de cours restent dans un bucket privé. Les liens signés expirent après une heure.

## 7. Limites

- Pas de paiement intégré.
- Pas de rappels automatiques par e-mail ou SMS ; les notifications sont internes à l'application.
- Pas d'enregistrement vidéo des classes virtuelles.
- Les documents Word, Excel et PowerPoint utilisent le visionneur Office en ligne de Microsoft ; leur affichage dépend de la disponibilité de ce service.
- Les vidéos et fichiers externes restent soumis à la disponibilité de leur hébergeur.

## 8. Mise à jour

1. Sauvegarde le projet Supabase (et exporte les données importantes) avant une migration en production.
2. Exécute le nouveau `supabase/schema.sql` intégralement dans Supabase SQL Editor.
3. Vérifie qu'aucune erreur SQL n'est affichée.
4. Déploie le Worker avec `npx wrangler deploy`.
5. Exécute `supabase/diagnostic_owner_permissions.sql` après avoir remplacé l'adresse e-mail pour vérifier le rôle, les RPC et les privilèges.
6. Vérifie dans Supabase que le profil est bien `owner` et que les nouvelles RPC existent (voir la section « Vérifications propriétaire » ci-dessous).
7. Déconnecte-toi puis reconnecte-toi pour recharger ton rôle ; fais aussi un rechargement forcé du navigateur (`Ctrl` + `Maj` + `R`) pour charger les nouveaux scripts.
8. Teste les accès avec un compte apprenant, un compte formateur, un compte administrateur et le propriétaire avant d'ouvrir la plateforme.

## Vérifications propriétaire

Dans Supabase > SQL Editor, remplace l'adresse puis vérifie que le compte a bien le rôle propriétaire :

```sql
select p.id, u.email, p.role
from public.profiles p
join auth.users u on u.id = p.id
where lower(u.email) = lower('ton-adresse@email.com');
```

Le résultat doit contenir exactement une ligne avec `role = 'owner'`. Tu peux aussi vérifier que les fonctions d'administration ont été installées :

```sql
select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in (
    'owner_set_user_role', 'owner_review_role_request',
    'owner_role_audit', 'owner_governance_summary'
  )
order by routine_name;
```

Quatre fonctions doivent apparaître. Dans l'interface, ouvre **Administration** : le propriétaire doit voir le centre de gouvernance, les demandes, la recherche des utilisateurs et l'historique. Après chaque test de changement de rôle, l'événement correspondant doit apparaître dans le journal.

> Important : exécuter le SQL ne transforme pas automatiquement le compte courant en propriétaire. L'attribution initiale doit être faite depuis SQL Editor par un opérateur de confiance, puis il faut se déconnecter/reconnecter dans KALYTRON. Ne partage jamais le rôle propriétaire.

## Arborescence

```text
public/
  index.html
  styles.css
  app.js
  features.js
supabase/
  schema.sql
  upgrade_owner_governance.sql
  diagnostic_owner_permissions.sql
worker.js
wrangler.toml
README.md
```
