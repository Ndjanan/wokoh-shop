# Configuration Supabase Auth (connexion téléphone + OTP ou e-mail)

Le front (IA-4) utilise `supabase-js` ; l'API Workers ne fait que **vérifier** le JWT reçu.

## À configurer dans le tableau de bord Supabase
1. **Authentication > Providers > Email** : activé. Choisir « code à 6 chiffres » (OTP) plutôt que lien magique si le front le gère.
2. **Authentication > Providers > Phone** : activé, avec un fournisseur SMS. Fournisseurs natifs : Twilio, Twilio Verify, MessageBird, Vonage, Textlocal (WhatsApp disponible seulement via Twilio/Twilio Verify, d'après la doc). Aucun n'est garanti pour le Cameroun : voir `QUESTIONS_OUVERTES.md`.
3. **Authentication > SMTP** : configurer un SMTP personnalisé pour la production. Le service d'e-mail par défaut est limité (2 e-mails/heure, usage d'essai uniquement).
4. **Authentication > Sign In / Providers** : **désactiver « Allow anonymous sign-ins »** (l'API les refuse de toute façon).
5. **Authentication > Rate Limits** et **Attack Protection (CAPTCHA)** : activer Cloudflare Turnstile ou hCaptcha pour limiter l'abus d'envoi d'OTP (coût SMS).
6. **Authentication > URL Configuration** : *Site URL* = domaine du dashboard ; ajouter `http://localhost:5173` en redirection autorisée pour le dev.
7. **Project Settings > JWT Keys** : migrer vers les clés de signature asymétriques (si ce n'est pas déjà fait) pour que l'API vérifie les jetons localement via `/auth/v1/.well-known/jwks.json`.
8. Durée de vie du jeton d'accès : laisser 1 h (défaut).

## Flux
1. Le commerçant saisit son numéro (le front le normalise en E.164) ou son e-mail → `signInWithOtp`.
2. Il saisit le code → `verifyOtp` → session (JWT).
3. Le front appelle l'API avec `Authorization: Bearer <access_token>`.
4. À la **première** connexion, le trigger crée le `profile`. Le propriétaire est rattaché à son entreprise automatiquement si son e-mail correspond à celui donné à `npm run new-client --owner-email` (sinon `403`).

## En local
`supabase start` puis `supabase db reset` applique migrations + `seed.sql` (comptes de démo, mot de passe `Demo-2026!`). Les e-mails sont capturés par Mailpit (URL affichée par `supabase status`).
