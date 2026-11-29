import { ArrowLeft, Bot, Send, TriangleAlert, UserX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useSummary } from "../components/SummaryContext";
import { useToast } from "../components/toast";
import { Button, ConfirmDialog, ErrorBox, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { fmtDateTime, phoneDisplay } from "../lib/format";
import type { ChatMessage, ConversationDetail } from "../lib/types";

const textOf = (m: ChatMessage) => m.body || (m.transcription ? `🎤 ${m.transcription}` : m.content_type === "image" ? "📷 Photo" : m.content_type === "audio" ? "🎤 Message vocal" : "…");

export default function ConversationThreadPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const { reload: reloadSummary } = useSummary();
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]); // du plus récent au plus ancien (ordre de l'API)
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);
  const [erasing, setErasing] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const loadConv = useCallback(async () => { setConv(await api.get<ConversationDetail>(`/conversations/${id}`)); }, [id]);
  const loadFirst = useCallback(async () => {
    const res = await api.getPage<ChatMessage[]>(`/conversations/${id}/messages?page=1&limit=40`);
    setMessages((prev) => { const ids = new Set(res.data.map((m) => m.id)); return [...res.data, ...prev.filter((m) => !ids.has(m.id))].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)); });
    return res.meta;
  }, [id]);

  useEffect(() => {
    let off = false;
    setLoading(true);
    Promise.all([loadConv(), loadFirst()]).then(([, meta]) => { if (!off) { setHasMore(!!meta?.has_more); setLoading(false); } }, (e) => { if (!off) { setError(errorMessage(e)); setLoading(false); } });
    // nouveaux messages : on relit la première page toutes les 15 s tant que l'écran est visible
    const t = setInterval(() => { if (document.visibilityState === "visible") { void loadFirst().catch(() => {}); void loadConv().catch(() => {}); } }, 15_000);
    return () => { off = true; clearInterval(t); };
  }, [loadConv, loadFirst]);

  useEffect(() => { if (page === 1) bottom.current?.scrollIntoView?.({ block: "end" }); }, [messages.length, page]);

  async function older() {
    try { const res = await api.getPage<ChatMessage[]>(`/conversations/${id}/messages?page=${page + 1}&limit=40`); setMessages((p) => [...p, ...res.data]); setHasMore(!!res.meta?.has_more); setPage(page + 1); }
    catch (e) { toast(errorMessage(e), "error"); }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true); setSendError(null);
    try { await api.post(`/conversations/${id}/reply`, { text: text.trim() }); setText(""); await Promise.all([loadFirst(), loadConv()]); reloadSummary(); }
    catch (err) { setSendError(errorMessage(err)); } finally { setSending(false); }
  }

  async function resume() {
    setResuming(true);
    try { await api.post(`/conversations/${id}/resume-bot`); toast("L'assistant reprend la conversation."); await loadConv(); reloadSummary(); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setResuming(false); }
  }

  async function erase() {
    if (!conv?.contact) return;
    setErasing(true);
    try { await api.post(`/contacts/${conv.contact.id}/erase`, { confirm: true }); toast("Les données de ce client ont été supprimées."); setEraseOpen(false); nav("/conversations", { replace: true }); }
    catch (e) { toast(errorMessage(e), "error"); } finally { setErasing(false); }
  }

  if (loading) return <Spinner />;
  if (error || !conv) return <ErrorBox message={error ?? "Conversation introuvable."} />;
  const name = conv.contact?.display_name ?? (conv.contact?.whatsapp_id ? phoneDisplay(conv.contact.whatsapp_id) : "Client");
  const ordered = [...messages].reverse();

  return (
    <div className="space-y-3">
      <Link to="/conversations" className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-brand-800"><ArrowLeft size={20} /> Messages</Link>
      <div><h1 className="text-xl font-extrabold">{name}</h1>{conv.contact?.whatsapp_id && conv.contact.display_name && <p className="text-slate-600">{phoneDisplay(conv.contact.whatsapp_id)}</p>}</div>

      {conv.needs_human && (
        <div role="alert" className="rounded-2xl border-2 border-red-300 bg-red-50 p-3 text-red-900">
          <p className="flex items-center gap-2 font-bold"><TriangleAlert size={18} /> Ce client attend votre réponse</p>
          <p className="mb-2 text-sm">L'assistant s'est mis en retrait. Répondez ci-dessous, puis rendez-lui la main quand c'est réglé.</p>
          <Button className="btn-secondary btn-sm" loading={resuming} onClick={resume}><Bot size={16} /> Rendre la main à l'assistant</Button>
        </div>)}

      <div className="rounded-2xl bg-slate-100 p-3">
        {hasMore && <button className="btn-secondary btn-sm mb-3 w-full" onClick={older}>Afficher les anciens messages</button>}
        <div className="grid gap-2">{ordered.map((m) => { const mine = m.sender !== "customer"; return (
          <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-2xl px-3 py-2 ${mine ? "bg-brand-100 text-slate-900" : "bg-white text-slate-900"}`}>
              {mine && <span className="mb-0.5 block text-xs font-bold text-brand-800">{m.sender === "bot" ? "Assistant" : "Vous"}</span>}
              <p className="whitespace-pre-line break-words">{textOf(m)}</p><span className="mt-0.5 block text-right text-xs text-slate-600">{fmtDateTime(m.created_at)}</span>
            </div></div>); })}</div>
        <div ref={bottom} />
      </div>

      {conv.window_open ? (
        <form onSubmit={send} className="space-y-2">
          <label htmlFor="reply" className="label">Votre réponse</label>
          <textarea id="reply" className="input min-h-[88px] py-2" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Écrivez à votre client…" />
          {sendError && <p role="alert" className="font-medium text-red-700">{sendError}</p>}
          <Button type="submit" loading={sending} disabled={!text.trim()} className="btn-primary w-full"><Send size={18} /> Envoyer sur WhatsApp</Button>
        </form>
      ) : (
        <p role="note" className="rounded-2xl bg-amber-50 p-3 text-amber-900"><b>La fenêtre WhatsApp de 24 h est fermée.</b> Vous ne pouvez plus écrire librement à ce client : WhatsApp l'interdit tant qu'il ne vous a pas réécrit.</p>
      )}

      {conv.contact && !conv.contact.anonymized && <button className="btn-ghost w-full text-red-700" onClick={() => setEraseOpen(true)}><UserX size={18} /> Supprimer les données de ce client</button>}
      <ConfirmDialog open={eraseOpen} title="Supprimer les données de ce client ?" confirmLabel="Oui, supprimer ses données" danger loading={erasing} onConfirm={erase} onCancel={() => setEraseOpen(false)}>
        Son nom, son numéro et le contenu de ses messages seront effacés définitivement. Vos commandes restent dans votre comptabilité, sans son identité.
      </ConfirmDialog>
    </div>
  );
}
