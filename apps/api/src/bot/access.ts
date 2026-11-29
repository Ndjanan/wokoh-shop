// Le bot peut-il répondre ? Appelé par le moteur à chaque message entrant : ne lève JAMAIS d'exception.
// Règle du modèle : le bot répond tant qu'il est activé (interrupteur du tableau de bord) et non en pause.
// Aucun abonnement n'est géré par ce code.
import type { Bindings } from "../env";
import { getSupabaseAdmin } from "../auth/index";
import type { BotAccess } from "../../../../packages/shared/src/contracts";

export const NEUTRAL_MESSAGE_FR = "Merci pour votre message. Notre assistant est momentanément indisponible, nous vous répondrons dès que possible.";

export function evaluateAccess(bot: { status?: string | null; is_enabled?: boolean | null } | null): BotAccess {
  if (!bot) return { allowed: false, reason: "not_connected", neutralMessage: NEUTRAL_MESSAGE_FR };
  if (bot.status === "paused" || bot.is_enabled === false) return { allowed: false, reason: "paused", neutralMessage: NEUTRAL_MESSAGE_FR };
  return { allowed: true };
}

export async function getBotAccess(env: Bindings, botId: string): Promise<BotAccess> {
  try {
    const { data, error } = await getSupabaseAdmin(env).from("bots").select("status,is_enabled").eq("id", botId).maybeSingle();
    if (error) throw error;
    return evaluateAccess(data ?? null);
  } catch (e) {
    // Panne de base de données : on laisse le bot répondre plutôt que de se taire ; l'incident est journalisé.
    console.error(JSON.stringify({ level: "error", msg: "bot_access.failed_open", botId, error: String((e as Error)?.message ?? e) }));
    return { allowed: true };
  }
}
