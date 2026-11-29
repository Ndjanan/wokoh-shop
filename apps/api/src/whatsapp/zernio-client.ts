/**
 * Client HTTP bas niveau pour l'API Zernio (https://docs.zernio.com).
 *
 * Règles appliquées (lues dans la doc Zernio) :
 *  - Base URL : https://zernio.com/api, versions dans le chemin (/v1/...).
 *  - Authentification : `Authorization: Bearer <ZERNIO_API_KEY>`.
 *  - Envoi de message : en-tête `Idempotency-Key` (clés gardées 24 h, même clé + même corps = réponse rejouée).
 *  - 429 : attendre `Retry-After`. 5xx / timeout : état AMBIGU (le message a peut-être été accepté) →
 *    on réconcilie en listant les messages de la conversation avant de réessayer (voir Messenger).
 *
 * Aucun secret ici : la clé vient de `env.ZERNIO_API_KEY`.
 */
import type { Bindings } from "../env";

export const ZERNIO_BASE_URL = "https://zernio.com/api";

export type ZernioErrorKind =
  | "window_closed"      // fenêtre 24 h fermée (Meta 131047)
  | "recipient_rate"     // trop de messages vers le même destinataire (Meta 131056)
  | "template_error"     // modèle introuvable / non approuvé (Meta 132001, TEMPLATE_REQUIRED...)
  | "auth"               // clé API invalide
  | "inbox_required"     // add-on Inbox non activé (403)
  | "balance"            // solde Zernio insuffisant (402)
  | "rate_limited"       // 429
  | "not_found"
  | "conflict"           // 409 (clé d'idempotence en cours)
  | "invalid_request"    // autre 4xx : inutile de réessayer
  | "server"             // 5xx
  | "network";           // timeout / coupure

export class ZernioError extends Error {
  constructor(
    message: string,
    public readonly kind: ZernioErrorKind,
    public readonly status: number,
    public readonly code?: string,
    public readonly body?: unknown,
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "ZernioError";
  }
  /** Peut-on réessayer plus tard sans risque de doublon logique ? */
  get retryable(): boolean {
    return ["server", "network", "rate_limited", "recipient_rate", "conflict"].includes(this.kind);
  }
  /** L'envoi a pu partir malgré l'erreur : il faut réconcilier avant de réessayer. */
  get ambiguous(): boolean {
    return this.kind === "server" || this.kind === "network";
  }
}

export interface ZernioRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  idempotencyKey?: string;
  timeoutMs?: number;
  /** Nombre maximum de nouvelles tentatives (hors première). Défaut 2. */
  retries?: number;
  /** Si false, une erreur « ambiguë » (5xx/timeout) n'est pas réessayée (c'est l'appelant qui réconcilie). */
  retryAmbiguous?: boolean;
  raw?: boolean; // retourne la Response brute (téléchargement média)
}

export interface ZernioClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
}

export interface ZernioClient {
  request<T = any>(path: string, req?: ZernioRequest): Promise<T>;
  requestRaw(path: string, req?: ZernioRequest): Promise<Response>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Transforme une réponse d'erreur Zernio en ZernioError typée. */
export function toZernioError(status: number, body: any, retryAfterMs?: number): ZernioError {
  const code: string | undefined = typeof body?.code === "string" ? body.code : undefined;
  const metaCode: number | undefined = body?.platformError?.code;
  const message: string = typeof body?.error === "string" ? body.error : `Erreur Zernio ${status}`;
  let kind: ZernioErrorKind = "invalid_request";
  if (metaCode === 131047) kind = "window_closed";
  else if (metaCode === 131056) kind = "recipient_rate";
  else if (metaCode === 132001 || code === "TEMPLATE_REQUIRED" || code === "INVALID_TEMPLATE_HEADER") kind = "template_error";
  else if (status === 401) kind = "auth";
  else if (status === 402) kind = "balance";
  else if (status === 403 && (code === "feature_not_available" || /inbox/i.test(message))) kind = "inbox_required";
  else if (status === 404) kind = "not_found";
  else if (status === 409) kind = "conflict";
  else if (status === 429) kind = "rate_limited";
  else if (status >= 500) kind = "server";
  return new ZernioError(message, kind, status, code, body, retryAfterMs);
}

function buildUrl(base: string, path: string, query?: ZernioRequest["query"]): string {
  const url = new URL(base.replace(/\/$/, "") + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

export function createZernioClient(env: Pick<Bindings, "ZERNIO_API_KEY">, opts: ZernioClientOptions = {}): ZernioClient {
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const base = opts.baseUrl ?? ZERNIO_BASE_URL;

  async function requestRaw(path: string, req: ZernioRequest = {}): Promise<Response> {
    if (!env.ZERNIO_API_KEY) throw new ZernioError("ZERNIO_API_KEY manquante", "auth", 401);
    const method = req.method ?? "GET";
    const maxRetries = req.retries ?? 2;
    const timeoutMs = req.timeoutMs ?? 8000;
    const url = buildUrl(base, path, req.query);

    let attempt = 0;
    for (;;) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let err: ZernioError | null = null;
      try {
        const headers: Record<string, string> = { Authorization: `Bearer ${env.ZERNIO_API_KEY}` };
        if (req.body !== undefined) headers["Content-Type"] = "application/json";
        if (req.idempotencyKey) headers["Idempotency-Key"] = req.idempotencyKey;
        const res = await doFetch(url, {
          method,
          headers,
          body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
          signal: ctrl.signal
        });
        if (res.ok) return res;
        let body: unknown = null;
        try { body = await res.clone().json(); } catch { /* corps non JSON */ }
        const ra = Number(res.headers.get("Retry-After"));
        err = toZernioError(res.status, body, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
      } catch (e) {
        err = e instanceof ZernioError ? e : new ZernioError(
          (e as Error)?.name === "AbortError" ? "Délai dépassé vers Zernio" : "Coupure réseau vers Zernio",
          "network", 0
        );
      } finally {
        clearTimeout(timer);
      }

      const allowRetry =
        attempt < maxRetries &&
        err.retryable &&
        // une erreur ambiguë n'est réessayée que si l'appelant l'autorise
        (!err.ambiguous || req.retryAmbiguous !== false) &&
        // 409 = clé d'idempotence en cours de traitement : courte attente puis nouvel essai
        err.kind !== "recipient_rate";
      if (!allowRetry) throw err;
      attempt++;
      const backoff = Math.min(err.retryAfterMs ?? 400 * 2 ** (attempt - 1), 5000);
      await sleep(backoff);
    }
  }

  async function request<T = any>(path: string, req: ZernioRequest = {}): Promise<T> {
    const res = await requestRaw(path, req);
    if (res.status === 204) return undefined as T;
    try { return (await res.json()) as T; } catch { return undefined as T; }
  }

  return { request, requestRaw };
}
