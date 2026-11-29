// Configuration du SITE VITRINE de Entreprise Exemple — c'est (avec theme.css) le seul fichier à adapter pour l'interface.
// Tout ce qui n'est pas listé ici reprend la valeur du modèle (apps/site/src/config/client.ts).
import type { ClientSiteConfig } from '../../apps/site/src/config/client';

const config: Partial<ClientSiteConfig> = {
  businessName: 'Entreprise Exemple',
  slug: '_exemple',
  tagline: 'Votre accroche en une phrase.',
  description: 'Décrivez votre entreprise en deux phrases (utilisé par Google et les réseaux sociaux).',
  primaryColor: '#F97316',
  secondaryColor: '#EA580C',
  websiteUrl: 'https://exemple.pages.dev',
  whatsappNumber: '237600000000', // format 237XXXXXXXXX, sans + ni espace  ← À REMPLACER
  email: 'contact@exemple.cm',
  city: 'Yaoundé',
  address: 'Adresse complète',
  hours: 'Lun–Sam : 9h–19h',
  socials: [], // ex. [{ label: 'Facebook', url: 'https://facebook.com/...' }]
  demoNotice: false,
};
export default config;
