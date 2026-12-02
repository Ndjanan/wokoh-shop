# Connexion admin : Supabase envoie un lien au lieu d'un code

**Cause** : le tableau de bord demande un code à 6 chiffres (`verifyOtp`), mais les e-mails Supabase par défaut ne contiennent qu'un lien (`{{ .ConfirmationURL }}`), dont l'adresse de retour pointe souvent vers `localhost` ou une mauvaise page.

## À faire dans Supabase (5 minutes)
1. **Authentication → Emails → Templates** : ouvrir **Magic Link** puis **Confirm signup** et remplacer le contenu par `supabase/email-templates/magic-link.html` (resp. `confirmation.html`). Le point clé : le message doit contenir `{{ .Token }}`. Sauvegarder les deux (un tout premier compte reçoit « Confirm signup », les suivants « Magic Link »).
2. **Authentication → URL Configuration** :
   - *Site URL* : `https://wokoh-shop.viro9543.workers.dev/admin/`
   - *Redirect URLs* : ajouter `https://wokoh-shop.viro9543.workers.dev/**` (et `http://localhost:5173/**` pour le test local).
3. **Authentication → Sign In / Providers → Email** : fournisseur E-mail activé ; la longueur du code est réglable (6 par défaut, le dashboard accepte 6 à 8 chiffres).
4. **Limite d'envoi** : sans SMTP personnalisé, Supabase n'envoie que **2 e-mails par heure**. Si le code n'arrive pas, c'est souvent ça. Configurer un SMTP (Authentication → SMTP Settings : Resend, Brevo, Gmail…) ou utiliser la connexion par mot de passe ci-dessous.

## Plan B immédiat : connexion par mot de passe (onglet « Mot de passe »)
1. Supabase → **Authentication → Users → Add user → Create new user**.
2. Saisir l'e-mail du propriétaire (**le même que `owner_email` de l'entreprise**), un mot de passe, et cocher **Auto Confirm User** (obligatoire : l'API ne rattache le propriétaire que si l'e-mail est confirmé).
3. Sur `/admin/`, onglet **Mot de passe**, connexion.

## Si la connexion réussit mais l'accès est refusé (403)
Dans le **SQL Editor** de Supabase :
```sql
-- 1. L'e-mail propriétaire déclaré pour l'entreprise
select id, slug, owner_email from public.businesses where slug = 'wokoh-shop';

-- 2. Corriger si besoin (mettre VOTRE e-mail de connexion)
update public.businesses set owner_email = lower('votre@email.com') where slug = 'wokoh-shop';

-- 3. Rattacher à la main votre compte comme propriétaire
insert into public.business_users (business_id, user_id, role)
select b.id, u.id, 'owner'
from public.businesses b, auth.users u
where b.slug = 'wokoh-shop' and lower(u.email) = lower('votre@email.com')
on conflict (business_id, user_id) do update set role = 'owner';
```
