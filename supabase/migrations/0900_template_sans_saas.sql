-- 0900 — Modèle (template) pour clients : AUCUNE fonction de plateforme SaaS.
-- Retire ce qui relevait d'une facturation d'abonnement, du parrainage et du suivi de coûts/marges :
-- chaque client est servi par son propre déploiement, sans abonnement géré par ce code.
-- (L'isolation entre entreprises — business_id, rôles, RLS, clés composites — est conservée.)
drop table if exists public.payments, public.referrals, public.subscriptions, public.usage_counters, public.partners cascade;
alter table public.businesses drop column if exists referred_by_partner_id;

-- Réglages de facturation/partenaires devenus sans objet (les réglages IA et la rétention sont conservés).
delete from public.app_settings where key in
  ('trial_days', 'grace_days', 'free_service_messages_per_month', 'alert_thresholds',
   'zernio_unit_cost_xaf', 'meta_unit_cost_xaf', 'fapshi_fee_percent', 'default_partner_commission_percent');

-- Inscription libre : supprimée (un client est créé par provision_business, rattaché à son e-mail vérifié).
drop function if exists public.bootstrap_business(uuid, text, text, text, text, text);

-- provision_business sans code partenaire.
drop function if exists public.provision_business(text, text, text, text, text, text, text);
create or replace function public.provision_business(
  p_slug          text,
  p_business_name text,
  p_owner_email   text,
  p_business_type text default null,
  p_phone         text default null,
  p_city          text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$' then
    raise exception 'slug invalide (a-z, 0-9, tirets)' using errcode = '22023';
  end if;
  select id into v_id from public.businesses where lower(slug) = lower(p_slug) and deleted_at is null;
  if v_id is not null then return v_id; end if;

  insert into public.businesses (slug, business_name, owner_email, business_type, phone, city)
  values (lower(p_slug), btrim(p_business_name), lower(btrim(p_owner_email)), p_business_type, p_phone, p_city)
  returning id into v_id;
  insert into public.bots (business_id, name) values (v_id, btrim(p_business_name));
  return v_id;
end;
$$;
revoke all on function public.provision_business(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.provision_business(text, text, text, text, text, text) to service_role;
