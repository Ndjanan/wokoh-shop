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
