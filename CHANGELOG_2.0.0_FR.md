# KALYTRON Learning 2.0.0 — journal des changements

- Demandes d’inscription aux formations avec état en attente, approbation/refus côté formateur et verrouillage des contenus tant que l’inscription n’est pas active.
- Correction du traitement des demandes de rôle : le refus ne dépend plus des privilèges du compte ciblé ; l’approbation des demandes privilégiées reste protégée.
- Worker LiveKit avec réponses JSON structurées, contrôles d’origine et messages plus utiles en cas de configuration ou d’accès invalide.
- Éditeur d’évaluation simplifié : QCM, saisie de réponse exacte et classement drag-and-drop ; points configurables par question ; note calculée sur la somme totale N côté SQL.
- Forum, réponses et chat communautaire général en temps réel.
- Inscription Push du navigateur, service worker et webhook de livraison chiffrée via VAPID/Web Push.
- Modération par le propriétaire : suspension à durée limitée, bannissement, rétablissement et suppression Auth. Les contenus de cours liés à un formateur supprimé sont transférés au propriétaire.
- Journaux de sanctions et expiration automatique des suspensions lors de la prochaine connexion.
- Vérification des permissions côté base afin qu’un compte non actif perde l’accès aux cours et classes virtuelles.

## Vérifications

- JavaScript : syntaxe Worker et application validée par `node --check`.
- Suite de contrats et Worker : 21 tests passés.
- Les tests utilisent des services simulés ; une validation réelle nécessite l’application de la migration et les paramètres Cloudflare/Supabase/LiveKit de l’installation.
