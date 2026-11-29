-- =============================================================================
-- Simulation minimale de Supabase pour tester les migrations sur un Postgres NU
-- (Docker `pgvector/pgvector:pg16` par exemple). NE PAS appliquer sur un vrai
-- projet Supabase ni sur `supabase start` (ces schémas y existent déjà).
-- Reproduit : rôles anon/authenticated/service_role, auth.users/identities,
-- auth.uid(), storage.buckets/objects (RLS activée), privilèges par défaut Supabase.
-- =============================================================================
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon')          then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role')  then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create table auth.users (
  id                      uuid primary key default gen_random_uuid(),
  instance_id             uuid,
  aud                     text,
  role                    text,
  email                   text,
  encrypted_password      text,
  email_confirmed_at      timestamptz,
  phone                   text,
  raw_app_meta_data       jsonb default '{}'::jsonb,
  raw_user_meta_data      jsonb default '{}'::jsonb,
  confirmation_token      text default '',
  recovery_token          text default '',
  email_change_token_new  text default '',
  email_change            text default '',
  created_at              timestamptz default now(),
  updated_at              timestamptz default now()
);
create table auth.identities (
  id             uuid primary key default gen_random_uuid(),
  provider_id    text not null,
  user_id        uuid not null references auth.users(id) on delete cascade,
  identity_data  jsonb not null,
  provider       text not null,
  last_sign_in_at timestamptz,
  created_at     timestamptz default now(),
  updated_at     timestamptz default now()
);

-- Même définition que Supabase : lit les claims posés par PostgREST.
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create schema if not exists storage;
create table storage.buckets (
  id                 text primary key,
  name               text not null unique,
  public             boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz default now()
);
create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text references storage.buckets(id),
  name       text,
  owner      uuid,
  metadata   jsonb,
  created_at timestamptz default now()
);
alter table storage.objects enable row level security;

grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;
grant all on all tables in schema storage to service_role;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;

-- Comportement par défaut de Supabase : tout est accordé aux 3 rôles sur les nouvelles
-- tables du schéma public. Les migrations doivent le neutraliser (0005).
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
