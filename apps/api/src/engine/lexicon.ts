/**
 * Lexique d'intentions : français courant, français camerounais familier et quelques mots de pidgin.
 * Les motifs s'appliquent sur du texte normalisé (minuscules, sans accents — voir text.normalize).
 * Jeu d'exemples testé dans tests/engine/fixtures/lexicon_examples.json.
 */
export type Intent =
  | "greeting" | "menu" | "catalog" | "order" | "appointment" | "cancel_appointment" | "reschedule_appointment"
  | "recommend" | "handover" | "stop" | "optin" | "thanks" | "hours" | "address" | "payment_info" | "delivery_info"
  | "price_question" | "faq" | "unknown";

export interface IntentRule { intent: Intent; patterns: RegExp[] }

/** Ordre = priorité. Les commandes explicites passent avant le reste. */
export const RULES: IntentRule[] = [
  // --- STOP (obligation Meta) : mot seul ou en tête de message
  { intent: "stop", patterns: [
    /^(stop|arret|arreter|arrete|desabonner|desabonne|desinscrire|desinscris|unsubscribe)\b[\s!.]*$/,
    /^(stop|arretez?)\s+(les\s+)?(messages?|sms|notifications?|tout)\b/,
    /\b(ne\s+m'?envoyez?\s+plus|plus\s+de\s+messages?|arretez?\s+de\s+m'?ecrire|ne\s+m'?ecrivez?\s+plus)\b/
  ] },
  { intent: "optin", patterns: [/^(start|reprendre|reabonner|reabonne|me\s+reinscrire|reinscription|subscribe|oui\s+je\s+veux\s+recevoir)\b[\s!.]*$/] },

  // --- Parler à un humain (5.8) : à tout moment
  { intent: "handover", patterns: [
    /\b(parler|discuter|echanger|causer|joindre|contacter)\s+(a|avec|au|aux)?\s*(un\s+|une\s+|le\s+|la\s+|l')?(humain|personne|vrai|commercant|commercante|patron|patronne|gerant|gerante|responsable|conseiller|conseillere|vendeur|vendeuse|proprietaire|agent|quelqu'?un)/,
    /\b(commercant|commercante|patron|patronne|gerant|gerante|responsable|conseiller|conseillere|proprietaire)\s*[!?.]*$/,
    /^(humain|agent|operateur|operatrice|human)\s*[!?.]*$/,
    /\b(passez?|passe|mets?|mettez?)[\s-]+(moi[\s-]+)?(le|la|un|une)?\s*(patron|patronne|commercant|responsable|humain|conseiller)/,
    /\b(i\s+wan\s+talk|make\s+i\s+talk|i\s+want\s+talk)\s+(to|with)?\s*(somebody|someone|person|owner|oga|madam|boss)/,
    /\b(call|appelle|appelez)\s+(moi\s+)?(le\s+)?(patron|commercant|boss|oga)\b/
  ] },

  { intent: "cancel_appointment", patterns: [
    /\b(annul\w*|supprim\w*|enlev\w*)\b.{0,25}\b(rdv|rendez-?vous|reservation|creneau)/,
    /\b(rdv|rendez-?vous|reservation)\b.{0,25}\b(annul\w*|supprim\w*)/
  ] },
  { intent: "reschedule_appointment", patterns: [
    /\b(report\w*|decal\w*|deplac\w*|change\w*|modifi\w*)\b.{0,25}\b(rdv|rendez-?vous|reservation|creneau)/,
    /\b(rdv|rendez-?vous|reservation)\b.{0,25}\b(report\w*|decal\w*|deplac\w*|change\w*|modifi\w*)/
  ] },
  { intent: "appointment", patterns: [
    /\b(rdv|rendez-?vous|reserver|reservation|prendre\s+rdv|booking|book)\b/,
    /\b(creneaux?|disponibilites?)\b/,
    /\b(je\s+(veux|voudrais|souhaite)\s+(venir|passer)\s+(demain|aujourd'?hui|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche))/,
    /\b(i\s+wan\s+book|make\s+i\s+book)\b/
  ] },

  { intent: "order", patterns: [
    /\b(commander|commande|passer\s+(une\s+)?commande|je\s+(le\s+)?prends?|je\s+vais\s+prendre|je\s+veux\s+acheter|acheter|j'?achete|ajoute\w*|panier)\b/,
    /\b(je\s+prends?\s+(le|la|les|un|une|ca|cela|celui|celle))\b/,
    /\b(i\s+wan\s+buy|i\s+want\s+buy|i\s+go\s+take|make\s+i\s+order|i\s+wan\s+order|i\s+wan\s+take)\b/,
    /\bje\s+veux\s+(le|la|les|ca|celui|celle)\s+(la|n[o°]?\s*\d|\d)/
  ] },

  { intent: "recommend", patterns: [
    /\b(conseill\w*|recommand\w*|suggere\w*|suggestion|idee\s+de|quoi\s+prendre|que\s+me\s+(proposez|conseillez)|propose\w*\s+moi)\b/,
    /\b(cherche|besoin\s+d'?un?e?)\s+(un\s+|une\s+)?(cadeau|tenue|ensemble|idee)\b/,
    /\b(pour\s+(un\s+|une\s+)?(mariage|bapteme|anniversaire|soiree|fete|ceremonie|deuil|bureau|travail|cadeau))\b.*\b(quoi|que|quel|conseil|propos)/,
    /\bwetin\s+you\s+(fit\s+)?(advise|suggest|recommend)\b/
  ] },

  { intent: "hours", patterns: [
    /\b(horaires?|heures?\s+d'?ouverture|ouvert|ouverts|ferme|fermes|fermeture|vous\s+ouvrez|jusqu'?a\s+quelle\s+heure|a\s+quelle\s+heure\s+(vous\s+)?(ouvr|ferm)\w*)\b/,
    /\b(ouvrez|fermez|ouvre|ferme)\b/,
    /\b(open|opening\s+hours|wetin\s+time\s+you\s+(dey\s+)?(open|close)|you\s+don\s+open)\b/
  ] },
  { intent: "address", patterns: [
    /\bc'?est\s+ou\b/,
    /\b(adresse|localisation|situe\w*|ou\s+(est|etes|se\s+trouve)|ou\s+vous\s+(etes|trouvez)|comment\s+(venir|arriver|vous\s+trouver)|position|quartier|location)\b/,
    /\b(where\s+(you|una)\s+dey|na\s+where\s+you\s+dey|ou\s+vous\s+dey)\b/
  ] },
  { intent: "payment_info", patterns: [
    /\b(comment\s+(payer|regler|je\s+paie|on\s+paie)|moyens?\s+de\s+paiement|paiement|payer|mtn|orange\s+money|momo|mobile\s+money|om\b|numero\s+(momo|de\s+paiement)|how\s+(i|we)\s+go\s+pay)\b/
  ] },
  { intent: "delivery_info", patterns: [
    /\b(livraison|livrez|livrer|livre\w*|delivery|frais\s+de\s+(livraison|port)|expedition|expedier|envoi\s+a|vous\s+livrez|retrait|retirer|passer\s+prendre|recuperer\s+sur\s+place)\b/
  ] },

  { intent: "catalog", patterns: [
    /\b(catalogue|catalog|produits?|articles?|modeles?|collection|nouveautes?|nouveaute|promo\w*|stock|disponible\w*|dispo|menu\s+du\s+jour|carte|la\s+carte|services?\s+propos\w*|prestations?|tarifs?|liste\s+des\s+prix)\b/,
    /\b(qu'?est-?ce\s+que\s+(vous\s+)?(avez|vendez|proposez)|vous\s+(avez|vendez|proposez)\s+quoi|vous\s+vendez\s+quoi|c'?est\s+quoi\s+vos|montre\w*\s+(moi\s+)?(vos|les|ce\s+que))\b/,
    /\b(wetin\s+(you|una)\s+(get|dey\s+sell|sell)|you\s+get\b.*\b(for\s+sell|dis\s+one)|wetin\s+dey)\b/,
    /\b(tu\s+as|vous\s+avez|y'?a|il\s+y\s+a|avez-?vous)\b.{0,40}\b(en\s+stock|disponible|dispo)\b/
  ] },
  { intent: "price_question", patterns: [
    /\b(combien|c'?est\s+combien|ca\s+coute\s+combien|ca\s+fait\s+combien|quel\s+(est\s+le\s+)?prix|le\s+prix|prix\s+de|cout\s+de|tarif\s+de|na\s+how\s+much|how\s+much|dis\s+one\s+na\s+how\s+much|c'?est\s+a\s+combien)\b/
  ] },

  { intent: "thanks", patterns: [/^(merci|merci\s+beaucoup|merci\s+bien|thanks?|thank\s+you|c'?est\s+gentil|nickel|top|parfait|super|cool|genial|bravo|dieu\s+merci|na\s+so|c'?est\s+bon\s+merci|ok\s+merci)\b[\s!.]*(\w+\s*){0,3}$/] },
  { intent: "menu", patterns: [
    /^(menu|aide|help|options?|accueil|retour|recommencer|debut|start\s+over|\?+)\s*[!.]*$/,
    /\b(que\s+(pouvez|savez)-?vous\s+faire|vous\s+pouvez\s+faire\s+quoi|vous\s+faites\s+quoi|wetin\s+you\s+fit\s+do)\b/
  ] },
  { intent: "greeting", patterns: [
    /^(bonjour|bonsoir|salut|cc|coucou|hello|hi|hey|yo|bjr|bsr|slt|wesh|allo|alo|bonne\s+(journee|soiree)|how\s+far|ca\s+va|cava|on\s+dit\s+quoi|comment\s+(allez|vas)-?(vous|tu)|mbolo|nga\s+nga|salam|ca\s+dit\s+quoi|kmer)\b[\s!,.?]*(\w+\s*){0,4}$/
  ] }
];

/** Retourne la première intention reconnue (ou null). `text` doit être normalisé. */
export function matchIntent(normalizedText: string): Intent | null {
  for (const rule of RULES) if (rule.patterns.some((re) => re.test(normalizedText))) return rule.intent;
  return null;
}

/** Choix « par numéro » dans le menu principal. */
export type MenuChoice = "catalog" | "faq" | "order" | "appointment" | "handover";
