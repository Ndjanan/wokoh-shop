// CONFIG CLIENT — fichier principal à modifier pour un nouveau client (avec src/data/*)
export type IconName = 'truck' | 'cash' | 'headset' | 'shield' | 'medal' | 'phone' | 'pin' | 'crown' | 'shirt' | 'hoodie' | 'dress' | 'cap' | 'shoe' | 'bag' | 'star' | 'tag' | 'gift' | 'clock' | 'refresh';
export type SocialKind = 'facebook' | 'tiktok' | 'instagram' | 'youtube' | 'other';
export type Banner = { label: string; title: string; text: string; button: string; image: string };
export type ClientSiteConfig = {
  businessName: string; slug: string; tagline: string; description: string;
  primaryColor: string; secondaryColor: string;
  /** Couleur du texte posé sur la couleur principale (ex. '#fff'). Vide = noir ou blanc choisi selon la luminance. */
  onPrimary: string;
  fontFamily: string;
  websiteUrl: string; whatsappNumber: string; phoneDisplay: string; email: string; city: string; address: string;
  hours: string; currency: 'XAF'; socials: { label: string; url: string; kind: SocialKind }[];
  features: { catalog: boolean; faq: boolean; whatsappButtons: boolean; cart: boolean };
  /** Logo (fichier dans clients/<slug>/public/, ex. '/logo.svg'). Vide = pictogramme + nom de l'entreprise. */
  logo: string;
  /** Barre fine au-dessus de l'en-tête (vide = masquée). */
  topbar: { icon: IconName; text: string }[];
  hero: { label: string; title: string; text: string; button: string; proof: string; image: string };
  /** Image et icône de chaque catégorie, par nom de catégorie. Sans image : celle d'un produit de la catégorie. */
  categoryImages: Record<string, string>; categoryIcons: Record<string, IconName>;
  /** Deux bandeaux promotionnels : le premier après les produits, le second après les offres. Tableau vide = aucun bandeau. */
  banners: Banner[];
  why: { label: string; title: string }; trust: { icon: IconName; title: string; text: string }[];
  cta: { title: string; text: string; button: string; image: string };
  newsletter: { title: string; text: string; placeholder: string; button: string };
  footerTagline: string;
  /** Avis publiés par le client. Vide = la section affiche une invitation à écrire sur WhatsApp. Ne jamais inventer d'avis. */
  reviews: { name: string; text: string; role?: string }[];
  /** URL de l'API publique du client (Worker Cloudflare). Vide = données de démonstration locales. Variable PUBLIC_API_URL. */
  apiUrl: string;
  /** Affiche « Site de démonstration » dans le pied de page : mettre false pour un vrai client. */
  demoNotice: boolean;
};
const defaultClient: ClientSiteConfig = {
  businessName: 'Wokoh Shop', slug: 'wokoh-shop',
  tagline: 'La mode à votre portée !',
  description: 'Mode femme, enfants et hommes, jupes en jean, sandales et lingerie. Vêtements tendance, de qualité, pour toutes les occasions. Commande simple sur WhatsApp.',
  primaryColor: '#1F5BFF', secondaryColor: '#1648D6', onPrimary: '#FFFFFF', fontFamily: 'Plus Jakarta Sans Variable',
  websiteUrl: process.env.SITE_URL || 'https://wokoh-shop.pages.dev',
  whatsappNumber: '237654888084',
  phoneDisplay: '+237 6 54 88 80 84',
  email: 'viro9543@gmail.com', city: 'Yaoundé', address: 'Yaoundé, Cameroun',
  hours: 'Lun–Sam : 9h–19h', currency: 'XAF',
  socials: [{ label: 'Facebook', url: '#', kind: 'facebook' }, { label: 'TikTok', url: '#', kind: 'tiktok' }, { label: 'Instagram', url: '#', kind: 'instagram' }, { label: 'YouTube', url: '#', kind: 'youtube' }],
  features: { catalog: true, faq: true, whatsappButtons: true, cart: true },
  logo: '', topbar: [],
  hero: { label: 'Mode & style', title: 'Affirmez votre style au quotidien', text: 'Des vêtements tendance, de qualité, pour toutes les occasions. Choisissez, ajoutez au panier, commandez sur WhatsApp.', button: 'Voir la boutique', proof: 'Commande simple et directe sur WhatsApp', image: '/demo/produits/61.jpg' },
  categoryImages: {},
  categoryIcons: { 'Ensembles Femmes': 'dress', 'Jupes en jean': 'dress', 'Filles': 'shirt', 'Garçons': 'shirt', 'Hommes': 'shirt', 'Sandales': 'shoe', 'Lingerie': 'tag' },
  banners: [
    { label: 'Offre spéciale', title: 'La mode des petits aussi', text: 'Ensembles, jupes et salopettes pour enfants : découvrez la sélection du moment.', button: 'Acheter maintenant', image: '/demo/produits/31.jpg' },
    { label: 'Nouvelle collection', title: 'Des tenues pour les garçons', text: 'Jeans cargo, ensembles et chemises : des pièces choisies avec soin, livrées partout au Cameroun.', button: 'Explorer', image: '/demo/produits/25.jpg' }
  ],
  why: { label: 'Pourquoi nous choisir', title: 'Le bon choix pour toute la famille' },
  trust: [{ icon: 'truck', title: 'Livraison partout', text: 'Dans tout le Cameroun' }, { icon: 'shield', title: 'Paiement à la livraison', text: 'Vous payez à la réception' }, { icon: 'headset', title: 'Service client', text: 'Réponse sur WhatsApp' }, { icon: 'refresh', title: 'Échange facile', text: 'Selon nos conditions' }],
  cta: { title: 'Prêt à vous faire plaisir ? Découvrez nos meilleures offres', text: 'Parcourez toute la boutique et trouvez votre prochaine tenue.', button: 'Voir la boutique', image: '/demo/produits/40.jpg' },
  newsletter: { title: 'Abonnez-vous à notre newsletter', text: 'Recevez nos nouveautés et offres spéciales en avant-première.', placeholder: 'Votre adresse e-mail', button: "S'abonner" },
  footerTagline: 'La mode à votre portée !',
  reviews: [],
  apiUrl: (process.env.PUBLIC_API_URL || '').replace(/\/+$/, ''),
  demoNotice: false,
};

/**
 * Un client = un dossier `clients/<slug>/` (site.config.ts, theme.css, public/). Le site est construit pour UN client :
 *   CLIENT_SLUG=mon-client npm run build      (npm run deploy-client le fait pour vous)
 * Sans CLIENT_SLUG : configuration de démonstration ci-dessus.
 */
const overrides = import.meta.glob('../../../../clients/*/site.config.ts', { eager: true }) as Record<string, { default: Partial<ClientSiteConfig> }>;
export const clientSlug = process.env.CLIENT_SLUG || '';
function resolve(): ClientSiteConfig {
  if (!clientSlug) return defaultClient;
  const key = Object.keys(overrides).find((k) => k.includes(`/clients/${clientSlug}/site.config.ts`));
  if (!key) throw new Error(`[site] CLIENT_SLUG="${clientSlug}" mais clients/${clientSlug}/site.config.ts est introuvable (npm run new-client le crée).`);
  const o = overrides[key]!.default;
  // Un client qui change le nom repart de zéro sur les blocs de démonstration (image, textes) : il fournit les siens.
  return {
    ...defaultClient, ...o,
    features: { ...defaultClient.features, ...(o.features ?? {}) },
    hero: { ...defaultClient.hero, ...(o.hero ?? {}) },
    why: { ...defaultClient.why, ...(o.why ?? {}) }, cta: { ...defaultClient.cta, ...(o.cta ?? {}) },
    newsletter: { ...defaultClient.newsletter, ...(o.newsletter ?? {}) },
    socials: o.socials ?? defaultClient.socials, apiUrl: o.apiUrl ?? defaultClient.apiUrl
  };
}
export const client: ClientSiteConfig = resolve();

/** CSS propre au client (clients/<slug>/theme.css), injecté après la feuille de style du modèle. */
const themes = import.meta.glob('../../../../clients/*/theme.css', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
export const clientThemeCss: string = (clientSlug && Object.entries(themes).find(([k]) => k.includes(`/clients/${clientSlug}/theme.css`))?.[1]) || '';

/** Couleur de texte lisible (noir ou blanc) sur une couleur de fond donnée, selon sa luminance (WCAG). */
export function onColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#14110F';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return L > 0.3 ? '#14110F' : '#FFFFFF';
}
