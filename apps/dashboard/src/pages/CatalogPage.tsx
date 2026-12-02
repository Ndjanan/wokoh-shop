import { ImageOff, Package, Plus, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Badge, Button, EmptyState, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { useToast } from "../components/toast";
import { api, errorMessage } from "../lib/api";
import { formatXaf } from "../lib/format";
import type { CatalogItem } from "../lib/types";

const KINDS = [{ v: "", label: "Tout" }, { v: "product", label: "Produits" }, { v: "service", label: "Services" }] as const;

export function stockBadge(i: CatalogItem) {
  if (!i.is_available) return <Badge tone="gray">Indisponible</Badge>;
  if (i.kind === "service") return <Badge tone="green">Disponible</Badge>;
  if (i.stock_quantity === 0) return <Badge tone="red">Rupture de stock</Badge>;
  if (i.stock_quantity !== null) return <Badge tone={i.stock_quantity <= 3 ? "orange" : "green"}>{i.stock_quantity} en stock</Badge>;
  return <Badge tone="green">Disponible</Badge>;
}

export default function CatalogPage() {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<string>("");
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const toast = useToast();

  /** Fait connaître à l'assistant les articles jamais indexés (ex. ajoutés en SQL) : lots de 4, jusqu'à ce qu'il n'en reste plus. */
  async function syncAssistant() {
    setSyncing(true);
    try {
      let done = 0, remaining = 1, guard = 0, stalled = 0;
      while (remaining > 0 && guard++ < 40) {
        const r = await api.post<{ indexed: number; failed: number; remaining: number }>("/catalog/reindex");
        done += r.indexed; remaining = r.remaining;
        stalled = r.indexed === 0 ? stalled + 1 : 0;
        if (stalled >= 2) break;
      }
      if (remaining > 0) toast(`${done} article(s) synchronisé(s), ${remaining} restent : réessayez dans quelques minutes.`, "error");
      else toast(done > 0 ? `Assistant à jour : ${done} article(s) synchronisé(s).` : "Votre assistant connaît déjà tous vos articles.");
    } catch (e) { toast(errorMessage(e), "error"); } finally { setSyncing(false); }
  }

  const load = useCallback(async (p: number, reset: boolean, query: string, k: string) => {
    setLoading(true); setError(null);
    try {
      const qs = new URLSearchParams({ page: String(p), limit: "20" });
      if (query.trim()) qs.set("q", query.trim());
      if (k) qs.set("kind", k);
      const res = await api.getPage<CatalogItem[]>(`/catalog?${qs}`);
      setItems((prev) => (reset ? res.data : [...prev, ...res.data]));
      setHasMore(!!res.meta?.has_more); setPage(p);
    } catch (e) { setError(errorMessage(e)); } finally { setLoading(false); }
  }, []);

  // recherche différée : on n'interroge pas l'API à chaque lettre tapée
  useEffect(() => { const t = setTimeout(() => void load(1, true, q, kind), q ? 350 : 0); return () => clearTimeout(t); }, [q, kind, load]);

  return (
    <>
      <PageHeader title="Mon catalogue" subtitle="Ce que votre assistant peut proposer à vos clients."
        action={<div className="flex shrink-0 gap-2">
          <Button className="btn-secondary btn-sm" loading={syncing} onClick={() => void syncAssistant()} title="Apprend vos articles à l'assistant"><RefreshCw size={16} /> Synchroniser</Button>
          <Link to="/catalogue/nouveau" className="btn-primary btn-sm"><Plus size={18} /> Ajouter</Link>
        </div>} />
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-3.5 text-slate-500" size={20} />
        <input className="input pl-10" type="search" placeholder="Rechercher un article" aria-label="Rechercher un article" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="mb-4 grid grid-cols-3 gap-2" role="tablist">
        {KINDS.map((k) => <button key={k.v} role="tab" aria-selected={kind === k.v} onClick={() => setKind(k.v)} className={`min-h-[44px] rounded-xl border font-semibold ${kind === k.v ? "border-brand-700 bg-brand-50 text-brand-800" : "border-slate-300 bg-white"}`}>{k.label}</button>)}
      </div>

      {error && <ErrorBox message={error} onRetry={() => void load(1, true, q, kind)} />}
      {!error && !loading && items.length === 0 && (
        q || kind ? <EmptyState icon={<Search />} title="Aucun résultat">Essayez un autre mot ou un autre filtre.</EmptyState>
          : <EmptyState icon={<Package />} title="Votre catalogue est vide" action={<Link to="/catalogue/nouveau" className="btn-primary"><Plus size={18} /> Ajouter mon premier article</Link>}>Ajoutez vos produits ou services avec leur prix : votre assistant pourra répondre à vos clients.</EmptyState>
      )}
      <div className="grid gap-3">
        {items.map((i) => {
          const img = i.images[0];
          const src = img?.enhanced_url ?? img?.url;
          return (
            <Link key={i.id} to={`/catalogue/${i.id}`} className="card flex gap-3">
              <div className="grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-slate-100 text-slate-400">
                {src ? <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ImageOff size={26} aria-label="Pas de photo" />}
              </div>
              <div className="min-w-0 flex-1">
                <b className="block truncate text-lg">{i.name}</b>
                <span className="font-semibold text-brand-800">{formatXaf(i.price_xaf)}</span>
                {i.kind === "service" && i.service && <span className="ml-2 text-sm text-slate-600">· {i.service.duration_minutes} min</span>}
                <div className="mt-1">{stockBadge(i)}</div>
              </div>
            </Link>
          );
        })}
      </div>
      {loading && <Spinner />}
      {!loading && hasMore && <button className="btn-secondary mt-4 w-full" onClick={() => void load(page + 1, false, q, kind)}>Voir plus d'articles</button>}
    </>
  );
}
