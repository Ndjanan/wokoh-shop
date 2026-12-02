/**
 * Diagnostic « pourquoi l'assistant ne répond pas ? » : vérifie chaque maillon de la chaîne
 *   interrupteur → numéro relié → compte Zernio → webhook Zernio → messages reçus → traitement → réponses envoyées
 * et dit lequel est en panne, avec la marche à suivre. Lecture seule (aucun secret n'est renvoyé).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ZernioError, type ZernioClient } from "./zernio-client";
import { ZERNIO_WEBHOOK_EVENTS } from "./connect";
import { normalizePhone } from "../lib";
import { makeNormalizer } from "./phone";
import { normalizeZernioEvent } from "./webhook";

export interface DiagStep { id: string; label: string; ok: boolean | null; detail: string; fix?: string }

export interface DiagDeps { db: SupabaseClient; client: ZernioClient; publicApiUrl: string; now?: () => number }

const ago = (iso: string | null | undefined, now: number) => {
  if (!iso) return "jamais";
  const min = Math.round((now - Date.parse(iso)) / 60000);
  return min < 1 ? "à l'instant" : min < 60 ? `il y a ${min} min` : min < 2880 ? `il y a ${Math.round(min / 60)} h` : `il y a ${Math.round(min / 1440)} j`;
};

export async function whatsappDiagnostic(businessId: string, d: DiagDeps): Promise<DiagStep[]> {
  const now = (d.now ?? Date.now)();
  const steps: DiagStep[] = [];
  const url = `${d.publicApiUrl.replace(/\/$/, "")}/webhooks/zernio`;

  // 1. Assistant allumé
  const { data: bot } = await d.db.from("bots").select("is_enabled,status,paused_reason").eq("business_id", businessId).maybeSingle();
  steps.push(bot?.is_enabled && bot?.status === "active"
    ? { id: "bot", label: "Assistant allumé", ok: true, detail: "Actif : il peut répondre." }
    : { id: "bot", label: "Assistant allumé", ok: false, detail: `Interrupteur éteint ou en pause (statut : ${bot?.status ?? "inconnu"}).`, fix: "Paramètres → allumez « Mon assistant WhatsApp »." });

  // 2. Numéro relié
  const { data: wa } = await d.db.from("whatsapp_accounts").select("zernio_account_id,phone_number,connection_status").eq("business_id", businessId).maybeSingle();
  const linked = !!wa?.zernio_account_id && ["connected", "active", "open"].includes(String(wa.connection_status));
  steps.push(linked
    ? { id: "link", label: "Numéro relié au commerce", ok: true, detail: `${wa!.phone_number ?? "Numéro"} relié.` }
    : { id: "link", label: "Numéro relié au commerce", ok: false, detail: "Aucun numéro WhatsApp relié à ce commerce.", fix: "Paramètres → « Connecter mon WhatsApp »." });

  // 3. Compte WhatsApp actif chez Zernio
  try {
    const res: any = await d.client.request("/v1/accounts", { retries: 0 });
    const list: any[] = res?.accounts ?? res?.data ?? [];
    const mine = list.find((a) => String(a._id ?? a.id) === String(wa?.zernio_account_id));
    if (!wa?.zernio_account_id) steps.push({ id: "zaccount", label: "Compte WhatsApp chez Zernio", ok: null, detail: "Non vérifiable : numéro non relié." });
    else if (!mine) steps.push({ id: "zaccount", label: "Compte WhatsApp chez Zernio", ok: false, detail: "Le compte relié n'existe pas (ou plus) dans votre compte Zernio.", fix: "Paramètres → « Reconnecter mon numéro »." });
    else if (mine.isActive === false || mine.status === "disconnected") steps.push({ id: "zaccount", label: "Compte WhatsApp chez Zernio", ok: false, detail: "Le compte est déconnecté chez Zernio.", fix: "Reconnectez le numéro dans Zernio ou via « Reconnecter mon numéro »." });
    else steps.push({ id: "zaccount", label: "Compte WhatsApp chez Zernio", ok: true, detail: "Compte actif chez Zernio." });
  } catch (e) {
    const auth = e instanceof ZernioError && e.kind === "auth";
    steps.push({ id: "zaccount", label: "Compte WhatsApp chez Zernio", ok: false, detail: auth ? "Zernio refuse la clé API." : `Zernio injoignable (${(e as Error).message}).`, fix: auth ? "Cloudflare → Variables et secrets → vérifiez ZERNIO_API_KEY (clé de CE compte Zernio)." : "Réessayez dans un instant." });
  }

  // 4. Webhook Zernio → ce site
  try {
    const res: any = await d.client.request("/v1/webhooks/settings", { retries: 0 });
    const hooks: any[] = res?.webhooks ?? res?.data ?? (Array.isArray(res) ? res : []);
    const mine = hooks.find((h) => String(h?.url ?? "").replace(/\/$/, "") === url);
    const events: string[] = mine?.events ?? [];
    const missing = ZERNIO_WEBHOOK_EVENTS.filter((e) => !events.includes(e) && (e === "message.received"));
    if (!mine) steps.push({ id: "webhook", label: "Webhook Zernio → votre site", ok: false, detail: "Aucun webhook ne pointe vers ce site : Zernio ne lui transmet aucun message.", fix: "Cliquez sur « Réparer la réception des messages »." });
    else if (mine.isActive === false) steps.push({ id: "webhook", label: "Webhook Zernio → votre site", ok: false, detail: `Webhook désactivé (échecs consécutifs : ${mine.failureCount ?? "?"}).`, fix: "Cliquez sur « Réparer la réception des messages »." });
    else if (missing.length) steps.push({ id: "webhook", label: "Webhook Zernio → votre site", ok: false, detail: "Le webhook n'écoute pas les messages entrants (message.received).", fix: "Cliquez sur « Réparer la réception des messages »." });
    else steps.push({ id: "webhook", label: "Webhook Zernio → votre site", ok: true, detail: `Actif${mine.lastFiredAt ? `, dernier envoi ${ago(mine.lastFiredAt, now)}` : ""}${mine.failureCount ? `, ${mine.failureCount} échec(s) récent(s)` : ""}.` });
  } catch (e) {
    steps.push({ id: "webhook", label: "Webhook Zernio → votre site", ok: null, detail: `Non vérifiable (${(e as Error).message}).` });
  }

  // 5. Messages réellement reçus par ce site
  const since = new Date(now - 24 * 3600_000).toISOString();
  const { data: evs } = await d.db.from("webhook_events").select("created_at,processed_at,payload").eq("provider", "zernio").gte("created_at", since).order("created_at", { ascending: false }).limit(50);
  const msgEvents = (evs ?? []).filter((e: any) => e.payload?.event === "message.received");
  steps.push(msgEvents.length
    ? { id: "received", label: "Messages reçus par votre site", ok: true, detail: `${msgEvents.length} message(s) reçu(s) en 24 h, le dernier ${ago(msgEvents[0].created_at, now)}.` }
    : { id: "received", label: "Messages reçus par votre site", ok: null, detail: `Aucun message client reçu en 24 h${evs?.length ? ` (seulement ${evs.length} événement(s) technique(s))` : ""}.`, fix: "Envoyez « Bonjour » en texte au numéro, depuis un AUTRE téléphone, puis relancez le diagnostic. Toujours rien ? Dans Zernio, vérifiez que le numéro reçoit bien vos messages (Inbox / Conversations)." });

  // 5a. Ce que le moteur a réellement fait du dernier message (erreur ? ignoré ?), enregistré par le consommateur de file
  const proc = (msgEvents[0]?.payload as any)?._processing as { status?: string; detail?: string; attempt?: number; at?: string } | undefined;
  if (proc?.status === "error") {
    steps.push({ id: "engine", label: "Traitement du dernier message", ok: false, detail: `Le traitement a ÉCHOUÉ${proc.attempt ? ` (tentative ${proc.attempt})` : ""} : ${proc.detail ?? "erreur inconnue"}`, fix: "Copiez cette erreur et envoyez-la-moi : c'est la cause exacte du silence de l'assistant." });
  } else if (proc?.status === "ignored") {
    const why: Record<string, string> = {
      unknown_bot: "l'assistant ou le commerce du message est introuvable (numéro relié au mauvais commerce).",
      self_message: "le message vient du numéro de l'assistant lui-même.",
      rate_limited: "trop de messages de ce client en peu de temps."
    };
    const d = proc.detail ?? "";
    steps.push({ id: "engine", label: "Traitement du dernier message", ok: false, detail: `Message volontairement ignoré : ${why[d] ?? (d.startsWith("bot_loop") ? "il ressemble à une réponse automatique d'un autre robot." : d || "raison non précisée")}`, fix: d === "self_message" ? "Écrivez depuis un AUTRE téléphone." : d.startsWith("bot_loop") ? "Écrivez une vraie phrase de test (ex. « Quels sont vos horaires ? ») depuis un autre téléphone." : "Vérifiez la liaison du numéro (Paramètres → Reconnecter)." });
  } else if (proc?.status === "processed") {
    steps.push({ id: "engine", label: "Traitement du dernier message", ok: true, detail: "Le moteur a traité le message." });
  }

  // 5b. Lecture du dernier message : pourquoi un message « traité » peut avoir été écarté sans réponse
  if (msgEvents.length) {
    const norm = makeNormalizer(normalizePhone);
    const ev = normalizeZernioEvent(msgEvents[0].payload, norm);
    const L = "Lecture du dernier message";
    if (ev.kind === "ignored") {
      const why: Record<string, [string, string]> = {
        standby: ["Zernio signale que le message appartient à une AUTRE application (mode « veille ») : l'assistant se tait volontairement.", "Dans l'application WhatsApp Business / Meta, désactivez l'agent automatique ou l'autre application qui gère ce numéro (ou reconnectez le numéro en « Cloud API seule » dans Zernio)."],
        not_incoming: ["Le message n'est pas un message entrant (c'est un envoi sortant).", "Envoyez le test depuis un AUTRE téléphone vers le numéro de l'assistant."],
        not_whatsapp: ["Le message ne vient pas de WhatsApp.", "Vérifiez que le webhook Zernio n'est pas partagé avec un autre canal."],
        no_account: ["Le message n'indique pas de quel compte Zernio il vient.", "Relancez « Réparer la réception des messages » puis refaites un test."],
        no_sender: ["L'expéditeur du message est illisible.", "Envoyez-moi le contenu d'un événement message.received (webhook_events.payload)."],
        no_message_id: ["Le message n'a pas d'identifiant.", "Envoyez-moi le contenu d'un événement message.received (webhook_events.payload)."],
        no_message: ["L'événement ne contient pas de message.", "Refaites un test avec un vrai message texte."]
      };
      const [detail, fix] = why[ev.reason] ?? [`Le message a été ignoré (${ev.reason}).`, "Envoyez-moi le contenu d'un événement message.received (webhook_events.payload)."];
      steps.push({ id: "read", label: L, ok: false, detail, fix });
    } else if (ev.kind === "incoming") {
      const same = (a?: string | null, b?: string | null) => !!a && !!b && norm(a) === norm(b);
      if (wa?.zernio_account_id && ev.accountId !== String(wa.zernio_account_id)) {
        steps.push({ id: "read", label: L, ok: false, detail: `Le message vient du compte Zernio ${ev.accountId}, mais votre commerce est relié au compte ${wa.zernio_account_id} : l'assistant ne le reconnaît pas.`, fix: "Paramètres → « Reconnecter mon numéro », ou reliez le bon compte." });
      } else if (same(ev.job.from, wa?.phone_number)) {
        steps.push({ id: "read", label: L, ok: false, detail: "Le message vient du numéro de l'assistant lui-même : il ne se répond pas à lui-même.", fix: "Écrivez depuis un AUTRE téléphone." });
      } else {
        steps.push({ id: "read", label: L, ok: true, detail: `Lu correctement : de ${ev.job.from}${ev.job.text ? `, « ${ev.job.text.slice(0, 40)} »` : ` (${ev.job.type})`}.` });
      }
    }
  }

  // 6. Traitement (file d'attente)
  const stuck = msgEvents.filter((e: any) => !e.processed_at && now - Date.parse(e.created_at) > 2 * 60_000);
  const stuckErr: string | undefined = stuck.map((e: any) => e.payload?._processing).find((p: any) => p?.status === "error")?.detail;
  if (msgEvents.length) steps.push(stuck.length
    ? { id: "queue", label: "Traitement des messages", ok: false, detail: `${stuck.length} message(s) reçu(s) mais jamais traité(s).${stuckErr ? ` Dernière erreur : ${stuckErr}` : ""}`, fix: "Cloudflare → Queues → wokoh-shop-incoming → vérifiez que le Worker wokoh-shop est bien le « consommateur », puis regardez Observability." }
    : { id: "queue", label: "Traitement des messages", ok: true, detail: "Les messages reçus sont traités." });

  // 7. Réponses envoyées
  const { data: last } = await d.db.from("messages").select("direction,sender,delivery_status,created_at").eq("business_id", businessId).gte("created_at", since).order("created_at", { ascending: false }).limit(30);
  const inb = (last ?? []).filter((m: any) => m.direction === "inbound");
  const out = (last ?? []).filter((m: any) => m.direction === "outbound");
  if (inb.length) {
    const failed = out.find((m: any) => m.delivery_status === "failed");
    steps.push(!out.length
      ? { id: "reply", label: "Réponses envoyées", ok: false, detail: "Des messages ont été traités mais aucune réponse n'est partie.", fix: "Cloudflare → Observability : cherchez l'erreur d'envoi (clé Zernio, fenêtre de 24 h, add-on Inbox). Envoyez-la-moi." }
      : failed
        ? { id: "reply", label: "Réponses envoyées", ok: false, detail: "Une réponse a été refusée à l'envoi par WhatsApp/Zernio.", fix: "Vérifiez le solde et l'add-on Inbox de votre compte Zernio ; le client doit avoir écrit il y a moins de 24 h." }
        : { id: "reply", label: "Réponses envoyées", ok: true, detail: `${out.length} réponse(s) envoyée(s), la dernière ${ago(out[0].created_at, now)}.` });
  }
  return steps;
}
