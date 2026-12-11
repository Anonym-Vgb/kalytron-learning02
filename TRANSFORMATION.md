# Transformation de l'archive Académie numérique

## Orientation retenue

KALYTRON Learning est une plateforme de cours en ligne et de classes virtuelles, accessible depuis navigateur. L'objectif de déploiement est un coût logiciel de 0 USD/mois dans les quotas des offres gratuites sélectionnées.

## Éléments repris du projet Académie numérique

- Le parcours de création et de publication de cours.
- La structure pédagogique : cours, leçons, ressources, évaluations et suivi.
- Les espaces distincts pour apprenant, formateur, administrateur et propriétaire.
- Les principes de modération, gestion des utilisateurs et gouvernance propriétaire.
- Les notifications internes et les éléments de suivi d'activité.

## Éléments reconstruits pour la pile cible

L'application originale est un backend Flask/SQLite/PostgreSQL avec des pages rendues côté serveur. Cloudflare Workers Free ne fournit pas un serveur WSGI/Flask persistant. Pour garder l'offre gratuite, les parcours sont donc reconstruits dans une interface JavaScript statique, Supabase fournit l'authentification/la base/le stockage privé/le temps réel, et un Worker signe les jetons LiveKit après vérification des droits par Supabase.

## Éléments non importés

Les fonctions de marketplace/tutorat commercial, jetons internes, paiements et autres mécanismes de transaction ne font pas partie de cette édition centrée sur les cours en ligne. Il n'y a pas d'importateur de l'ancienne base SQLite ni de migration des comptes existants : le nouveau projet Supabase démarre avec ses propres comptes.

## Modèle d'autorisation

- `student` : catalogue, inscription, leçons, ressources de cours auxquels il est inscrit, QCM, progression, séances autorisées et chat de ces séances.
- `teacher` : gestion de ses formations, contenu, QCM, annonces, programmation des séances de ses cours et suivi des apprenants concernés.
- `admin` : gestion de la plateforme et traitement des demandes de rôle formateur ; ne peut pas attribuer le rôle admin ou owner.
- `owner` : gouvernance globale, changements de rôle via RPC dédiée, validation des demandes admin, journal d'audit et protection du dernier propriétaire.

Le rôle élevé n'est pas accepté depuis les métadonnées d'inscription. La colonne `profiles.role` ne peut pas être modifiée directement par le navigateur. Les opérations de rôle utilisent les RPC PostgreSQL et les RLS.

## État des vérifications

Les tests Node vérifient la logique de signature du jeton LiveKit avec des réponses Supabase simulées, ainsi que des contrats statiques de sécurité SQL et de l'interface. Ils ne remplacent pas l'exécution du schéma dans un vrai projet Supabase, une connexion à un vrai projet LiveKit ni un déploiement Cloudflare.
