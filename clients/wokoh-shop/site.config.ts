// Configuration du SITE VITRINE de Wokoh Shop — c'est (avec theme.css) le seul fichier à adapter pour l'interface.
// Tout ce qui n'est pas listé ici reprend la valeur du modèle (apps/site/src/config/client.ts).
import type { ClientSiteConfig } from '../../apps/site/src/config/client';

const config: Partial<ClientSiteConfig> = {
  businessName: 'Wokoh Shop',
  slug: 'wokoh-shop',
  tagline: 'La mode à votre portée !',
  description: 'Mode femme, enfants et hommes, jupes en jean, sandales et lingerie. Vêtements tendance, de qualité, pour toutes les occasions. Commande simple sur WhatsApp.',
  primaryColor: '#1F5BFF',
  secondaryColor: '#1648D6',
  websiteUrl: 'https://wokoh-shop.viro9543.workers.dev',
  whatsappNumber: '237600000000', // format 237XXXXXXXXX, sans + ni espace  ← À REMPLACER
  email: 'contact@exemple.cm',
  city: 'Yaoundé',
  address: 'Adresse complète',
  hours: 'Lun–Sam : 9h–19h',
  socials: [], // ex. [{ label: 'Facebook', url: 'https://facebook.com/...' }]
  demoNotice: false,
};
export default config;
