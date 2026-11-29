# Architecture technique

## Flux entrant WhatsApp
Zernio webhook -> API Worker -> validation HMAC -> enregistrement idempotent en base -> Cloudflare Queue -> moteur conversationnel -> Zernio Inbox API.

## Flux sortant
Le moteur décide de répondre seulement si le message est admissible et si le bot est actif. Les envois doivent utiliser une clé d'idempotence et respecter les limites WhatsApp.

## Isolation
Chaque ligne métier contient `business_id`. Le backend doit dériver le commerçant depuis le JWT authentifié, jamais depuis un `business_id` arbitraire fourni par le navigateur. Les politiques RLS ajoutent une seconde barrière.

## Autorisations
Le rôle de l'utilisateur dans l'entreprise est lu en base (`business_users`) et vérifié côté serveur. Ne jamais se fier à un rôle envoyé par le client.

## Fournisseurs
L'adaptateur Zernio doit isoler les détails API et valider les réponses côté serveur. Les secrets ne sont jamais envoyés au frontend.
