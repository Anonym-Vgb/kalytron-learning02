# KALYTRON Learning 2.0.0 — mise à niveau

Cette livraison fait évoluer l’édition gratuite déjà installée (Cloudflare Worker + Supabase + LiveKit). Elle ajoute le contrôle des inscriptions aux formations, une communauté, trois types d’évaluations, la modération propriétaire et les notifications Push.

> **Important :** ce paquet est une mise à niveau de la base `kalytron-learning-free` créée avec `supabase/schema.sql` de l’édition gratuite précédente. Il ne faut ni réinitialiser le projet Supabase, ni réexécuter le schéma initial. Exécute uniquement `supabase/upgrade_2_0_0.sql`, une seule fois.

## Nouveautés

### Inscriptions aux formations
- Un apprenant clique sur **Demander l’accès à la formation**.
- La demande est enregistrée à l’état `pending`.
- Le formateur la retrouve dans **Suivi des apprenants**, puis l’approuve ou la refuse avec un motif.
- Tant que la demande n’est pas approuvée, les leçons, ressources, évaluations et annonces du cours restent inaccessibles. Les inscriptions déjà actives restent actives.
- Une demande refusée peut être renvoyée.

### Classes virtuelles
- Le Worker valide l’utilisateur, l’accès à la séance et la fenêtre horaire avant de signer le jeton LiveKit.
- Les erreurs du Worker sont maintenant renvoyées en JSON explicite (HTTP, configuration, authentification, droits ou accès horaire) au lieu d’un message générique « Réponse invalide ».
- Les apprenants non inscrits ou non approuvés ne reçoivent pas de jeton.

### Gouvernance et modération
- La validation et le refus des demandes de rôle ont des contrôles distincts : un refus ne nécessite plus de promouvoir ou rétrograder le compte visé.
- L’approbation d’un compte déjà administrateur/propriétaire, ou l’attribution du rôle administrateur, reste réservée au propriétaire.
- Le propriétaire peut suspendre temporairement, bannir, rétablir ou supprimer un compte.
- Les contenus pédagogiques d’un formateur supprimé (formations, séances, ressources et annonces) sont transférés au propriétaire pour préserver les références et éviter de casser les cours.
- Les suspensions expirent automatiquement : après la date prévue, le compte retrouve son état actif lors de sa prochaine connexion.
- Un journal des sanctions est visible dans le Centre propriétaire. Les comptes propriétaires sont protégés contre les sanctions et la suppression depuis cette interface.

### Évaluations simplifiées
L’éditeur ne demande plus de JSON. Une question se remplit directement avec :

1. **Type** : QCM, réponse exacte ou remise en ordre.
2. **Question** : l’énoncé.
3. **Options / éléments** : une proposition par ligne (pour QCM et classement).
4. **Réponse attendue** : une option, une réponse texte ou l’ordre exact des éléments.
5. **Points accordés** : nombre de points attribués à cette question.

Types disponibles :
- **QCM** : choix parmi les propositions.
- **Réponse exacte** : saisie de la réponse. La comparaison ignore les majuscules/minuscules et les espaces au début/à la fin.
- **Glisser-déposer** : l’apprenant réordonne les éléments ; des flèches restent disponibles sur mobile.

La note maximale **N** est la somme des points de toutes les questions. Le résultat est affiché sous la forme `points obtenus / N`, et le calcul est effectué par PostgreSQL, pas dans le navigateur.

### Communauté et notifications
- Forum avec sujets et réponses.
- Chat général en direct, distinct du chat de chaque classe virtuelle.
- Notifications Push sur les navigateurs compatibles, après autorisation explicite de l’utilisateur.
- Le forum et le chat sont réservés aux comptes actifs connectés.

## Procédure de mise à niveau

### 1. Sauvegarder
Dans GitHub, conserve une copie de l’état actuel du dépôt avant de remplacer les fichiers. Ne supprime pas le projet Supabase et ne recrée pas le Worker.

### 2. Appliquer la migration Supabase
1. Ouvre le projet Supabase **kalytron-learning-free**.
2. Ouvre **SQL Editor** et crée une nouvelle requête.
3. Copie tout le contenu de `supabase/upgrade_2_0_0.sql` et exécute-le une seule fois.
4. Attends le message de succès. En cas d’erreur SQL, arrête-toi et conserve le message complet ; ne relance pas plusieurs fois à l’aveugle.

Cette migration conserve les comptes, cours, leçons, inscriptions et séances existants. Elle ajoute les colonnes et tables nécessaires.

### 3. Mettre à jour le dépôt GitHub sans écraser la configuration Supabase
1. Décompresse `KALYTRON_Learning_2.0.0_MAJ.zip` dans un dossier temporaire.
2. Copie les nouveaux fichiers à la racine du dépôt GitHub local, en remplaçant les anciens fichiers.
3. **Ne remplace pas `public/config.js` par la version modèle du ZIP.** Garde ton fichier actuel qui contient déjà ton URL Supabase et ta clé publique.
4. Dans ton `public/config.js` actuel, ajoute ou mets à jour cette propriété dans `window.KALYTRON_CONFIG` :

```js
VAPID_PUBLIC_KEY: "BJxkN40hAWIF_8jkDNZRr0N0ypqZQWqzB2AjVf_TCLZW5jOWEOt0LmQ3sgxhXQ9T8-H0OYY0pe7bjfpFtRvc8mc"
```

Ne crée pas une deuxième déclaration `window.KALYTRON_CONFIG`. Il faut simplement ajouter la propriété dans l’objet existant. Laisse `API_BASE_URL` vide si le site et le Worker sont sur le même domaine Cloudflare.

5. Ouvre GitHub Desktop, vérifie les changements, puis **Commit** et **Push origin**. L’intégration Git Cloudflare doit lancer le redéploiement automatiquement.

### 4. Configurer les variables et secrets Cloudflare
Dans **Workers & Pages → kalytron-learning-free → Settings → Variables and Secrets**, conserve les valeurs déjà présentes et ajoute/vérifie les éléments ci-dessous. Les secrets ne doivent jamais être copiés dans GitHub ni dans `public/config.js`.

| Nom | Type Cloudflare | Valeur |
|---|---|---|
| `APP_ORIGIN` | Variable | URL exacte du Worker, par exemple `https://kalytron-learning-free.<ton-compte>.workers.dev` |
| `SUPABASE_URL` | Variable | URL du projet `kalytron-learning-free` |
| `SUPABASE_ANON_KEY` | Secret ou variable | clé publique anon/publishable déjà utilisée par l’application |
| `SUPABASE_SERVICE_ROLE_KEY` | **Secret** | clé `service_role` du projet Supabase ; jamais dans le navigateur |
| `LIVEKIT_WS_URL` | Variable | URL WebSocket `wss://...` de ton projet LiveKit |
| `LIVEKIT_API_KEY` | Secret | API Key LiveKit |
| `LIVEKIT_API_SECRET` | **Secret** | API Secret LiveKit |
| `VAPID_PUBLIC_KEY` | Variable | même clé publique que dans `public/config.js` ci-dessus |
| `VAPID_PRIVATE_JWK` | **Secret** | contenu du fichier privé `KALYTRON_PUSH_PRIVATE_JWK.txt` fourni séparément |
| `PUSH_WEBHOOK_SECRET` | **Secret** | contenu du fichier `KALYTRON_PUSH_WEBHOOK_SECRET.txt` fourni séparément |
| `VAPID_SUBJECT` | Variable | un contact réel au format `mailto:ton-adresse@domaine.tld` |

Pour récupérer la clé `service_role`, ouvre les paramètres API du projet Supabase. Selon l’interface affichée, elle peut être présentée comme clé secrète/service role. Copie-la directement dans le champ **Secret** Cloudflare. Ne me l’envoie pas.

Le secret `VAPID_PRIVATE_JWK` est une chaîne JSON complète : copie le contenu du fichier tel quel, accolades comprises. Pour `PUSH_WEBHOOK_SECRET`, copie la ligne du fichier fourni. Utilise une adresse e-mail de contact que tu contrôles pour `VAPID_SUBJECT`.

Enregistre les secrets puis déclenche un nouveau déploiement du Worker si Cloudflare ne l’a pas fait automatiquement.

### 5. Brancher les Push à Supabase
Les notifications internes fonctionnent sans Push. Pour recevoir aussi des alertes lorsque le navigateur n’est pas ouvert :

1. Dans Supabase, ouvre **Database → Webhooks** (ou **Database Webhooks**).
2. Crée un webhook sur la table `public.notifications`.
3. Événement : **INSERT** uniquement.
4. Méthode : **POST**.
5. URL : `https://<URL-EXACTE-DU-WORKER>/api/push/webhook`.
6. Ajoute l’en-tête HTTP personnalisé `x-kalytron-webhook-secret` avec exactement la même valeur que `PUSH_WEBHOOK_SECRET` configurée dans Cloudflare.
7. Enregistre le webhook.

Ensuite, connecte-toi au site, ouvre **Notifications**, puis clique **Activer les notifications push** et accepte la demande du navigateur. Le site doit être ouvert en HTTPS ; les Push dépendent aussi du navigateur et de ses réglages d’économie d’énergie.

## Tests après déploiement

1. **Inscription** : avec un compte apprenant distinct, demande l’accès à une formation publiée. Le contenu doit rester verrouillé. Avec le compte formateur, ouvre **Suivi des apprenants** et approuve la demande. Recharge ensuite la session de l’apprenant : le cours doit être accessible.
2. **Classe virtuelle** : programme une séance à venir. Vérifie que les variables LiveKit et `APP_ORIGIN` existent dans le Worker. Teste avec un apprenant dont l’inscription est approuvée. Les erreurs éventuelles sont maintenant détaillées à l’écran.
3. **Gouvernance** : teste le refus d’une demande puis l’approbation d’une demande formateur. Une demande concernant un compte déjà privilégié ou le rôle admin doit être traitée par le propriétaire.
4. **Évaluation** : crée une question QCM à 2 points, une réponse exacte à 3 points et un classement à 5 points. La note maximale attendue est `10`. Teste une bonne réponse et une mauvaise réponse pour chacun des trois types.
5. **Communauté** : publie un sujet dans Forum, réponds-y, puis envoie un message dans Chat général depuis un autre compte.
6. **Push** : autorise les Push depuis deux navigateurs/comptes de test, puis provoque une notification (par exemple une demande d’inscription). Vérifie l’apparition de l’alerte système.
7. **Modération** : commence par une suspension courte sur un compte de test. Vérifie le journal propriétaire. Évite de tester la suppression sur un compte qui contient des données importantes.

## Vérifications réalisées sur le paquet

- `node --check worker.js` : réussi.
- `node --check public/app.js` : réussi.
- `node --test` : **21 tests réussis, 0 échec**.
- Le test Push vérifie le contrôle du webhook, le chiffrement de la charge utile et l’appel du point de terminaison de Push simulé.

Ces tests sont des tests locaux avec services simulés. Ils ne remplacent pas un test sur tes vrais comptes Supabase, Cloudflare et LiveKit. Les fonctionnalités distantes dépendront de l’exécution de la migration et de la configuration des secrets/webhook décrites ci-dessus.
