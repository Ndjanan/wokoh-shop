import { Hono } from 'hono';
import { z } from 'zod';
import { db, getOwned, idParam, ok, pageSchema, paginate, parseBody, parseQuery, rangeOf, unwrap } from './http';
import type { BusinessEnv, Row } from './types';

export const faqRoutes = new Hono<BusinessEnv>();

const keywords = z.array(z.string().trim().min(1).max(40)).max(10);
const faqBase = z.object({
  question: z.string().trim().min(3).max(300),
  answer: z.string().trim().min(1).max(1500),
  keywords: keywords.default([]),
  is_active: z.boolean().default(true)
}).strict();
const updateSchema = faqBase.partial().strict();

const out = (r: Row) => ({
  id: r.id, question: r.question, answer: r.answer, keywords: r.keywords ?? [], is_active: r.is_active, created_at: r.created_at, updated_at: r.updated_at
});

faqRoutes.get('/faqs', async (c) => {
  const { page, limit } = parseQuery(c, pageSchema.extend({ limit: z.coerce.number().int().min(1).max(200).default(100) }));
  const [from, to] = rangeOf(page, limit);
  const rows = unwrap(
    await db(c).from('faqs').select('*').eq('business_id', c.var.businessId).order('created_at', { ascending: false }).range(from, to), 'faq:list'
  ) as Row[];
  const { items, meta } = paginate(rows, page, limit);
  return ok(c, items.map(out), meta);
});

faqRoutes.post('/faqs', async (c) => {
  const body = await parseBody(c, faqBase);
  const row = unwrap(await db(c).from('faqs').insert({ ...body, business_id: c.var.businessId }).select('*').single(), 'faq:insert') as Row;
  return ok(c, out(row), undefined, 201);
});

faqRoutes.patch('/faqs/:id', async (c) => {
  const id = idParam(c, 'id', 'Question');
  const body = await parseBody(c, updateSchema);
  await getOwned(c, 'faqs', id, 'Question introuvable.');
  const row = unwrap(await db(c).from('faqs').update(body).eq('id', id).eq('business_id', c.var.businessId).select('*').single(), 'faq:update') as Row;
  return ok(c, out(row));
});

faqRoutes.delete('/faqs/:id', async (c) => {
  const id = idParam(c, 'id', 'Question');
  await getOwned(c, 'faqs', id, 'Question introuvable.');
  unwrap(await db(c).from('faqs').delete().eq('id', id).eq('business_id', c.var.businessId), 'faq:delete');
  return ok(c, { id });
});

// ---------- Suggestions : questions sur lesquelles le bot a hésité (ai_logs.hesitated) ----------
const normalize = (q: string) => q.toLowerCase().replace(/\s+/g, ' ').replace(/[?!.¿¡]+$/g, '').trim();

async function hesitationGroups(c: Parameters<typeof db>[0]) {
  const logs = unwrap(
    await db(c).from('ai_logs').select('id, question, created_at').eq('business_id', c.var.businessId).eq('hesitated', true).is('dismissed_at', null)
      .not('question', 'is', null).order('created_at', { ascending: false }).limit(300), 'faq:suggestions'
  ) as Row[];
  const existing = unwrap(await db(c).from('faqs').select('question').eq('business_id', c.var.businessId), 'faq:existing') as Row[];
  const known = new Set(existing.map((f) => normalize(String(f.question))));
  const groups = new Map<string, { question: string; count: number; last_at: string; ids: string[] }>();
  for (const l of logs) {
    const text = String(l.question ?? '').trim();
    const key = normalize(text);
    if (key.length < 3 || known.has(key)) continue;
    const g = groups.get(key);
    if (g) { g.count += 1; g.ids.push(l.id); }
    else groups.set(key, { question: text.slice(0, 300), count: 1, last_at: l.created_at, ids: [l.id] });
  }
  return groups;
}

faqRoutes.get('/faq-suggestions', async (c) => {
  const groups = await hesitationGroups(c);
  const list = [...groups.values()].sort((a, b) => b.count - a.count || (a.last_at < b.last_at ? 1 : -1)).slice(0, 10)
    .map(({ question, count, last_at }) => ({ question, count, last_at }));
  return ok(c, list);
});

/** « Ignorer » une suggestion (ou l'avoir transformée en vraie question) : elle ne reviendra plus. */
faqRoutes.post('/faq-suggestions/dismiss', async (c) => {
  const { question } = await parseBody(c, z.object({ question: z.string().trim().min(1).max(300) }).strict());
  const group = (await hesitationGroups(c)).get(normalize(question));
  if (group) {
    unwrap(await db(c).from('ai_logs').update({ dismissed_at: new Date().toISOString() }).eq('business_id', c.var.businessId).in('id', group.ids), 'faq:dismiss');
  }
  return ok(c, { dismissed: group?.count ?? 0 });
});
