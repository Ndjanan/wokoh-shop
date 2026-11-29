/**
 * Test d'isolation multi-commerçants + intégrité de la base (IA-1).
 *
 * Exige un Postgres avec pgvector. Désactivé (skip) si TEST_DATABASE_URL est absente.
 *
 *   # Postgres nu (Docker) — le test crée une base jetable et applique stub + migrations + seed :
 *   docker run -d --name template-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 pgvector/pgvector:pg16
 *   TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
 *     npx vitest run --config tests/db/vitest.config.ts
 *
 *   # Supabase local (`supabase start` + `supabase db reset` déjà faits) :
 *   TEST_DB_PREAPPLIED=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
 *     npx vitest run --config tests/db/vitest.config.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const URL_ = process.env.TEST_DATABASE_URL;
const PREAPPLIED = process.env.TEST_DB_PREAPPLIED === '1';
const ROOT = join(import.meta.dirname, '..', '..');

const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const USER_A = '00000000-0000-4000-8000-0000000000a2';
const USER_B = '00000000-0000-4000-8000-0000000000a3';
const M_A = 'a0000000-0000-4000-8000-000000000001';
const M_B = 'a0000000-0000-4000-8000-000000000002';
const BOT_A = 'b0000000-0000-4000-8000-000000000001';
const ITEM_A = 'c1000000-0000-4000-8000-000000000001';
const ITEM_B = 'c2000000-0000-4000-8000-000000000001';
const CONTACT_A = 'e1000000-0000-4000-8000-000000000001';
const CONV_A = 'f1000000-0000-4000-8000-000000000001';

type Role = 'authenticated' | 'anon' | 'service_role';
interface Res { rows: any[]; rowCount: number; error: (Error & { code?: string }) | null }

let db: pg.Client;
let dbName = '';
let adminClient: pg.Client | undefined;

/** Exécute `sql` sous un rôle Postgres + claims JWT, dans une transaction toujours annulée. */
async function as(user: string | null, role: Role, sql: string, params: unknown[] = []): Promise<Res> {
  await db.query('begin');
  try {
    await db.query(`set local role ${role}`);
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(user ? { sub: user, role } : { role })]);
    const r = await db.query(sql, params);
    return { rows: r.rows, rowCount: r.rowCount ?? 0, error: null };
  } catch (e) {
    return { rows: [], rowCount: 0, error: e as Res['error'] };
  } finally {
    await db.query('rollback');
  }
}
/** Exécute en superutilisateur (préparation / vérification), transaction annulée si `rollback`. */
async function su(sql: string, params: unknown[] = []) {
  return (await db.query(sql, params)).rows;
}
const vec = (seed: number) => `[${Array.from({ length: 1024 }, (_, i) => Math.sin(seed * (i + 1))).join(',')}]`;

const TENANT_TABLES = [
  'bots', 'whatsapp_accounts', 'catalog_items', 'catalog_item_images', 'catalog_embeddings', 'services',
  'opening_hours', 'faqs', 'contacts', 'conversations', 'messages', 'orders', 'order_items', 'appointments',
  'ai_logs'
];

describe.skipIf(!URL_)('Base de données : migrations, RLS, isolation', () => {
  beforeAll(async () => {
    if (PREAPPLIED) {
      db = new pg.Client({ connectionString: URL_ });
      await db.connect();
      return;
    }
    adminClient = new pg.Client({ connectionString: URL_ });
    await adminClient.connect();
    dbName = `tpl_test_${process.pid}_${Date.now()}`;
    await adminClient.query(`create database ${dbName}`);
    const u = new URL(URL_!);
    u.pathname = `/${dbName}`;
    db = new pg.Client({ connectionString: u.toString() });
    await db.connect();
    await db.query(readFileSync(join(ROOT, 'tests/db/supabase_stub.sql'), 'utf8'));
    const files = readdirSync(join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) await db.query(readFileSync(join(ROOT, 'supabase/migrations', f), 'utf8'));
    await db.query(readFileSync(join(ROOT, 'supabase/seed.sql'), 'utf8'));
  }, 60_000);

  afterAll(async () => {
    await db?.end().catch(() => {});
    if (adminClient && dbName) {
      await adminClient.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
    }
    await adminClient?.end().catch(() => {});
  });

  // ------------------------------------------------------------------ structure
  describe('structure', () => {
    it('contient les 21 tables de la section 11 + profiles, webhook_events, audit_logs, app_settings', async () => {
      const names = (await su(`select tablename from pg_tables where schemaname='public'`)).map((r) => r.tablename);
      for (const t of [
        'businesses', 'bots', 'whatsapp_accounts', 'catalog_items', 'catalog_item_images', 'catalog_embeddings',
        'faqs', 'contacts', 'conversations', 'messages', 'orders', 'order_items', 'appointments', 'services',
        'opening_hours', 'ai_logs',
        'profiles', 'webhook_events', 'audit_logs', 'app_settings'
      ]) expect(names, t).toContain(t);
    });

    it('RLS activée sur TOUTES les tables du schéma public (y compris celles des autres IA)', async () => {
      const rows = await su(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
                             where n.nspname='public' and c.relkind='r' and not c.relrowsecurity`);
      expect(rows.map((r) => r.relname)).toEqual([]);
    });

    it('le rôle anon n\'a AUCUN droit sur les tables publiques', async () => {
      const rows = await su(`select table_name, privilege_type from information_schema.role_table_grants
                             where table_schema='public' and grantee='anon'`);
      expect(rows).toEqual([]);
    });

    it('les statuts de commande sont exactement ceux du contrat', async () => {
      const ok = ['awaiting_payment', 'paid', 'preparing', 'delivered', 'cancelled'];
      for (const s of ok) {
        const r = await su(`select count(*)::int c from pg_constraint where conrelid='public.orders'::regclass and pg_get_constraintdef(oid) like $1`, [`%'${s}'%`]);
        expect(r[0].c, s).toBe(1);
      }
      const bad = await as(null, 'service_role', `update orders set status='shipped' where id is not null`);
      expect(bad.error?.code).toBe('23514');
    });

    it('aucune table de plateforme SaaS (abonnements, paiements, parrainage, usage) dans le modèle', async () => {
      const names = (await su(`select tablename from pg_tables where schemaname='public'`)).map((r) => r.tablename);
      for (const t of ['subscriptions', 'payments', 'partners', 'referrals', 'usage_counters', 'usage_alerts', 'monthly_cost_snapshots']) expect(names, t).not.toContain(t);
      const col = await su(`select 1 from information_schema.columns where table_name='businesses' and column_name='referred_by_partner_id'`);
      expect(col).toHaveLength(0);
    });

    it('updated_at est mis à jour automatiquement', async () => {
      await db.query('begin');
      const before = (await db.query(`select updated_at from businesses where id=$1`, [M_A])).rows[0].updated_at;
      await db.query(`select pg_sleep(0.01)`);
      await db.query(`update businesses set city='Douala' where id=$1`, [M_A]);
      const after = (await db.query(`select updated_at from businesses where id=$1`, [M_A])).rows[0].updated_at;
      await db.query('rollback');
      expect(after.getTime()).toBeGreaterThan(before.getTime());
    });

    it('le seed contient 1 admin et 2 commerçants', async () => {
      expect((await su(`select count(*)::int c from profiles where role='admin'`))[0].c).toBe(1);
      expect((await su(`select count(*)::int c from businesses`))[0].c).toBe(2);
    });
  });

  // ------------------------------------------------------------------ isolation lecture
  describe('isolation en lecture', () => {
    it('chaque commerçant ne voit que son propre commerce', async () => {
      const a = await as(USER_A, 'authenticated', `select id from businesses`);
      expect(a.rows.map((r) => r.id)).toEqual([M_A]);
      const b = await as(USER_B, 'authenticated', `select id from businesses`);
      expect(b.rows.map((r) => r.id)).toEqual([M_B]);
    });

    it.each(TENANT_TABLES)('table %s : A ne voit aucune ligne de B (et inversement)', async (t) => {
      const total = (id: string) => su(`select count(*)::int c from ${t} where business_id=$1`, [id]).then((r) => r[0].c as number);
      for (const [user, mine, other] of [[USER_A, M_A, M_B], [USER_B, M_B, M_A]] as const) {
        const seen = await as(user, 'authenticated', `select business_id from ${t}`);
        expect(seen.error).toBeNull();
        expect(seen.rows.filter((r) => r.business_id === other), `${t}: fuite`).toHaveLength(0);
        expect(seen.rows.length, `${t}: lignes visibles`).toBe(await total(mine));
      }
    });

    it('A ne peut pas lire une ligne de B même en connaissant son id', async () => {
      const r = await as(USER_A, 'authenticated', `select * from catalog_items where id=$1`, [ITEM_B]);
      expect(r.rows).toHaveLength(0);
      const m = await as(USER_A, 'authenticated', `select * from businesses where id=$1`, [M_B]);
      expect(m.rows).toHaveLength(0);
    });

    it('un utilisateur sans commerce ne voit rien', async () => {
      await su(`insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000ff','x@x.test') on conflict do nothing`);
      const r = await as('00000000-0000-4000-8000-0000000000ff', 'authenticated', `select count(*)::int c from catalog_items`);
      expect(r.rows[0].c).toBe(0);
      await su(`delete from auth.users where id='00000000-0000-4000-8000-0000000000ff'`);
    });

    it('anon est refusé', async () => {
      const r = await as(null, 'anon', `select * from businesses`);
      expect(r.error?.code).toBe('42501');
    });

    it('un commerçant supprimé (soft delete) perd l\'accès à ses données', async () => {
      await db.query('begin');
      await db.query(`update businesses set deleted_at=now() where id=$1`, [M_A]);
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USER_A })]);
      const r = await db.query(`select count(*)::int c from catalog_items`);
      await db.query('rollback');
      expect(r.rows[0].c).toBe(0);
    });
  });

  // ------------------------------------------------------------------ isolation écriture
  describe('isolation en écriture', () => {
    it('A ne peut pas créer un article au nom de B', async () => {
      const r = await as(USER_A, 'authenticated', `insert into catalog_items (business_id, kind, name, price_xaf) values ($1,'product','Pirate',1)`, [M_B]);
      expect(r.error?.code).toBe('42501');
    });
    it('A ne peut pas modifier ni supprimer les articles de B (0 ligne touchée)', async () => {
      const u = await as(USER_A, 'authenticated', `update catalog_items set name='Piraté' where id=$1`, [ITEM_B]);
      expect(u.error).toBeNull();
      expect(u.rowCount).toBe(0);
      const d = await as(USER_A, 'authenticated', `delete from catalog_items where id=$1`, [ITEM_B]);
      expect(d.rowCount).toBe(0);
      expect((await su(`select name from catalog_items where id=$1`, [ITEM_B]))[0].name).toBe('Tresses africaines');
    });
    it('A ne peut pas « déménager » une de ses lignes chez B', async () => {
      const r = await as(USER_A, 'authenticated', `update catalog_items set business_id=$1 where id=$2`, [M_B, ITEM_A]);
      expect(r.error?.code).toBe('42501');
    });
    it('A peut gérer son propre catalogue', async () => {
      const r = await as(USER_A, 'authenticated', `insert into catalog_items (business_id, kind, name, price_xaf) values ($1,'product','Pagne',5000) returning id`, [M_A]);
      expect(r.error).toBeNull();
      expect(r.rows).toHaveLength(1);
    });
    it('A ne peut pas rattacher une image de son compte à un article de B (trigger)', async () => {
      const r = await as(USER_A, 'authenticated', `insert into catalog_item_images (business_id, item_id, storage_path) values ($1,$2,'x')`, [M_A, ITEM_B]);
      expect(r.error).not.toBeNull();
    });
    it.each(['orders', 'messages', 'contacts', 'conversations', 'ai_logs', 'whatsapp_accounts', 'webhook_events', 'audit_logs'])(
      'le client ne peut rien écrire dans %s (serveur uniquement)', async (t) => {
        const r = await as(USER_A, 'authenticated', `delete from ${t}`);
        expect(r.error?.code).toBe('42501');
      });
    it('le client ne peut pas lire webhook_events ni audit_logs', async () => {
      expect((await as(USER_A, 'authenticated', `select 1 from webhook_events`)).error?.code).toBe('42501');
      expect((await as(ADMIN, 'authenticated', `select 1 from audit_logs`)).error?.code).toBe('42501');
    });
    it('A ne peut pas changer son owner_user_id ni le compteur de commandes', async () => {
      for (const col of ['owner_user_id', 'next_order_number', 'deleted_at']) {
        const r = await as(USER_A, 'authenticated', `update businesses set ${col}=${col} where id=$1`, [M_A]);
        expect(r.error?.code, col).toBe('42501');
      }
    });
    it('A peut modifier les champs de son commerce mais pas ceux de B', async () => {
      expect((await as(USER_A, 'authenticated', `update businesses set tone='formel' where id=$1`, [M_A])).rowCount).toBe(1);
      expect((await as(USER_A, 'authenticated', `update businesses set tone='formel' where id=$1`, [M_B])).rowCount).toBe(0);
    });
    it('un utilisateur ne peut pas se promouvoir admin', async () => {
      const r = await as(USER_A, 'authenticated', `update profiles set role='admin' where id=$1`, [USER_A]);
      expect(r.error?.code).toBe('42501');
      expect((await su(`select role from profiles where id=$1`, [USER_A]))[0].role).toBe('member');
    });
    it('un nouvel utilisateur reçoit toujours le rôle business, même si les métadonnées disent admin', async () => {
      await db.query('begin');
      await db.query(`insert into auth.users (id,email,raw_user_meta_data) values ('00000000-0000-4000-8000-0000000000fe','n@n.test','{"role":"admin"}')`);
      const r = await db.query(`select role from profiles where id='00000000-0000-4000-8000-0000000000fe'`);
      await db.query('rollback');
      expect(r.rows[0].role).toBe('member');
    });
  });

  // ------------------------------------------------------------------ admin
  describe('admin', () => {
    it('lit tous les commerçants, un commerçant non', async () => {
      expect((await as(ADMIN, 'authenticated', `select id from businesses`)).rows).toHaveLength(2);
      expect((await as(USER_A, 'authenticated', `select id from businesses`)).rows).toHaveLength(1);
    });
    it('lit les réglages ; un commerçant ne les voit pas', async () => {
      expect((await as(ADMIN, 'authenticated', `select key from app_settings`)).rows.length).toBeGreaterThanOrEqual(1);
      expect((await as(USER_A, 'authenticated', `select key from app_settings`)).rows).toHaveLength(0);
    });
    it('is_admin() reflète profiles.role', async () => {
      expect((await as(ADMIN, 'authenticated', `select is_admin() a`)).rows[0].a).toBe(true);
      expect((await as(USER_A, 'authenticated', `select is_admin() a`)).rows[0].a).toBe(false);
    });
    it('n\'a aucun droit d\'écriture direct', async () => {
      const r = await as(ADMIN, 'authenticated', `insert into catalog_items (business_id, kind, name, price_xaf) values ($1,'product','x',1)`, [M_A]);
      expect(r.error?.code).toBe('42501');
    });
  });

  // ------------------------------------------------------------------ recherche vectorielle
  describe('match_catalog', () => {
    async function seedEmbeddings() {
      await su(`insert into catalog_embeddings (item_id, source, content, embedding) values ($1,'text','robe',$3::extensions.vector), ($2,'text','tresses',$4::extensions.vector)`,
        [ITEM_A, ITEM_B, vec(1), vec(2)]);
    }
    it('renvoie les articles du commerçant demandé, triés par score', async () => {
      await db.query('begin');
      await seedEmbeddings();
      await db.query(`set local role service_role`);
      const r = await db.query(`select * from match_catalog($1::extensions.vector, $2, 5)`, [vec(1), M_A]);
      await db.query('rollback');
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].item_id).toBe(ITEM_A);
      expect(r.rows[0].score).toBeGreaterThan(0.999);
    });
    it('A n\'obtient rien en passant l\'identifiant de B (RLS + filtre)', async () => {
      await db.query('begin');
      await seedEmbeddings();
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USER_A })]);
      const r = await db.query(`select * from match_catalog($1::extensions.vector, $2, 5)`, [vec(2), M_B]);
      await db.query('rollback');
      expect(r.rows).toHaveLength(0);
    });
    it('exclut les articles supprimés', async () => {
      await db.query('begin');
      await seedEmbeddings();
      await db.query(`update catalog_items set deleted_at=now() where id=$1`, [ITEM_A]);
      await db.query(`set local role service_role`);
      const r = await db.query(`select * from match_catalog($1::extensions.vector, $2, 5)`, [vec(1), M_A]);
      await db.query('rollback');
      expect(r.rows).toHaveLength(0);
    });
    it('un index HNSW cosinus existe sur catalog_embeddings.embedding', async () => {
      const r = await su(`select indexdef from pg_indexes where tablename='catalog_embeddings' and indexdef ilike '%hnsw%'`);
      expect(r).toHaveLength(1);
      expect(r[0].indexdef).toMatch(/vector_cosine_ops/);
    });
  });

  // ------------------------------------------------------------------ Storage
  describe('Storage (préfixe business_id)', () => {
    const insertObj = (bucket: string, name: string, user = USER_A) =>
      as(user, 'authenticated', `insert into storage.objects (bucket_id, name) values ($1,$2)`, [bucket, name]);

    it('les 3 buckets sont privés', async () => {
      const r = await su(`select id, public from storage.buckets where id in ('catalog-images','catalog-images-enhanced','incoming-media')`);
      expect(r).toHaveLength(3);
      expect(r.every((b) => b.public === false)).toBe(true);
    });
    it('A peut écrire dans son préfixe, pas dans celui de B', async () => {
      expect((await insertObj('catalog-images', `${M_A}/robe.jpg`)).error).toBeNull();
      expect((await insertObj('catalog-images', `${M_B}/robe.jpg`)).error?.code).toBe('42501');
      expect((await insertObj('catalog-images', `robe.jpg`)).error?.code).toBe('42501');
    });
    it('A ne lit pas les fichiers de B', async () => {
      await db.query('begin');
      await db.query(`insert into storage.objects (bucket_id, name) values ('catalog-images', $1), ('catalog-images', $2)`, [`${M_A}/a.jpg`, `${M_B}/b.jpg`]);
      await db.query(`set local role authenticated`);
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: USER_A })]);
      const r = await db.query(`select name from storage.objects`);
      await db.query('rollback');
      expect(r.rows.map((x) => x.name)).toEqual([`${M_A}/a.jpg`]);
    });
    it('les buckets écrits par le serveur sont en lecture seule pour le commerçant', async () => {
      expect((await insertObj('incoming-media', `${M_A}/v.ogg`)).error?.code).toBe('42501');
      expect((await insertObj('catalog-images-enhanced', `${M_A}/e.jpg`)).error?.code).toBe('42501');
    });
  });

  // ------------------------------------------------------------------ intégrité
  describe('intégrité des données', () => {
    it('business_id est rempli automatiquement depuis le parent (message sans business_id)', async () => {
      await db.query('begin');
      const r = await db.query(
        `insert into messages (conversation_id, direction, sender, body) values ($1,'inbound','customer','Salut') returning business_id`, [CONV_A]);
      await db.query('rollback');
      expect(r.rows[0].business_id).toBe(M_A);
    });
    it('refuse un business_id incohérent avec le parent (référence inter-commerçants)', async () => {
      const r = await as(null, 'service_role', `insert into messages (business_id, conversation_id, direction, sender) values ($1,$2,'inbound','customer')`, [M_B, CONV_A]);
      expect(r.error?.code).toBe('23514');
    });
    it('refuse une commande de B liée à un contact de A', async () => {
      const r = await as(null, 'service_role', `insert into orders (business_id, contact_id) values ($1,$2)`, [M_B, CONTACT_A]);
      expect(r.error?.code).toBe('23514');
    });
    it('numérotation des commandes CMD-xxxx par commerçant, sans doublon', async () => {
      await db.query('begin');
      const a = await db.query(`insert into orders (contact_id) values ($1) returning order_number`, [CONTACT_A]);
      const b = await db.query(`insert into orders (contact_id) values ($1) returning order_number`, [CONTACT_A]);
      await db.query('rollback');
      expect([a.rows[0].order_number, b.rows[0].order_number]).toEqual(['CMD-0002', 'CMD-0003']);
    });
    it('une seule conversation vivante par (bot, contact)', async () => {
      const r = await as(null, 'service_role', `insert into conversations (bot_id, contact_id) values ($1,$2)`, [BOT_A, CONTACT_A]);
      expect(r.error?.code).toBe('23505');
    });
    it('webhook_events est idempotent (event_id unique)', async () => {
      await db.query('begin');
      await db.query(`insert into webhook_events (provider, event_id) values ('zernio','evt-1')`);
      let dup: any = null;
      try { await db.query(`insert into webhook_events (provider, event_id) values ('zernio','evt-1')`); } catch (e) { dup = e; }
      await db.query('rollback');
      expect(dup?.code).toBe('23505');
    });
    it('whatsapp_id doit être au format E.164', async () => {
      const r = await as(null, 'service_role', `insert into contacts (business_id, whatsapp_id) values ($1,'670000011')`, [M_A]);
      expect(r.error?.code).toBe('23514');
    });
    it('un horaire d\'ouverture doit avoir ouverture < fermeture', async () => {
      const r = await as(null, 'service_role', `insert into opening_hours (business_id, weekday, opens_at, closes_at) values ($1,1,'18:00','08:00')`, [M_A]);
      expect(r.error?.code).toBe('23514');
    });
    it('toute NOUVELLE table du schéma public est inaccessible aux clients tant qu\'aucun GRANT n\'est posé', async () => {
      await db.query('begin');
      await db.query(`create table public.zz_future (id int)`);
      await db.query(`set local role authenticated`);
      let err: any = null;
      try { await db.query(`select * from public.zz_future`); } catch (e) { err = e; }
      await db.query('rollback');
      expect(err?.code).toBe('42501');
    });
  });

  // ------------------------------------------------------------------ vie privée
  describe('vie privée : anonymize_contact', () => {
    it('efface les données personnelles et conserve les montants', async () => {
      await db.query('begin');
      await db.query(`update messages set media_path=$1 where provider_message_id='demo-akwa-msg-1'`, [`${M_A}/voice1.ogg`]);
      await db.query(`insert into ai_logs (business_id, conversation_id, question) values ($1,$2,'Combien coûte la robe ?')`, [M_A, CONV_A]);
      await db.query(`set local role service_role`);
      const res = (await db.query(`select anonymize_contact($1,$2) r`, [M_A, CONTACT_A])).rows[0].r;
      await db.query(`reset role`);

      const contact = (await db.query(`select * from contacts where id=$1`, [CONTACT_A])).rows[0];
      const msgs = (await db.query(`select body, transcription, media_path from messages where conversation_id=$1`, [CONV_A])).rows;
      const order = (await db.query(`select customer_name, customer_phone, delivery_address, total_xaf from orders where contact_id=$1`, [CONTACT_A])).rows[0];
      const logs = (await db.query(`select question from ai_logs where conversation_id=$1`, [CONV_A])).rows;
      const audit = (await db.query(`select action from audit_logs where entity_id=$1`, [CONTACT_A])).rows;
      await db.query('rollback');

      expect(contact.whatsapp_id).toBe(`anonymized:${CONTACT_A}`);
      expect(contact.display_name).toBeNull();
      expect(contact.anonymized_at).not.toBeNull();
      expect(msgs.every((m) => m.body === null && m.media_path === null && m.transcription === null)).toBe(true);
      expect(order.customer_name).toBeNull();
      expect(order.customer_phone).toBeNull();
      expect(order.delivery_address).toBeNull();
      expect(order.total_xaf).toBe(19500);
      expect(logs.every((l) => l.question === null)).toBe(true);
      expect(audit.map((a) => a.action)).toContain('contact.anonymized');
      expect(res.media_paths).toEqual([`${M_A}/voice1.ogg`]);
      expect(res.messages_scrubbed).toBe(2);
    });
    it('refuse un contact d\'un autre commerçant ou déjà anonymisé', async () => {
      const other = await as(null, 'service_role', `select anonymize_contact($1,$2)`, [M_B, CONTACT_A]);
      expect(other.error?.code).toBe('P0002');
      await db.query('begin');
      await db.query(`set local role service_role`);
      await db.query(`select anonymize_contact($1,$2)`, [M_A, CONTACT_A]);
      let again: any = null;
      try { await db.query(`select anonymize_contact($1,$2)`, [M_A, CONTACT_A]); } catch (e) { again = e; }
      await db.query('rollback');
      expect(again?.code).toBe('P0002');
    });
    it('n\'est pas appelable par un client (même propriétaire du commerce)', async () => {
      const r = await as(USER_A, 'authenticated', `select anonymize_contact($1,$2)`, [M_A, CONTACT_A]);
      expect(r.error?.code).toBe('42501');
    });
    it('un contact anonymisé qui réécrit crée un nouveau contact (le numéro est libéré)', async () => {
      await db.query('begin');
      await db.query(`set local role service_role`);
      await db.query(`select anonymize_contact($1,$2)`, [M_A, CONTACT_A]);
      const r = await db.query(`insert into contacts (business_id, whatsapp_id) values ($1,'+237670000011') returning id`, [M_A]);
      await db.query('rollback');
      expect(r.rows).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ fonctions serveur
  describe('fonctions réservées au serveur', () => {
    it('bootstrap_business (inscription libre) n\'existe plus : un client est créé par provision_business', async () => {
      const r = await su(`select 1 from pg_proc where proname='bootstrap_business'`);
      expect(r).toHaveLength(0);
    });
    it('purge_technical_logs supprime les anciennes données techniques', async () => {
      await db.query('begin');
      await db.query(`insert into webhook_events (provider,event_id,processed_at,created_at) values ('zernio','old-1',now(),now()-interval '40 days'), ('zernio','new-1',now(),now())`);
      await db.query(`set local role service_role`);
      const r = (await db.query(`select purge_technical_logs() r`)).rows[0].r;
      await db.query(`reset role`);
      const left = (await db.query(`select event_id from webhook_events`)).rows.map((x) => x.event_id);
      await db.query('rollback');
      expect(r.webhook_events).toBe(1);
      expect(left).toEqual(['new-1']);
      expect((await as(USER_A, 'authenticated', `select purge_technical_logs()`)).error?.code).toBe('42501');
    });
  });
});
