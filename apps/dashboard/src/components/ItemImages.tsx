import { ImagePlus, Sparkles, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { uploadItemImage } from "../lib/images";
import type { ItemImage } from "../lib/types";
import { Button, ConfirmDialog } from "./ui";
import { useToast } from "./toast";

/** Photos d'un article déjà enregistré : ajout, amélioration par l'IA, suppression. */
export default function ItemImages({ itemId, images, onChange }: { itemId: string; images: ItemImage[]; onChange: (imgs: ItemImage[]) => void }) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [enhancing, setEnhancing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ItemImage | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    let current = images;
    const list = [...files];
    for (let i = 0; i < list.length; i++) {
      setUploading(list.length > 1 ? `Envoi de la photo ${i + 1} sur ${list.length}…` : "Envoi de la photo…");
      try { current = [...current, await uploadItemImage(itemId, list[i])]; onChange(current); }
      catch (e) { toast(errorMessage(e), "error"); break; }
    }
    setUploading(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function enhance(img: ItemImage) {
    setEnhancing(img.id);
    try {
      const updated = await api.post<ItemImage>(`/catalog/${itemId}/images/${img.id}/enhance`);
      onChange(images.map((x) => (x.id === img.id ? updated : x)));
      toast("Photo améliorée !");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setEnhancing(null); }
  }

  async function remove() {
    if (!toDelete) return;
    setDeleting(true);
    try { await api.del(`/catalog/${itemId}/images/${toDelete.id}`); onChange(images.filter((x) => x.id !== toDelete.id)); setToDelete(null); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setDeleting(false); }
  }

  return (
    <div>
      <div className="grid grid-cols-2 gap-3">
        {images.map((img) => (
          <div key={img.id} className="overflow-hidden rounded-xl border border-slate-200">
            {(img.enhanced_url ?? img.url) ? <img src={(img.enhanced_url ?? img.url)!} alt="Photo de l'article" className="aspect-square w-full object-cover" /> : <div className="grid aspect-square place-items-center bg-slate-100 text-slate-500">Photo indisponible</div>}
            <div className="grid gap-1 p-2">
              {img.enhanced_url ? <span className="text-center text-sm font-semibold text-emerald-700">✓ Photo améliorée</span>
                : <Button className="btn-secondary btn-sm" loading={enhancing === img.id} onClick={() => enhance(img)}><Sparkles size={16} /> Améliorer l'image</Button>}
              <button className="btn-danger btn-sm" onClick={() => setToDelete(img)} aria-label="Supprimer cette photo"><Trash2 size={16} /> Supprimer</button>
            </div>
          </div>
        ))}
      </div>
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => void addFiles(e.target.files)} data-testid="photo-input" />
      <Button className="btn-secondary mt-3 w-full" loading={!!uploading} onClick={() => fileRef.current?.click()}><ImagePlus size={20} />{uploading ?? "Ajouter des photos"}</Button>
      <p className="hint">Photos de bonne lumière, article bien visible. Jusqu'à 8 photos.</p>
      <ConfirmDialog open={!!toDelete} title="Supprimer cette photo ?" confirmLabel="Oui, supprimer" danger loading={deleting} onConfirm={remove} onCancel={() => setToDelete(null)} />
    </div>
  );
}
