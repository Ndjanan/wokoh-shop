# Modèles WhatsApp à faire approuver (IA-2)

Les modèles (« templates ») sont les **seuls** messages que le bot peut envoyer **hors de la fenêtre de 24 h** après le dernier message du client.
Dans la fenêtre, le bot envoie du texte libre. Le code attend exactement ces noms et cet ordre de variables
(`apps/api/src/engine/actions.ts` → `TEMPLATES`). Langue : **`fr`** (constante `TEMPLATE_LANGUAGE` dans `whatsapp/messenger.ts` : elle doit
être identique au code de langue choisi chez Meta).

> Où les créer : tableau de bord Zernio (Templates) ou API templates de Zernio — voir https://docs.zernio.com/platforms/whatsapp/templates
> (**À VÉRIFIER** : le corps exact de l'appel de création n'a pas été lu). Chaque commerçant dispose de son propre compte WhatsApp Business :
> les modèles doivent exister **sur chaque compte** (ou sur le compte partagé si Zernio/Meta le permettent — voir QUESTIONS_OUVERTES.md).

## Règles Meta à respecter lors de la création
- Une variable ne peut être ni la toute première ni la toute dernière chose du texte (les textes ci-dessous commencent et finissent par du texte fixe).
- Variables numérotées `{{1}}`, `{{2}}`… sans trou ; fournir un exemple pour chacune au moment de la soumission.
- Un modèle **utilitaire** ne doit contenir aucune promotion. Un contenu promotionnel est classé **marketing** (toujours facturé, et il exige le consentement du client).
- Le délai d'approbation est variable : soumettre les modèles **avant** d'activer le premier commerçant.

## 1. `confirmation_commande` — catégorie UTILITAIRE — 4 variables
Envoyé quand le commerçant clique « Paiement reçu » et que la fenêtre de 24 h est fermée.

| Variable | Contenu | Exemple |
|---|---|---|
| `{{1}}` | nom du client | Awa |
| `{{2}}` | numéro de commande | CMD-K7M2QX |
| `{{3}}` | montant | 30 000 FCFA |
| `{{4}}` | nom du commerce | Chez Mado |

> Bonjour {{1}}, votre commande {{2}} d'un montant de {{3}} est bien confirmée chez {{4}}. Nous la préparons et nous vous tiendrons informé(e). Merci pour votre confiance.

## 2. `rappel_rdv` — catégorie UTILITAIRE — 5 variables
Envoyé par le cron `sendAppointmentReminders` quand la fenêtre de 24 h est fermée.

| Variable | Contenu | Exemple |
|---|---|---|
| `{{1}}` | nom du client | Awa |
| `{{2}}` | service | Coupe femme |
| `{{3}}` | jour | mardi 24 novembre |
| `{{4}}` | heure | 8h30 |
| `{{5}}` | nom du commerce | Chez Mado |

> Bonjour {{1}}, nous vous rappelons votre rendez-vous « {{2}} » le {{3}} à {{4}} chez {{5}}. Pour annuler ou reporter, répondez simplement à ce message. À bientôt !

## 3. `retrait_magasin` — catégorie UTILITAIRE — 4 variables
Envoyé par `notifyOrderReadyForPickup` (commande prête à retirer) hors fenêtre.

| Variable | Contenu | Exemple |
|---|---|---|
| `{{1}}` | nom du client | Awa |
| `{{2}}` | numéro de commande | CMD-K7M2QX |
| `{{3}}` | nom du commerce | Chez Mado |
| `{{4}}` | adresse | Bastos, Yaoundé |

> Bonjour {{1}}, votre commande {{2}} est prête ! Vous pouvez venir la retirer chez {{3}} ({{4}}). Pensez à indiquer votre numéro de commande. À très vite.

## 4. `relance_client` — catégorie MARKETING — 2 variables (optionnel)
**Non envoyé automatiquement** par le moteur : un modèle marketing exige `marketing_consent_at` et est toujours facturé. À créer seulement si le
commerçant active des relances avec consentement (fonction à ajouter plus tard).

> Bonjour {{1}}, c'est {{2}}. Votre panier vous attend : souhaitez-vous finaliser votre commande ? Répondez simplement à ce message. Pour ne plus recevoir nos messages, répondez STOP.

## Ce que le moteur ne fait JAMAIS
- Texte libre hors fenêtre de 24 h (bloqué dans `engine/outbox.ts`).
- Aucun message après « STOP » (sauf la confirmation du STOP elle-même) ; « START » réactive.
- Aucun message promotionnel sans `marketing_consent_at`.
- Hors fenêtre et sans modèle prévu (ex. « en préparation », « livrée ») : **aucun envoi**, on ne force rien.

## Coûts (à connaître avant de fixer les prix)
Faits relevés dans la doc Zernio et Meta (consultés pour ce livrable) :
- Meta facture **par message délivré**, par catégorie et par pays du destinataire ; Zernio ne prend pas de marge sur Meta.
- **À partir du 1er octobre 2026**, les réponses libres dans la fenêtre de 24 h (« service ») **ne sont plus gratuites** au-delà de **1 000 messages gratuits par numéro et par mois** ; les modèles utilitaires envoyés dans la fenêtre ne sont plus gratuits non plus.
- La **fenêtre gratuite d'entrée publicitaire (Click-to-WhatsApp) dure 72 heures** et rend gratuits tous les messages, modèles compris. (Le cahier des charges parlait de 7 jours : 7 jours est la durée d'attribution publicitaire, pas de gratuité.)
- Un numéro WhatsApp Business doit avoir un moyen de paiement valide chez Meta, sinon Meta bloque les envois facturables après les messages gratuits.
- Chaque message du bot compte : une photo d'article = 1 message. Les parcours « 3 à 5 articles avec photo » coûtent donc 3 à 5 messages (voir HANDOFF_2.md, « Alertes »).
Tarifs par pays : https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing (aucun chiffre n'est inventé ici).
