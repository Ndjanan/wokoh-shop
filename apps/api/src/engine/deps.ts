/** Dépendances injectables du moteur (tests = mocks ; production = wiring.ts). */
import type { AiService, BotAccess, Messenger } from "../../../../packages/shared/src/contracts";
import type { EngineStore } from "./types";
import type { ValidateGroundedFn } from "./guard";

export interface SimilarHit { itemId: string; score: number }

export interface RateLimiter {
  /** true = autorisé, false = limite dépassée. */
  allow(key: string, limit: number, windowSec: number): Promise<boolean>;
}

export interface EngineDeps {
  store: EngineStore;
  messenger: Messenger;
  ai: AiService;
  getBotAccess(botId: string): Promise<BotAccess>;
  searchSimilar(args: { businessId: string; embedding?: number[]; text?: string; limit: number }): Promise<SimilarHit[]>;
  validateGrounded: ValidateGroundedFn;
  rateLimiter: RateLimiter;
  normalizePhone(raw: string): string;
  now(): Date;
  log(level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>): void;
}

/** Seuil de similarité photo → article. À VÉRIFIER avec IA-3 (échelle du score de match_catalog). */
export const PHOTO_MIN_SCORE = 0.35;
/** Durée maximale d'un vocal (section 5.3). */
export const MAX_VOICE_SEC = 60;
/** Taille au-delà de laquelle un vocal sans durée connue est jugé trop long (~60 s d'Opus ≈ quelques centaines de Ko). À VÉRIFIER. */
export const MAX_VOICE_BYTES = 1_000_000;
/**
 * Fenêtre gratuite « Click-to-WhatsApp » (free entry point). La doc Meta indique 72 HEURES (tous les messages, modèles inclus,
 * sont gratuits pendant 72 h après le clic sur la publicité). Le cahier des charges parlait de « jusqu'à 7 jours » :
 * 7 jours est la durée de la FENÊTRE D'ATTRIBUTION publicitaire, pas de la gratuité. On retient 72 h. À CONFIRMER (voir QUESTIONS_OUVERTES.md).
 */
export const CTWA_WINDOW_HOURS = 72;
