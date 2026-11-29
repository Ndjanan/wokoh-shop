-- 0400 — Journal d'exécution des tâches planifiées (cron) : sert à ne lancer une tâche quotidienne qu'une fois.
-- Table gérée côté serveur uniquement (RLS activée, aucune policy : le service_role la contourne).
create table if not exists public.cron_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  ok boolean not null,
  error text,
  details jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now()
);
create index if not exists cron_runs_job_started_idx on public.cron_runs (job, started_at desc);
alter table public.cron_runs enable row level security;
