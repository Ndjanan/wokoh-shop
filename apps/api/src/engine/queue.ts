/**
 * Consommateur de la Queue `INCOMING_MESSAGES` (export figé : handleQueueBatch).
 *  - Idempotence : un message déjà traité (même providerMessageId) n'est jamais répondu deux fois (voir handle.ts).
 *  - Ordre : les messages d'un même client sont traités l'un après l'autre ; des clients différents en parallèle.
 *  - Débit : au plus 12 messages / minute / client (au-delà : abandon silencieux, anti-inondation).
 *  - Erreurs : permanentes (4xx Zernio, données invalides) → accusé + journal ; temporaires → nouvelle tentative avec
 *    délai croissant ; après `max_retries` (wrangler.toml) la Queue envoie le message dans la DLQ `assistant-dead-letter`.
 */
import type { IncomingJob } from "../../../../packages/shared/src/contracts";
import type { Bindings } from "../env";
import { ZernioError } from "../whatsapp/zernio-client";
import { handleIncomingWith } from "./handle";
import type { EngineDeps } from "./deps";
import { CONTACT_LIMIT } from "./ratelimit";
import { defaultDeps } from "./wiring";

export function isIncomingJob(x: unknown): x is IncomingJob {
  const j = x as Partial<IncomingJob> | null;
  return !!j && typeof j === "object" && typeof j.eventId === "string" && typeof j.botId === "string" && typeof j.businessId === "string" &&
    typeof j.from === "string" && typeof j.providerMessageId === "string" && ["text", "audio", "image", "other"].includes(j.type as string) && typeof j.receivedAt === "string";
}

/** Délai avant nouvelle tentative : 10 s, 20 s, 40 s… plafonné à 5 min. */
export const retryDelaySeconds = (attempts: number) => Math.min(10 * 2 ** Math.max(0, attempts - 1), 300);

/** Erreur définitive : réessayer ne servirait à rien. */
export function isPermanentError(e: unknown): boolean {
  if (e instanceof ZernioError) return !e.retryable;
  return false;
}

export async function handleQueueBatchWith(batch: MessageBatch<unknown>, deps: EngineDeps): Promise<void> {
  // Regroupement par client : séquentiel dans un groupe, parallèle entre groupes.
  const groups = new Map<string, Message<unknown>[]>();
  for (const msg of batch.messages) {
    const j = msg.body as Partial<IncomingJob>;
    const key = `${j?.botId ?? "?"}:${j?.from ?? msg.id}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(msg);
  }

  await Promise.all([...groups.values()].map(async (msgs) => {
    msgs.sort((a, b) => Date.parse((a.body as IncomingJob)?.receivedAt ?? "") - Date.parse((b.body as IncomingJob)?.receivedAt ?? "") || 0);
    for (const msg of msgs) {
      if (!isIncomingJob(msg.body)) { deps.log("error", "invalid_job_dropped", { id: msg.id }); msg.ack(); continue; }
      const job = msg.body;
      try {
        const allowed = await deps.rateLimiter.allow(`contact:${job.botId}:${job.from}`, CONTACT_LIMIT.limit, CONTACT_LIMIT.windowSec);
        if (!allowed) {
          deps.log("warn", "contact_rate_limited", { botId: job.botId });
          await deps.store.recordProcessing?.(job.eventId, { status: "ignored", detail: "rate_limited" }).catch(() => undefined);
          await deps.store.markWebhookProcessed(job.eventId).catch(() => undefined);
          msg.ack();
          continue;
        }
        const res = await handleIncomingWith(deps, job);
        await deps.store.markWebhookProcessed(job.eventId).catch(() => undefined);
        await deps.store.recordProcessing?.(job.eventId, { status: res.status, detail: res.status === "ignored" ? res.reason : undefined }).catch(() => undefined);
        deps.log("info", "message_handled", { status: res.status, botId: job.botId, ...(res.status === "ignored" ? { reason: res.reason } : {}) });
        msg.ack();
      } catch (e) {
        const permanent = isPermanentError(e);
        await deps.store.recordProcessing?.(job.eventId, { status: "error", detail: String((e as Error)?.message ?? e), attempt: msg.attempts }).catch(() => undefined);
        deps.log(permanent ? "error" : "warn", permanent ? "message_failed_permanently" : "message_failed_will_retry", { id: msg.id, attempts: msg.attempts, error: String((e as Error)?.message) });
        if (permanent) { await deps.store.markWebhookProcessed(job.eventId).catch(() => undefined); msg.ack(); }
        else msg.retry({ delaySeconds: retryDelaySeconds(msg.attempts) });
      }
    }
  }));
}

export async function handleQueueBatch(batch: MessageBatch<unknown>, env: Bindings, _ctx: ExecutionContext): Promise<void> {
  return handleQueueBatchWith(batch, defaultDeps(env));
}
