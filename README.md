# KALYTRON Learning

Nouvelle base de plateforme pédagogique : interface responsive, authentification Supabase, catalogue et inscriptions, gestion de formations pour les formateurs, et salles de classe vidéo LiveKit.

## Architecture

- **Frontend** : HTML/CSS/JavaScript natif, servi comme assets statiques Cloudflare.
- **Supabase** : Auth, PostgreSQL et politiques Row Level Security.
- **LiveKit** : classes vidéo, audio et partage d'écran.
- **Cloudflare Workers** : API sécurisée de génération des jetons LiveKit et hébergement des assets.

Aucune clé privée n'est intégrée au frontend.

## 1. Préparer Supabase

1. Crée un projet sur https://supabase.com.
2. Ouvre **SQL Editor** et exécute intégralement `supabase/schema.sql`.
3. Dans **Project Settings > API**, récupère l'URL du projet et la clé `anon` / publishable.
4. Ouvre `public/app.js` et remplace :
   - `https://YOUR_PROJECT_ID.supabase.co`
   - `YOUR_SUPABASE_ANON_KEY`
5. Pour le premier compte administrateur, crée ton compte sur la plateforme, puis exécute dans SQL Editor (en remplaçant l'adresse) :

```sql
update public.profiles
set role = 'admin'
where id = (select id from auth.users where email = 'ton-adresse@email.com');
```

Déconnecte-toi puis reconnecte-toi pour charger le rôle.

> La clé `anon` / publishable peut être présente dans le navigateur. Ne place jamais la clé `service_role` dans `public/app.js`.

## 2. Préparer LiveKit

1. Crée un projet sur https://cloud.livekit.io.
2. Récupère l'URL serveur, l'API key et l'API secret.
3. Les clés LiveKit restent côté Cloudflare Worker : ne les mets jamais dans le frontend ou dans Git.

Le Worker vérifie le jeton de session Supabase avant de générer un jeton LiveKit limité à une salle.

## 3. Déployer sur Cloudflare

Installe Node.js LTS et Wrangler, puis depuis le dossier du projet :

```bash
npm install -g wrangler
wrangler login
```

Ajoute les secrets un par un :

```bash
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_ANON_KEY
npx wrangler secret put LIVEKIT_URL
npx wrangler secret put LIVEKIT_API_KEY
npx wrangler secret put LIVEKIT_API_SECRET
```

Pour chaque commande, colle la valeur correspondante quand Wrangler la demande.

Déploie :

```bash
npx wrangler deploy
```

Le fichier `wrangler.toml` configure le dossier `public` comme assets statiques et `worker.js` comme API Worker.

## 4. Fonctionnalités (v2)

- **Rôles** : apprenant, formateur, administrateur. À l'inscription (ou depuis l'accueil), on peut demander le rôle formateur/administrateur ; la demande disparaît une fois le rôle accordé par un admin.
- **Formateur** : crée/publie/dépublie/supprime *ses* formations (jamais celles des autres), ajoute des leçons (texte, lien, fichier de tout type), programme des classes, crée des QCM, envoie des annonces, suit la progression de ses apprenants.
- **Apprenant** : catalogue, inscription, leçons avec lecteurs intégrés (vidéo, audio, image, PDF, texte, Office, YouTube), progression, QCM corrigés côté serveur, certificat imprimable, notifications.
- **Classes virtuelles LiveKit** : séances liées à un cours, salle ouverte 15 min avant le début, caméra/micro, partage d'écran (formateur), chat en temps réel avec historique, présence et historique des séances.
- **Administrateur** : statistiques, validation des demandes de rôle, changement de rôle des utilisateurs.

## 5. Sécurité (corrigée en v2)

- Le Worker ne génère un jeton LiveKit que pour une **séance** (`session_id`) que Supabase autorise pour cet utilisateur (inscrit au cours ou formateur/admin du cours). Plus aucun nom de salle libre.
- Les apprenants ne peuvent publier que micro et caméra, ne peuvent pas partager l'écran ; seul le formateur du cours est `roomAdmin`.
- Un formateur ne modifie que ses propres cours, leçons, séances, QCM ; les bonnes réponses des QCM ne sont jamais envoyées au navigateur.
- Les fichiers de cours sont dans un bucket Supabase **privé** (`course-files`), lisibles uniquement par les inscrits et le formateur.
- Remarque : les documents Word/Excel/PowerPoint sont affichés via le visionneur Office en ligne de Microsoft (lien signé valable 1 h). Retire cette ligne dans `public/features.js` (`media()`) si tu ne le souhaites pas.

## 6. Mise à jour depuis la v1

1. Réexécute `supabase/schema.sql` en entier (il est idempotent). Si une erreur apparaît, copie-la-moi.
2. Redéploie : `npx wrangler deploy`.
3. Les anciennes séances sans cours ne seront plus visibles des apprenants : recrée-les depuis « Gestion des cours ».

## 7. Limites connues

Pas de paiement (volontairement séparé), pas de rappels automatiques par e-mail/SMS (les notifications sont dans l'application), pas d'enregistrement vidéo des séances. Teste sur plusieurs appareils avant l'ouverture publique.

## Arborescence

```text
public/ (index.html, styles.css, app.js, features.js)
supabase/schema.sql
worker.js
wrangler.toml
```
