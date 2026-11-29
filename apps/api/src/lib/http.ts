/**
 * Réponses HTTP au format commun de l'API :
 *   succès  -> { "data": ... }
 *   erreur  -> { "error": { "code": "...", "message": "message en français" } }
 * Les codes sont stables (utilisés par le front) ; les messages sont destinés à l'utilisateur.
 */
import type { Context } from 'hono';
import type { ApiErrorBody, ApiErrorCode, ApiOkBody } from '@template/shared';

export type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503;

export function ok<T>(c: Context, data: T, status: 200 | 201 = 200): Response {
  const body: ApiOkBody<T> = { data };
  return c.json(body, status);
}

export function fail(
  c: Context,
  status: ErrorStatus,
  code: ApiErrorCode,
  message: string,
  headers?: Record<string, string>
): Response {
  const body: ApiErrorBody = { error: { code, message } };
  return c.json(body, status, headers);
}

/** Exception « métier » : un handler Hono `onError` peut la convertir en réponse `fail(...)`. */
export class HttpError extends Error {
  constructor(
    public readonly status: ErrorStatus,
    public readonly code: ApiErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'HttpError';
  }
}
