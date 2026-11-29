/**
 * Textes du bot. Ton : poli, chaleureux, court, français simple, emojis sobres.
 * Trois tons (businesses.tone) : « formel » (vouvoiement posé), « amical » (vouvoiement chaleureux), « decontracte » (tutoiement).
 * Le bot ne dit jamais « en tant qu'IA » et ne promet rien qu'il ne tient pas des données du commerçant.
 */
import type { Tone } from "./types";

export type T3 = [formel: string, amical: string, decontracte: string];
const IDX: Record<Tone, 0 | 1 | 2> = { formel: 0, amical: 1, decontracte: 2 };

/** Choisit la variante de ton. */
export function pick(tone: Tone, v: T3): string {
  return v[IDX[tone] ?? 1];
}

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

export function say(tone: Tone, v: T3, vars: Record<string, string | number> = {}): string {
  return fill(pick(tone, v), vars);
}

export const M = {
  greet: (t: Tone, biz: string) =>
    say(t, [
      "Bonjour et bienvenue chez {biz}. Comment puis-je vous aider ?",
      "Bonjour 😊 Bienvenue chez {biz} ! Comment puis-je vous aider ?",
      "Salut 👋 Bienvenue chez {biz} ! Dis-moi ce qu'il te faut."
    ], { biz }),
  menuIntro: (t: Tone) => say(t, ["Voici ce que je peux faire pour vous :", "Voici ce que je peux faire pour vous :", "Voilà ce que je peux faire pour toi :"]),
  menuFooter: (t: Tone) => say(t, [
    "Répondez par un numéro ou écrivez votre demande.",
    "Répondez avec un numéro, ou écrivez-moi directement.",
    "Réponds avec un numéro, ou écris-moi direct."
  ]),
  thanks: (t: Tone) => say(t, [
    "Avec plaisir. N'hésitez pas si vous avez d'autres questions.",
    "Avec plaisir 😊 Je reste là si vous avez besoin d'autre chose.",
    "Avec plaisir 😊 Je suis là si tu as besoin d'autre chose."
  ]),
  notUnderstood: (t: Tone) => say(t, ["Je n'ai pas bien compris votre demande.", "Je n'ai pas bien compris, désolé.", "Je n'ai pas bien compris, désolé."]),
  lowConfidence: (t: Tone, biz: string) => say(t, [
    "Je ne suis pas certain de pouvoir vous répondre correctement sur ce point. Je préfère ne pas me tromper : {biz} pourra vous répondre.",
    "Je ne suis pas sûr de bien répondre à ça, et je préfère ne pas me tromper 🙏 {biz} pourra vous répondre.",
    "Je ne suis pas sûr de bien répondre à ça, et je préfère ne pas me tromper 🙏 {biz} pourra te répondre."
  ], { biz }),
  offerBusinessOrMenu: (t: Tone) => say(t, [
    "Écrivez « commerçant » pour être mis en relation, ou « menu » pour voir les options.",
    "Écrivez « commerçant » pour parler à quelqu'un, ou « menu » pour voir les options.",
    "Écris « commerçant » pour parler à quelqu'un, ou « menu » pour voir les options."
  ]),
  handoverOk: (t: Tone, biz: string, hours: string) =>
    say(t, [
      "Très bien, j'ai prévenu {biz}. Un membre de l'équipe vous répondra dès que possible.",
      "C'est noté 😊 J'ai prévenu {biz}, on vous répond dès que possible.",
      "C'est noté 👍 J'ai prévenu {biz}, on te répond dès que possible."
    ], { biz }) + (hours ? `\nHoraires : ${hours}.` : ""),
  optOut: (t: Tone, biz: string) => say(t, [
    "C'est noté : vous ne recevrez plus de messages de {biz}. Pour vous réinscrire, écrivez START.",
    "C'est noté : vous ne recevrez plus de messages de {biz}. Pour vous réinscrire, écrivez START.",
    "C'est noté : tu ne recevras plus de messages de {biz}. Pour te réinscrire, écris START."
  ], { biz }),
  optIn: (t: Tone, biz: string) => say(t, [
    "Merci, vous recevrez de nouveau les messages de {biz}.",
    "Merci 😊 Vous recevrez de nouveau les messages de {biz}.",
    "Merci 😊 Tu recevras de nouveau les messages de {biz}."
  ], { biz }),
  voiceTooLong: (t: Tone) => say(t, [
    "Votre vocal est un peu long (60 secondes maximum). Pouvez-vous l'envoyer plus court, ou l'écrire ?",
    "Votre vocal est un peu long (60 secondes maximum). Pouvez-vous l'envoyer plus court, ou l'écrire ?",
    "Ton vocal est un peu long (60 secondes maximum). Tu peux l'envoyer plus court, ou l'écrire ?"
  ]),
  voiceLowQuality: (t: Tone) => say(t, [
    "Je n'ai pas bien entendu votre vocal. Pouvez-vous le répéter, ou l'écrire ?",
    "Je n'ai pas bien entendu votre vocal, désolé. Pouvez-vous le répéter, ou l'écrire ?",
    "Je n'ai pas bien entendu ton vocal, désolé. Tu peux le répéter, ou l'écrire ?"
  ]),
  voiceUnavailable: (t: Tone) => say(t, [
    "Je ne peux pas écouter les vocaux pour le moment. Pouvez-vous m'écrire votre demande ?",
    "Je ne peux pas écouter les vocaux pour le moment, désolé. Pouvez-vous m'écrire votre demande ?",
    "Je ne peux pas écouter les vocaux pour le moment, désolé. Tu peux m'écrire ta demande ?"
  ]),
  voiceHeard: (text: string) => `🎤 J'ai compris : « ${text} »`,
  photoUnavailable: (t: Tone, biz: string) => say(t, [
    "Je ne peux pas analyser les photos pour le moment. Décrivez-moi ce que vous cherchez, ou j'avertis {biz}.",
    "Je ne peux pas analyser les photos pour le moment. Décrivez-moi ce que vous cherchez, ou j'avertis {biz}.",
    "Je ne peux pas analyser les photos pour le moment. Décris-moi ce que tu cherches, ou j'avertis {biz}."
  ], { biz }),
  photoIntro: (t: Tone) => say(t, [
    "Voici ce qui ressemble le plus à votre photo :",
    "Voici ce qui ressemble le plus à votre photo :",
    "Voici ce qui ressemble le plus à ta photo :"
  ]),
  photoNoMatch: (t: Tone, biz: string) => say(t, [
    "Je n'ai rien trouvé de ressemblant dans le catalogue. Souhaitez-vous que j'avertisse {biz} pour qu'on cherche pour vous ? (oui / non)",
    "Je n'ai rien trouvé de ressemblant dans le catalogue pour l'instant. Voulez-vous que j'avertisse {biz} pour qu'on cherche pour vous ? (oui / non)",
    "Je n'ai rien trouvé de ressemblant dans le catalogue pour l'instant. Tu veux que j'avertisse {biz} pour qu'on cherche pour toi ? (oui / non)"
  ], { biz }),
  photoAlerted: (t: Tone, biz: string) => say(t, [
    "C'est fait, {biz} a été prévenu et vous répondra.",
    "C'est fait 😊 {biz} est prévenu et vous répondra.",
    "C'est fait 😊 {biz} est prévenu et te répondra."
  ], { biz }),
  mediaOther: (t: Tone) => say(t, [
    "Je comprends les messages écrits, les vocaux et les photos. Que puis-je faire pour vous ?",
    "Je comprends les messages écrits, les vocaux et les photos 😊 Que puis-je faire pour vous ?",
    "Je comprends les messages écrits, les vocaux et les photos 😊 Qu'est-ce que je peux faire pour toi ?"
  ]),
  injection: (t: Tone, biz: string) => say(t, [
    "Je ne peux répondre qu'aux questions concernant {biz} : produits, prix, commandes et rendez-vous. Que puis-je faire pour vous ?",
    "Je peux seulement vous aider pour {biz} : produits, prix, commandes et rendez-vous 😊 Que puis-je faire pour vous ?",
    "Je peux seulement t'aider pour {biz} : produits, prix, commandes et rendez-vous 😊 Qu'est-ce que je peux faire pour toi ?"
  ], { biz }),
  secretCode: () => "⚠️ Ne partagez jamais votre code secret ni un code de validation Mobile Money, ni avec moi ni avec personne. Je n'en ai jamais besoin.",
  noCatalog: (t: Tone, biz: string) => say(t, [
    "Le catalogue n'est pas encore disponible ici. Je peux prévenir {biz} si vous le souhaitez : écrivez « commerçant ».",
    "Le catalogue n'est pas encore disponible ici. Écrivez « commerçant » et je préviens {biz} 😊",
    "Le catalogue n'est pas encore dispo ici. Écris « commerçant » et je préviens {biz} 😊"
  ], { biz }),
  technicalIssue: (t: Tone, biz: string) => say(t, [
    "Un petit souci technique de mon côté. {biz} vous répondra directement.",
    "Petit souci technique de mon côté 🙏 {biz} vous répondra directement.",
    "Petit souci technique de mon côté 🙏 {biz} te répondra directement."
  ], { biz }),
  needMore: (t: Tone) => say(t, ["Souhaitez-vous autre chose ?", "Autre chose pour vous ?", "Autre chose pour toi ?"])
};

/** Réponse standard quand on ne comprend pas, avec rappel de la sortie « commerçant ». */
export function notUnderstoodWithExit(t: Tone, biz: string, misses: number): string {
  const base = M.notUnderstood(t);
  return misses >= 2 ? `${base}\n${M.offerBusinessOrMenu(t)}` : `${base} ${say(t, [
    "Pouvez-vous reformuler ? Écrivez « menu » pour voir les options.",
    "Pouvez-vous reformuler ? Écrivez « menu » pour voir les options.",
    "Tu peux reformuler ? Écris « menu » pour voir les options."
  ])}`;
}
