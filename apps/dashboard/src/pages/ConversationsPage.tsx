import { MessageCircle, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState, ErrorBox, PageHeader, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { phoneDisplay, timeAgo } from "../lib/format";
import type { ConversationSummary } from "../lib/types";

export default function ConversationsPage() {
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (p: number, reset: boolean) => {
    setLoading(true); setError(null);
    try {
      const res = await api.getPage<ConversationSummary[]>(`/conversations?page=${p}&limit=20`);
      setList((prev) => (reset ? res.data : [...prev, ...res.data])); setHasMore(!!res.meta?.has_more); setPage(p);
    } catch (e) { setError(errorMessage(e)); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(1, true); }, [load]);

  // Les clients qui attendent un humain passent en premier (ordre récent conservé ensuite).
  const sorted = useMemo(() => [...list].sort((a, b) => Number(b.needs_human) - Number(a.needs_human)), [list]);

  return (
    <>
      <PageHeader title="Messages" subtitle="Les conversations de vos clients sur WhatsApp." />
      {error && <ErrorBox message={error} onRetry={() => void load(1, true)} />}
      {!error && !loading && list.length === 0 && <EmptyState icon={<MessageCircle />} title="Aucune conversation">Les messages de vos clients apparaîtront ici.</EmptyState>}
      <div className="grid gap-2">
        {sorted.map((c) => (
          <Link key={c.id} to={`/conversations/${c.id}`} className={`card flex items-start gap-3 ${c.needs_human ? "border-2 border-red-300 bg-red-50" : ""}`}>
            <div className={`grid h-11 w-11 shrink-0 place-items-center rounded-full font-bold ${c.needs_human ? "bg-red-600 text-white" : "bg-brand-100 text-brand-800"}`}>{(c.contact?.display_name ?? "C").slice(0, 1).toUpperCase()}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2"><b className="truncate">{c.contact?.display_name ?? (c.contact?.whatsapp_id ? phoneDisplay(c.contact.whatsapp_id) : "Client")}</b><span className="shrink-0 text-xs text-slate-600">{timeAgo(c.last_message_at)}</span></div>
              {c.needs_human && <p className="flex items-center gap-1 text-sm font-bold text-red-800"><TriangleAlert size={15} /> Ce client attend votre réponse</p>}
              <p className="truncate text-slate-700">{c.preview ?? "…"}</p>
            </div>
          </Link>
        ))}
      </div>
      {loading && <Spinner />}
      {!loading && hasMore && <button className="btn-secondary mt-4 w-full" onClick={() => void load(page + 1, false)}>Voir plus de conversations</button>}
    </>
  );
}
