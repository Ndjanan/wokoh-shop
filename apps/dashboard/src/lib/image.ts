const ALLOWED = ["image/jpeg", "image/png", "image/webp"];

/**
 * Réduit la photo AVANT l'envoi (1280 px max, JPEG) : un cliché de téléphone de 5 Mo devient ~200 Ko,
 * ce qui compte beaucoup sur un réseau mobile camerounais.
 */
export async function compressImage(file: File, maxSide = 1280, quality = 0.8): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob) return blob;
  } catch { /* format non décodable : on tente l'original ci-dessous */ }
  if (ALLOWED.includes(file.type) && file.size <= 5 * 1024 * 1024) return file;
  throw new Error("Cette photo n'est pas compatible. Utilisez une photo JPG ou PNG.");
}
