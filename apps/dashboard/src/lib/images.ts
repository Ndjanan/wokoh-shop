import { api, ApiClientError } from "./api";
import { compressImage } from "./image";
import { supabase } from "./supabase";
import type { ItemImage } from "./types";

/** Envoi d'une photo : compression -> URL signée (API) -> envoi direct à Supabase Storage -> enregistrement (API). */
export async function uploadItemImage(itemId: string, file: File): Promise<ItemImage> {
  let blob: Blob;
  try { blob = await compressImage(file); } catch (e) { throw new ApiClientError(422, "photo_invalide", (e as Error).message); }
  const { bucket, path, token } = await api.post<{ bucket: string; path: string; token: string }>(`/catalog/${itemId}/images/upload-url`, { content_type: blob.type });
  const { error } = await supabase.storage.from(bucket).uploadToSignedUrl(path, token, blob, { contentType: blob.type });
  if (error) throw new ApiClientError(502, "envoi_photo", "La photo n'a pas pu être envoyée. Vérifiez votre réseau et réessayez.");
  return api.post<ItemImage>(`/catalog/${itemId}/images`, { storage_path: path });
}
