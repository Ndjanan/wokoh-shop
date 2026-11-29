import type { Db } from './http';
import { ApiError } from './types';

/** Bucket privé (créé par la migration 0300). Tout passe par des URLs signées. */
export const BUCKET = 'catalog-images';
export const MAX_IMAGES_PER_ITEM = 8;
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export type ImageMime = keyof typeof IMAGE_TYPES;
const SIGNED_URL_TTL_SEC = 3600;

/** Les images d'un article vivent TOUJOURS sous « <businessId>/<itemId>/ » : c'est ce qui isole les commerçants. */
export const imagePrefix = (businessId: string, itemId: string) => `${businessId}/${itemId}/`;

export async function signPaths(db: Db, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return out;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls(unique, SIGNED_URL_TTL_SEC);
  if (error) {
    console.error(JSON.stringify({ level: 'warn', scope: 'business-api', action: 'sign-urls', message: error.message }));
    return out; // l'écran s'affichera sans photos plutôt que de planter
  }
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  return out;
}

export function assertOwnPath(path: string, businessId: string, itemId: string) {
  if (!path.startsWith(imagePrefix(businessId, itemId)) || path.includes('..')) {
    throw new ApiError(422, 'chemin_invalide', "Cette image n'appartient pas à cet article.");
  }
}
