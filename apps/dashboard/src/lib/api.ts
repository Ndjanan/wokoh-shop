import type { PageMeta } from "./types";
import { supabase } from "./supabase";

/** Erreur d'API : `message` est déjà en français et peut être affiché tel quel au commerçant. */
export class ApiClientError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
  }
}

const BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/$/, "");
const PREFIX = "/api/business";
const TIMEOUT_MS = 25_000; // réseaux mobiles lents : on attend, mais pas indéfiniment

type Json = Record<string, unknown> | unknown[];
export interface ApiResult<T> { data: T; meta?: PageMeta & Record<string, unknown> }

async function request<T>(method: string, path: string, body?: Json): Promise<ApiResult<T>> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new ApiClientError(401, "non_authentifie", "Votre session a expiré. Reconnectez-vous.");

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${BASE}${PREFIX}${path}`, {
      method, signal: ctrl.signal,
      headers: { Authorization: `Bearer ${session.access_token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw (e as Error).name === "AbortError"
      ? new ApiClientError(0, "delai_depasse", "La connexion est trop lente. Réessayez dans un instant.")
      : new ApiClientError(0, "reseau", "Pas de connexion. Vérifiez votre réseau puis réessayez.");
  } finally {
    clearTimeout(timer);
  }

  let json: any = null;
  try { json = await res.json(); } catch { /* corps vide ou non JSON */ }

  if (!res.ok) {
    if (res.status === 401) void supabase.auth.signOut(); // jeton refusé : retour à l'écran de connexion
    throw new ApiClientError(res.status, json?.error?.code ?? "erreur", json?.error?.message ?? "Une erreur est survenue. Réessayez dans un instant.");
  }
  return { data: json?.data as T, meta: json?.meta };
}

export const api = {
  get: async <T>(path: string) => (await request<T>("GET", path)).data,
  /** Pour les listes paginées : renvoie aussi `meta.has_more`. */
  getPage: <T>(path: string) => request<T>("GET", path),
  post: async <T>(path: string, body?: Json) => (await request<T>("POST", path, body ?? {})).data,
  patch: async <T>(path: string, body: Json) => (await request<T>("PATCH", path, body)).data,
  put: async <T>(path: string, body: Json) => (await request<T>("PUT", path, body)).data,
  del: async <T>(path: string) => (await request<T>("DELETE", path)).data
};

export const errorMessage = (e: unknown): string =>
  e instanceof ApiClientError ? e.message : "Une erreur est survenue. Réessayez dans un instant.";
