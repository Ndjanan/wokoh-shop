-- =============================================================================
-- 0001 — Extensions et fonctions utilitaires (IA-1)
-- Remplace/étend le socle `0001_initial_schema.sql` : si le socle contient déjà
-- des tables, supprimez l'ancien fichier avant `supabase db reset` (voir HANDOFF_1.md).
-- =============================================================================

-- Sur Supabase, les extensions vivent dans le schéma `extensions`.
create schema if not exists extensions;

-- pgvector : recherche sémantique du catalogue (embeddings 1024 dimensions).
create extension if not exists vector with schema extensions;

-- -----------------------------------------------------------------------------
-- set_updated_at() : met à jour `updated_at` à chaque UPDATE.
-- Les autres IA doivent l'attacher à leurs propres tables avec
--   select public.attach_updated_at('public.ma_table');
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.attach_updated_at(p_table regclass)
returns void
language plpgsql
as $$
declare
  v_name text;
begin
  select 'trg_' || c.relname || '_99_updated_at' into v_name
  from pg_class c where c.oid = p_table;

  -- CREATE OR REPLACE TRIGGER (Postgres 14+) : idempotent, sans notice.
  execute format(
    'create or replace trigger %I before update on %s for each row execute function public.set_updated_at()',
    v_name, p_table
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- enforce_business_id() : intégrité multi-commerçants.
--
-- Pourquoi : les tables « enfants » (messages, order_items, usage_counters...)
-- sont insérées par plusieurs IA, qui ne connaissent pas forcément `business_id`.
-- Ce trigger (a) le remplit automatiquement depuis la ligne parente, et
-- (b) REFUSE toute référence croisée (ex. une commande du commerçant A pointant
-- vers un contact du commerçant B). C'est une 2e barrière après la RLS.
--
-- Usage : trigger BEFORE INSERT/UPDATE, arguments = (table_parente, colonne_fk).
-- -----------------------------------------------------------------------------
create or replace function public.enforce_business_id()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_parent_table  text := tg_argv[0];
  v_fk_column     text := tg_argv[1];
  v_parent_id     uuid;
  v_parent_owner  uuid;
begin
  v_parent_id := nullif(to_jsonb(new) ->> v_fk_column, '')::uuid;

  -- FK facultative absente : rien à vérifier (NOT NULL fera échouer si besoin).
  if v_parent_id is null then
    return new;
  end if;

  execute format('select business_id from public.%I where id = $1', v_parent_table)
    into v_parent_owner
    using v_parent_id;

  if v_parent_owner is null then
    raise exception 'Référence invalide : % introuvable dans %', v_fk_column, v_parent_table
      using errcode = '23503';
  end if;

  if new.business_id is null then
    new.business_id := v_parent_owner;
  elsif new.business_id <> v_parent_owner then
    raise exception 'Référence inter-commerçants interdite (% -> %)', tg_table_name, v_parent_table
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_business_id() from public, anon, authenticated;
