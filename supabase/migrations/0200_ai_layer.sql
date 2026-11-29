-- IA-3 : couche IA. Migration additive (aucune modification destructive des tables d'IA-1).

-- 1) État des fournisseurs IA (lu par le tableau de bord admin d'IA-5, écrit par le Worker avec la clé service).
create table if not exists public.ai_provider_status (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  model text not null,
  status text not null default 'ok',            -- ok | degraded | down | quota_exhausted | disabled
  quota_remaining integer,
  quota_reset_at timestamptz,
  last_error text,
  last_success_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (provider, model)
);

alter table public.ai_provider_status enable row level security;

-- Lecture réservée à l'équipe interne. À VÉRIFIER : is_admin() est fourni par IA-1 ; sinon adapter à la fonction existante.
do $$
begin
  if exists (select 1 from pg_proc where proname = 'is_admin' and pronamespace = 'public'::regnamespace) then
    execute 'drop policy if exists "ai_provider_status admin read" on public.ai_provider_status';
    execute 'create policy "ai_provider_status admin read" on public.ai_provider_status for select using (public.is_admin())';
  end if;
end $$;

-- 2) Index utiles aux écrans admin (erreurs récentes) — IF NOT EXISTS : sans risque si IA-1 en a déjà créé.
create index if not exists ai_logs_provider_created_idx on public.ai_logs (provider, created_at desc);
create index if not exists ai_logs_hesitated_idx on public.ai_logs (business_id, created_at desc) where hesitated;

-- 3) Remplacement atomique des embeddings d'un article (suppression + insertion dans une seule transaction).
--    p_rows = [{"source":"text|image","content":"...","embedding":"[0.1,0.2,...]"}] ; vecteurs de 1024 dimensions (bge-m3).
create or replace function public.replace_catalog_embeddings(p_item uuid, p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_business uuid;
  has_business boolean;
begin
  select business_id into v_business from public.catalog_items where id = p_item;
  delete from public.catalog_embeddings where item_id = p_item;
  if p_rows is null or jsonb_array_length(p_rows) = 0 then
    return;
  end if;
  -- À VÉRIFIER : la colonne business_id existe-t-elle sur catalog_embeddings ? (le code gère les deux cas)
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'catalog_embeddings' and column_name = 'business_id'
  ) into has_business;
  if has_business then
    execute $q$
      insert into public.catalog_embeddings (item_id, business_id, source, content, embedding)
      select $1, $2, r->>'source', r->>'content', (r->>'embedding')::vector(1024)
      from jsonb_array_elements($3) r
    $q$ using p_item, v_business, p_rows;
  else
    execute $q$
      insert into public.catalog_embeddings (item_id, source, content, embedding)
      select $1, r->>'source', r->>'content', (r->>'embedding')::vector(1024)
      from jsonb_array_elements($2) r
    $q$ using p_item, p_rows;
  end if;
end;
$$;

revoke all on function public.replace_catalog_embeddings(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_catalog_embeddings(uuid, jsonb) to service_role;

-- 4) Configuration IA modifiable sans redéploiement (ordre/poids des fournisseurs). Valeurs par défaut identiques au code.
insert into public.app_settings (key, value) values
  ('ai_providers', '[
    {"name":"freellm","kind":"openai_compatible","model":"auto","weight":1,"tier":0,"enabled":true,"timeoutMs":12000,"maxRetries":1},
    {"name":"workers-ai-llama","kind":"workers_ai","model":"@cf/meta/llama-3.3-70b-instruct-fp8-fast","weight":1,"tier":1,"enabled":true,"timeoutMs":15000,"maxRetries":1},
    {"name":"workers-ai-mistral","kind":"workers_ai","model":"@cf/mistralai/mistral-small-3.1-24b-instruct","weight":1,"tier":1,"enabled":true,"timeoutMs":15000,"maxRetries":0}
  ]'::jsonb)
on conflict (key) do nothing;
