import { client } from '../config/client';
export const fcfa = (n: number) => n <= 0 ? 'Prix sur demande' : new Intl.NumberFormat('fr-FR').format(n).replace(/[\u202f\u00a0]/g, ' ') + ' FCFA';
export const waLink = (msg: string) => `https://wa.me/${client.whatsappNumber}?text=${encodeURIComponent(msg)}`;
export const abs = (path: string) => new URL(path, client.websiteUrl).href;
