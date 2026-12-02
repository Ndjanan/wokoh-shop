# Zernio : un compte (et des clés) par client

Chaque client a **son propre compte Zernio**, donc sa propre clé API et son propre secret de webhook. Rien n'est partagé entre clients.

1. Créer/ouvrir le compte Zernio du client ; récupérer sa **clé API** et définir un **secret de webhook**.
2. Les poser dans le Worker du client : `wrangler secret put ZERNIO_API_KEY` et `ZERNIO_WEBHOOK_SECRET` (commandes dans `NEXT_STEPS.md`).
3. Dans Zernio, déclarer le webhook : `https://<slug>-api.<sous-domaine>.workers.dev/webhooks/zernio` (même secret). Le Worker vérifie la signature HMAC (`X-Zernio-Signature`) sur le corps brut avant toute écriture ; événements dédoublonnés (`webhook_events`).
4. Dans le tableau de bord du client : **Paramètres → WhatsApp → Connecter** (le moteur ouvre le parcours de connexion Zernio ; le numéro/compte est enregistré dans `whatsapp_accounts`, unique par compte Zernio).
5. Tester : envoyer un message au numéro ; il doit apparaître dans *Conversations*.

## À vérifier au premier branchement réel (non testable sans compte)
Le code est écrit d'après la documentation Zernio mais **n'a jamais été exécuté contre un vrai compte**. Les points marqués `À VÉRIFIER (doc)` dans `apps/api/src/whatsapp/` et `docs/handoffs/QUESTIONS_IA2.md` (forme exacte de la création de profil, en-têtes de webhook, valeur de `metadata.source` pour la prise de main humaine, langue des modèles) sont à confirmer avec un vrai envoi.

## Règles Meta à respecter
Fenêtre de 24 h pour répondre librement ; au-delà, modèles approuvés (`docs/TEMPLATES_WHATSAPP.md`) ; STOP honoré ; coût des conversations à décider (`docs/COUTS.md`).

## Numéro déjà connecté chez Zernio : liaison automatique
Pas besoin de SQL ni de reconnecter le numéro. Dans **Paramètres**, l'ouverture de la page (ou le bouton « Connecter mon WhatsApp ») interroge Zernio :
si un compte WhatsApp actif existe déjà, il est relié automatiquement à ce commerce (`whatsapp_accounts`), sans repasser par Meta.
Règle de prudence : on ne relie que le compte déjà lié à ce bot, ou l'**unique** compte WhatsApp actif non lié à un autre commerce. S'il y en a plusieurs, on ne devine pas : parcours de connexion normal.
Il reste à déclarer le webhook dans Zernio (`<URL du Worker>/webhooks/zernio`, même secret que `ZERNIO_WEBHOOK_SECRET`) puis à allumer l'assistant.

## Webhook : réparation automatique
Zernio **désactive un webhook après 10 échecs consécutifs** (ex. Worker pas encore déployé, secret erroné) : l'assistant ne reçoit alors plus rien (`webhook_events` vide).
Le tableau de bord vérifie/répare ce webhook tout seul : à l'ouverture de **Paramètres** (numéro connecté, au plus 1×/heure), à la liaison du numéro, et via le bouton
« L'assistant ne répond pas ? Réparer la réception des messages » (`POST /api/business/whatsapp/webhook`). Il crée le webhook s'il manque, ou le réactive avec le bon secret et les bons événements.
Prérequis : les secrets `ZERNIO_API_KEY` et `ZERNIO_WEBHOOK_SECRET` du Worker.
