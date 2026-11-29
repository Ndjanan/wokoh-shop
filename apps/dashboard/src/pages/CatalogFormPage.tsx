import { ArrowLeft, ImagePlus, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ItemImages from "../components/ItemImages";
import { useToast } from "../components/toast";
import { Button, ConfirmDialog, ErrorBox, Field, Spinner, Toggle } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { uploadItemImage } from "../lib/images";
import { useAsync } from "../lib/useAsync";
import type { CatalogItem, ItemImage } from "../lib/types";

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];
interface VariantRow { name: string; options: string }
const splitOptions = (s: string) => [...new Set(s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean))];

export default function CatalogFormPage() {
  const { id } = useParams();
  const isNew = !id;
  const nav = useNavigate();
  const toast = useToast();
  const { data: item, error: loadError, loading, reload } = useAsync(() => (isNew ? Promise.resolve(null) : api.get<CatalogItem>(`/catalog/${id}`)), [id]);

  const [kind, setKind] = useState<"product" | "service">("product");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [variants, setVariants] = useState<VariantRow[]>([]);
  const [unlimited, setUnlimited] = useState(true);
  const [stock, setStock] = useState("");
  const [available, setAvailable] = useState(true);
  const [duration, setDuration] = useState(30);
  const [images, setImages] = useState<ItemImage[]>([]);
  const [pending, setPending] = useState<File[]>([]); // photos choisies avant la création de l'article
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pendingInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!item) return;
    setKind(item.kind); setName(item.name); setPrice(String(item.price_xaf)); setDescription(item.description ?? ""); setCategory(item.category ?? "");
    setVariants(item.variants.map((v) => ({ name: v.name, options: v.options.join(", ") })));
    setUnlimited(item.stock_quantity === null); setStock(item.stock_quantity === null ? "" : String(item.stock_quantity));
    setAvailable(item.is_available); setDuration(item.service?.duration_minutes ?? 30); setImages(item.images);
  }, [item]);

  function validate() {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = "Donnez un nom à votre article.";
    if (!/^\d+$/.test(price.trim())) e.price = "Entrez le prix en FCFA, en chiffres (par exemple 5000).";
    if (kind === "product" && !unlimited && !/^\d+$/.test(stock.trim())) e.stock = "Entrez la quantité en stock (un nombre).";
    variants.forEach((v, i) => { if ((v.name.trim() || v.options.trim()) && (!v.name.trim() || splitOptions(v.options).length === 0)) e[`variant${i}`] = "Indiquez le nom (ex. Taille) et au moins un choix (ex. S, M, L)."; });
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!validate()) return;
    const body = {
      name: name.trim(), price_xaf: Number(price), description: description.trim() || null, category: category.trim() || null,
      variants: variants.filter((v) => v.name.trim()).map((v) => ({ name: v.name.trim(), options: splitOptions(v.options) })),
      is_available: available,
      ...(kind === "product" ? { stock_quantity: unlimited ? null : Number(stock) } : { service: { duration_minutes: duration } })
    };
    setSaving("Enregistrement…");
    try {
      if (isNew) {
        const created = await api.post<CatalogItem>("/catalog", { kind, ...body });
        let failed = 0;
        for (let i = 0; i < pending.length; i++) {
          setSaving(`Envoi de la photo ${i + 1} sur ${pending.length}…`);
          try { await uploadItemImage(created.id, pending[i]); } catch { failed++; }
        }
        if (failed) { toast(`Article enregistré, mais ${failed} photo(s) n'ont pas pu être envoyées. Ajoutez-les ici.`, "error"); nav(`/catalogue/${created.id}`, { replace: true }); }
        else { toast("Article ajouté !"); nav("/catalogue", { replace: true }); }
      } else {
        await api.patch(`/catalog/${id}`, body);
        toast("Modifications enregistrées."); nav("/catalogue");
      }
    } catch (e) { toast(errorMessage(e), "error"); } finally { setSaving(null); }
  }

  async function remove() {
    setSaving("Suppression…");
    try { await api.del(`/catalog/${id}`); toast("Article supprimé."); nav("/catalogue", { replace: true }); }
    catch (e) { toast(errorMessage(e), "error"); setSaving(null); setConfirmDelete(false); }
  }

  if (loading && !isNew) return <Spinner />;
  if (loadError) return <ErrorBox message={loadError} onRetry={reload} />;

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <Link to="/catalogue" className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-brand-800"><ArrowLeft size={20} /> Retour au catalogue</Link>
      <h1 className="text-2xl font-extrabold">{isNew ? "Ajouter un article" : "Modifier l'article"}</h1>

      {isNew && (
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Type d'article">
          {([["product", "Un produit"], ["service", "Un service"]] as const).map(([k, l]) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={`min-h-[52px] rounded-xl border-2 font-bold ${kind === k ? "border-brand-700 bg-brand-50 text-brand-800" : "border-slate-300 bg-white"}`}>{l}</button>
          ))}
        </div>
      )}

      <div className="card space-y-4">
        <Field label="Nom" error={errors.name}>{(fid, d) => <input id={fid} aria-describedby={d} className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={kind === "service" ? "Ex. Tresses africaines" : "Ex. Robe en pagne"} />}</Field>
        <Field label="Prix (FCFA)" error={errors.price}>{(fid, d) => <input id={fid} aria-describedby={d} className="input" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\s/g, ""))} placeholder="5000" />}</Field>
        <Field label="Description (facultatif)" hint="Laissez vide : l'assistant en écrit une à partir de votre photo et de votre fiche.">{(fid, d) => <textarea id={fid} aria-describedby={d} className="input min-h-[96px] py-2" rows={3} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <Field label="Catégorie (facultatif)">{(fid) => <input id={fid} className="input" value={category} maxLength={60} onChange={(e) => setCategory(e.target.value)} placeholder="Ex. Robes, Coiffure…" />}</Field>
      </div>

      {kind === "service" ? (
        <div className="card"><Field label="Durée du service">{(fid) => <select id={fid} className="input" value={duration} onChange={(e) => setDuration(Number(e.target.value))}>{[...new Set([...DURATIONS, duration])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} minutes`}</option>)}</select>}</Field>
          <p className="hint">Sert à proposer des créneaux de rendez-vous à vos clients.</p></div>
      ) : (
        <div className="card space-y-3">
          <b className="block">Stock</b>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Gestion du stock">
            <button type="button" role="radio" aria-checked={unlimited} onClick={() => setUnlimited(true)} className={`min-h-[48px] rounded-xl border-2 font-semibold ${unlimited ? "border-brand-700 bg-brand-50" : "border-slate-300"}`}>Toujours disponible</button>
            <button type="button" role="radio" aria-checked={!unlimited} onClick={() => setUnlimited(false)} className={`min-h-[48px] rounded-xl border-2 font-semibold ${!unlimited ? "border-brand-700 bg-brand-50" : "border-slate-300"}`}>Je compte mon stock</button>
          </div>
          {!unlimited && <Field label="Quantité en stock" error={errors.stock}>{(fid, d) => <input id={fid} aria-describedby={d} className="input" inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value)} />}</Field>}
        </div>
      )}

      <div className="card space-y-3">
        <b className="block">Tailles, couleurs… (facultatif)</b>
        {variants.map((v, i) => (
          <div key={i} className="space-y-2 rounded-xl bg-slate-50 p-3">
            <div className="flex gap-2">
              <input className="input" aria-label="Nom du choix (ex. Taille)" placeholder="Taille" value={v.name} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <button type="button" className="btn-secondary px-3" aria-label="Retirer ce choix" onClick={() => setVariants(variants.filter((_, j) => j !== i))}><X size={18} /></button>
            </div>
            <input className="input" aria-label="Valeurs possibles, séparées par des virgules" placeholder="S, M, L, XL" value={v.options} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} />
            {errors[`variant${i}`] && <p className="text-sm font-medium text-red-700">{errors[`variant${i}`]}</p>}
          </div>
        ))}
        {variants.length < 5 && <button type="button" className="btn-secondary btn-sm" onClick={() => setVariants([...variants, { name: "", options: "" }])}><Plus size={16} /> Ajouter un choix (taille, couleur…)</button>}
      </div>

      <div className="card flex items-center gap-3">
        <div className="flex-1"><b className="block">Disponible à la vente</b><span className="text-sm text-slate-600">Désactivez pour le cacher à votre assistant.</span></div>
        <Toggle checked={available} onChange={setAvailable} label="Disponible à la vente" />
      </div>

      <div className="card">
        <b className="mb-3 block">Photos</b>
        {isNew ? (
          <>
            {pending.length > 0 && <ul className="mb-3 grid gap-2">{pending.map((f, i) => <li key={i} className="flex items-center gap-2 rounded-xl bg-slate-50 p-2"><span className="min-w-0 flex-1 truncate">{f.name}</span><button type="button" className="btn-secondary btn-sm" aria-label={`Retirer ${f.name}`} onClick={() => setPending(pending.filter((_, j) => j !== i))}><Trash2 size={16} /></button></li>)}</ul>}
            <input ref={pendingInput} type="file" accept="image/*" multiple hidden data-testid="pending-photos" onChange={(e) => { setPending([...pending, ...[...(e.target.files ?? [])]].slice(0, 8)); e.target.value = ""; }} />
            <button type="button" className="btn-secondary w-full" onClick={() => pendingInput.current?.click()}><ImagePlus size={20} /> Choisir des photos</button>
            <p className="hint">Vous pourrez ensuite demander à l'assistant d'améliorer chaque photo.</p>
          </>
        ) : <ItemImages itemId={id!} images={images} onChange={setImages} />}
      </div>

      <div className="sticky bottom-20 z-10 grid gap-2 bg-gradient-to-t from-slate-50 pt-2 md:bottom-0">
        <Button type="submit" loading={!!saving} className="btn-primary w-full">{saving ?? (isNew ? "Ajouter l'article" : "Enregistrer")}</Button>
        {!isNew && <button type="button" className="btn-danger w-full" onClick={() => setConfirmDelete(true)} disabled={!!saving}><Trash2 size={18} /> Supprimer cet article</button>}
      </div>
      <ConfirmDialog open={confirmDelete} title="Supprimer cet article ?" confirmLabel="Oui, supprimer" danger loading={!!saving} onConfirm={remove} onCancel={() => setConfirmDelete(false)}>
        Il ne sera plus proposé à vos clients. Les anciennes commandes qui le contiennent restent visibles.
      </ConfirmDialog>
    </form>
  );
}
