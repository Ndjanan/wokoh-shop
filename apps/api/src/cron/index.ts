// Tâches planifiées (Cloudflare Cron). Chaque tâche est idempotente et journalisée dans `cron_runs`.
//  - rappels de rendez-vous (moteur) : au plus une exécution réussie par 20 h ;
//  - purge/rétention : données techniques (webhooks, journaux IA) + messages/analytique selon `business_settings`.
// Aucune tâche de facturation : ce modèle ne gère pas d'abonnements.
import type { Bindings } from "../env";
import { getSupabaseAdmin } from "../auth/index";
import * as engine from "../engine/index";
import { indexMissingItems } from "../ai/backfill";

export interface ScheduledEventLike { cron?: string; scheduledTime?: number }
export interface ExecutionContextLike { waitUntil(p: Promise<unknown>): void }

type JobResult = Record<string, unknown>;
type Db = ReturnType<typeof getSupabaseAdmin>;
const DAILY_GAP_MS = 20 * 3_600_000;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e));
const log = (level: "info" | "warn" | "error", msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level, msg, ...extra }));

/** Exécute une tâche, la journalise, et ne laisse jamais une exception remonter. */
export async function runJob(db: Db, job: string, now: Date, fn: () => Promise<JobResult>): Promise<{ job: string; ok: boolean; details?: JobResult; error?: string }> {
  try {
    const details = await fn();
    await db.from("cron_runs").insert({ job, ok: true, details, started_at: now.toISOString(), finished_at: new Date().toISOString() });
    return { job, ok: true, details };
  } catch (e) {
    const error = errMsg(e).slice(0, 500);
    log("error", "cron.job_failed", { job, error });
    try { await db.from("cron_runs").insert({ job, ok: false, error, started_at: now.toISOString(), finished_at: new Date().toISOString() }); } catch { /* journal best effort */ }
    return { job, ok: false, error };
  }
}

async function ranRecently(db: Db, job: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - DAILY_GAP_MS).toISOString();
  const { data } = await db.from("cron_runs").select("id").eq("job", job).eq("ok", true).gte("started_at", since).limit(1);
  return (data ?? []).length > 0;
}

async function runAppointmentReminders(env: Bindings): Promise<JobResult> {
  const out = await engine.sendAppointmentReminders(env);
  return { result: typeof out === "object" && out !== null ? (out as unknown as JobResult) : { value: out ?? null } };
}

async function runPurge(db: Db, now: Date): Promise<JobResult> {
  const technical = await db.rpc("purge_technical_logs");
  if (technical.error) throw technical.error;
  const business = await db.rpc("purge_expired_business_data");
  if (business.error) throw business.error;
  // le journal du cron se nettoie lui-même (30 jours)
  await db.from("cron_runs").delete().lt("started_at", new Date(now.getTime() - 30 * 86_400_000).toISOString());
  return { technical: technical.data ?? null, business: business.data ?? null };
}

export async function handleScheduled(event: ScheduledEventLike, env: Bindings, ctx: ExecutionContextLike): Promise<void> {
  const work = (async () => {
    const now = new Date(event?.scheduledTime ?? Date.now());
    let db: Db;
    try { db = getSupabaseAdmin(env); } catch (e) { log("error", "cron.no_db", { error: errMsg(e) }); return; }
    // 1) Tâches quotidiennes D'ABORD : elles ont besoin de leur budget d'appels externes (50 par exécution sur le plan gratuit).
    const daily: [string, () => Promise<JobResult>][] = [
      ["appointment_reminders", () => runAppointmentReminders(env)],
      ["purge", () => runPurge(db, now)]
    ];
    let ranDaily = false;
    for (const [job, fn] of daily) {
      if (await ranRecently(db, job, now)) continue;
      ranDaily = true;
      await runJob(db, job, now, fn);
    }
    // 2) Rattrapage du catalogue (articles sans embedding, ex. ajoutés en SQL) : UN article par passage, et jamais
    //    dans une exécution qui vient de faire une tâche quotidienne (budget d'appels déjà entamé).
    if (!ranDaily) {
      try {
        const r = await indexMissingItems(env, { limit: 1 });
        if (r.indexed || r.failed) log("info", "cron.catalog_backfill", { ...r });
      } catch (e) { log("warn", "cron.catalog_backfill_failed", { error: errMsg(e) }); }
    }
  })().catch((e) => log("error", "cron.crashed", { error: errMsg(e) }));
  ctx.waitUntil(work);
  await work;
}
