/**
 * Tests d'isolation ENTRE ENTREPRISES (addendum « architecture multi-entreprises »), sur un vrai PostgreSQL.
 * Même mode d'emploi que isolation.test.ts (TEST_DATABASE_URL, pgvector requis). Une base jetable est créée.
 *
 * Les 10 tests obligatoires de l'addendum sont dans « les 10 tests obligatoires » ; le reste détaille rôles,
 * clés étrangères composites, webhooks et fonctions d'administration.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const URL_ = process.env.TEST_DATABASE_URL;
const ROOT = join(import.meta.dirname, '..', '..');

const USER_A = '00000000-0000-4000-8000-0000000000a2'; // owner de A (seed)
const USER_B = '00000000-0000-4000-8000-0000000000a3'; // owner de B (seed)
const U_ADMIN = '00000000-0000-4000-8000-0000000000c1'; // admin de A
const U_MANAGER = '00000000-0000-4000-8000-0000000000c2'; // manager de A
const U_SUPPORT = '00000000-0000-4000-8000-0000000000c3'; // support de A
const U_NONE = '00000000-0000-4000-8000-0000000000c4'; // aucun rôle
const M_A = 'a0000000-0000-4000-8000-000000000001';
const M_B = 'a0000000-0000-4000-8000-000000000002';
const ITEM_A = 'c1000000-0000-4000-8000-000000000001';
const ITEM_B = 'c2000000-0000-4000-8000-000000000001';

type Role = 'authenticated' | 'anon' | 'service_role';
interface Res { rows: any[]; rowCount: number; error: (Error & { code?: string }) | null }

let db: pg.Client;
let dbName = '';
let adminClient: pg.Client | undefined;
const ids: Record<string, string> = {};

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
const su = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
/** Exécute en superutilisateur et renvoie l'erreur éventuelle (transaction annulée). */
async function suTry(sql: string, params: unknown[] = []): Promise<(Error & { code?: string }) | null> {
  await db.query('begin');
  try { await db.query(sql, params); return null; } catch (e) { return e as Error & { code?: string }; } finally { await db.query('rollback'); }
}

describe.skipIf(!URL_)('Isolation entre entreprises (addendum) — PostgreSQL réel', () => {
  beforeAll(async () => {
    adminClient = new pg.Client({ connectionString: URL_ });
    await adminClient.connect();
    dbName = `tpl_iso_${process.pid}_${Date.now()}`;
    await adminClient.query(`create database ${dbName}`);
    const u = new URL(URL_!); u.pathname = `/${dbName}`;
    db = new pg.Client({ connectionString: u.toString() });
    await db.connect();
    await db.query(readFileSync(join(ROOT, 'tests/db/supabase_stub.sql'), 'utf8'));
    for (const f of readdirSync(join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort())
      await db.query(readFileSync(join(ROOT, 'supabase/migrations', f), 'utf8'));
    await db.query(readFileSync(join(ROOT, 'supabase/seed.sql'), 'utf8'));

    // rôles supplémentaires dans l'entreprise A + un utilisateur sans rôle
    for (const [id, mail] of [[U_ADMIN, 'adm'], [U_MANAGER, 'man'], [U_SUPPORT, 'sup'], [U_NONE, 'none']])
      await db.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [id, `${mail}@iso.test`]);
    for (const [id, role] of [[U_ADMIN, 'admin'], [U_MANAGER, 'manager'], [U_SUPPORT, 'support']])
      await db.query(`insert into public.business_users (business_id, user_id, role) values ($1,$2,$3)`, [M_A, id, role]);

    // données de conversation pour A et B
    for (const [tag, biz] of [['a', M_A], ['b', M_B]] as const) {
      const bot = (await su(`select id from bots where business_id=$1 limit 1`, [biz]))[0].id;
      const wa = tag === 'a' ? '+237670000111' : '+237670000222';
      const c = (await su(`insert into contacts (business_id, whatsapp_id) values ($1, $2) returning id`, [biz, wa]))[0].id;
      const conv = (await su(`insert into conversations (business_id, bot_id, contact_id) values ($1,$2,$3) returning id`, [biz, bot, c]))[0].id;
      ids[`bot_${tag}`] = bot; ids[`contact_${tag}`] = c; ids[`conv_${tag}`] = conv;
    }
  }, 120_000);

  afterAll(async () => {
    await db?.end().catch(() => {});
    if (adminClient && dbName) await adminClient.query(`drop database if exists ${dbName} with (force)`).catch(() => {});
    await adminClient?.end().catch(() => {});
  });

  // ============================================================ les 10 tests obligatoires
  describe('les 10 tests obligatoires', () => {
    it('1. A ne peut pas LIRE les produits de B (table et vue publique)', async () => {
      for (const rel of ['catalog_items', 'products']) {
        const r = await as(USER_A, 'authenticated', `select id from ${rel} where id=$1`, [ITEM_B]);
        expect(r.error, rel).toBeNull();
        expect(r.rows, rel).toHaveLength(0);
      }
      const mine = await as(USER_A, 'authenticated', `select id from products where id=$1`, [ITEM_A]);
      expect(mine.rows).toHaveLength(1);
    });

    it('2. A ne peut pas MODIFIER les données de B', async () => {
      const u = await as(USER_A, 'authenticated', `update catalog_items set name='Piraté' where id=$1`, [ITEM_B]);
      expect(u.rowCount).toBe(0);
      const s = await as(USER_A, 'authenticated', `update businesses set business_name='Piraté' where id=$1`, [M_B]);
      expect(s.rowCount).toBe(0);
      expect((await su(`select name from catalog_items where id=$1`, [ITEM_B]))[0].name).not.toBe('Piraté');
    });

    it('3. A ne peut pas SUPPRIMER les données de B', async () => {
      for (const [t, id] of [['catalog_items', ITEM_B], ['conversations', ids.conv_b], ['contacts', ids.contact_b]] as const) {
        const d = await as(USER_A, 'authenticated', `delete from ${t} where id=$1`, [id]);
        expect(d.rowCount, t).toBe(0);
        expect((await su(`select count(*)::int c from ${t} where id=$1`, [id]))[0].c, t).toBe(1);
      }
    });

    it('4. A ne peut pas INSÉRER avec le business_id de B (champ falsifié)', async () => {
      const r = await as(USER_A, 'authenticated', `insert into catalog_items (business_id, kind, name, price_xaf) values ($1,'product','Pirate',1)`, [M_B]);
      expect(r.error?.code).toBe('42501');
      const faq = await as(USER_A, 'authenticated', `insert into faqs (business_id, question, answer) values ($1,'q?','r')`, [M_B]);
      expect(faq.error?.code).toBe('42501');
    });

    it('5. A ne peut pas RATTACHER une de ses lignes à B (UPDATE du business_id)', async () => {
      const r = await as(USER_A, 'authenticated', `update catalog_items set business_id=$1 where id=$2`, [M_B, ITEM_A]);
      expect(r.error?.code ?? 'rls').toMatch(/42501|rls|23503|P0001/);
      expect((await su(`select business_id from catalog_items where id=$1`, [ITEM_A]))[0].business_id).toBe(M_A);
    });

    it('6. clé étrangère composite : un message de B ne peut pas pointer vers une conversation de A', async () => {
      const e = await suTry(`insert into messages (business_id, conversation_id, direction, sender, body) values ($1,$2,'inbound','customer','x')`, [M_B, ids.conv_a]);
      expect(e?.code).toMatch(/^(23503|23514)$/); // FK composite ou trigger enforce_business_id
      const ok = await suTry(`insert into messages (business_id, conversation_id, direction, sender, body) values ($1,$2,'inbound','customer','x')`, [M_A, ids.conv_a]);
      expect(ok).toBeNull();
    });

    it('7. clé étrangère composite : une conversation de B ne peut pas utiliser un contact ou un bot de A', async () => {
      const bad1 = await suTry(`insert into conversations (business_id, bot_id, contact_id) values ($1,$2,$3)`, [M_B, ids.bot_b, ids.contact_a]);
      expect(bad1?.code).toMatch(/^(23503|23514)$/); // FK composite ou trigger enforce_business_id
      const bad2 = await suTry(`insert into conversations (business_id, bot_id, contact_id) values ($1,$2,$3)`, [M_B, ids.bot_a, ids.contact_b]);
      expect(bad2?.code).toMatch(/^(23503|23514)$/); // FK composite ou trigger enforce_business_id
    });

    it('8. un webhook (compte Zernio) est rattaché à UNE seule entreprise, jamais à deux', async () => {
      await su(`update whatsapp_accounts set zernio_account_id='acc_A' where business_id=$1`, [M_A]);
      const other = (await su(`select id from whatsapp_accounts where business_id=$1 limit 1`, [M_B]));
      if (other.length === 0) {
        const e = await suTry(`insert into whatsapp_accounts (bot_id, business_id, zernio_account_id) values ($1,$2,'acc_A')`, [ids.bot_b, M_B]);
        expect(e?.code).toBe('23505');
      } else {
        const e = await suTry(`update whatsapp_accounts set zernio_account_id='acc_A' where business_id=$1`, [M_B]);
        expect(e?.code).toBe('23505');
      }
      const mapped = await su(`select business_id from whatsapp_accounts where zernio_account_id='acc_A'`);
      expect(mapped.map((r) => r.business_id)).toEqual([M_A]);
    });

    it('9. un utilisateur SANS rôle ne voit rien (ni via les vues), et anon est refusé', async () => {
      for (const t of ['businesses', 'catalog_items', 'products', 'conversations', 'conversation_messages', 'bot_settings', 'faqs', 'business_users']) {
        const r = await as(U_NONE, 'authenticated', `select count(*)::int c from ${t}`);
        expect(r.error, t).toBeNull();
        expect(r.rows[0].c, t).toBe(0);
        const a = await as(null, 'anon', `select 1 from ${t} limit 1`);
        expect(a.error?.code, `anon ${t}`).toBe('42501');
      }
    });

    it('10. les fonctions d\'administration (provision_business, purge) sont interdites aux utilisateurs', async () => {
      const p = await as(USER_A, 'authenticated', `select public.provision_business('pirate','Pirate','p@x.test')`);
      expect(p.error?.code).toBe('42501');
      const g = await as(USER_A, 'authenticated', `select public.purge_expired_business_data()`);
      expect(g.error?.code).toBe('42501');
      const s = await as(null, 'service_role', `select public.provision_business('nouveau-client','Nouveau Client','owner@client.test') as id`);
      expect(s.error).toBeNull();
    });
  });

  // ============================================================ rôles dans l'entreprise
  describe('rôles owner / admin / manager / support', () => {
    const insItem = (u: string) => as(u, 'authenticated', `insert into catalog_items (business_id, kind, name, price_xaf) values ($1,'product','Test rôle',1000)`, [M_A]);

    it('support : lit le catalogue et les conversations, n\'écrit pas le catalogue', async () => {
      expect((await as(U_SUPPORT, 'authenticated', `select count(*)::int c from catalog_items`)).rows[0].c).toBeGreaterThan(0);
      expect((await as(U_SUPPORT, 'authenticated', `select count(*)::int c from conversations`)).rows[0].c).toBeGreaterThan(0);
      expect((await insItem(U_SUPPORT)).error?.code).toBe('42501');
    });
    it('manager : écrit le catalogue, ne modifie pas l\'entreprise ni le bot', async () => {
      expect((await insItem(U_MANAGER)).error).toBeNull();
      expect((await as(U_MANAGER, 'authenticated', `update businesses set city='X' where id=$1`, [M_A])).rowCount).toBe(0);
      expect((await as(U_MANAGER, 'authenticated', `update bots set name='X' where business_id=$1`, [M_A])).rowCount).toBe(0);
    });
    it('admin et owner : modifient l\'entreprise', async () => {
      for (const u of [U_ADMIN, USER_A])
        expect((await as(u, 'authenticated', `update businesses set city='Douala' where id=$1`, [M_A])).rowCount, u).toBe(1);
    });
    it('compte WhatsApp : owner/admin seulement', async () => {
      for (const u of [U_SUPPORT, U_MANAGER]) expect((await as(u, 'authenticated', `select count(*)::int c from whatsapp_accounts`)).rows[0].c, u).toBe(0);
      for (const u of [USER_A, U_ADMIN]) expect((await as(u, 'authenticated', `select count(*)::int c from whatsapp_accounts`)).rows[0].c, u).toBeGreaterThan(0);
    });
    it('membres : owner gère tout, admin ne crée pas d\'owner/admin, personne ne s\'ajoute à une autre entreprise', async () => {
      const add = (u: string, biz: string, role: string, target = U_NONE) =>
        as(u, 'authenticated', `insert into business_users (business_id, user_id, role) values ($1,$2,$3)`, [biz, target, role]);
      expect((await add(USER_A, M_A, 'manager')).error).toBeNull();
      expect((await add(U_ADMIN, M_A, 'support')).error).toBeNull();
      expect((await add(U_ADMIN, M_A, 'owner')).error?.code).toBe('42501');
      expect((await add(U_ADMIN, M_A, 'admin')).error?.code).toBe('42501');
      expect((await add(U_MANAGER, M_A, 'support')).error?.code).toBe('42501');
      expect((await add(USER_A, M_B, 'owner', USER_A)).error?.code).toBe('42501');
      expect((await add(USER_A, M_B, 'support', USER_A)).error?.code).toBe('42501');
    });
    it('le dernier owner ne peut pas être supprimé ni rétrogradé', async () => {
      const del = await suTry(`delete from business_users where business_id=$1 and role='owner'`, [M_A]);
      expect(del).not.toBeNull();
      const dem = await suTry(`update business_users set role='support' where business_id=$1 and role='owner'`, [M_A]);
      expect(dem).not.toBeNull();
    });
  });

  // ============================================================ provisionnement
  describe('provisionnement d\'un nouveau client', () => {
    it('provision_business est idempotent, crée bot + réglages, sans propriétaire tant que personne ne se connecte', async () => {
      const a = (await su(`select public.provision_business('client-x','Client X','boss@x.test') as id`))[0].id;
      const b = (await su(`select public.provision_business('client-x','Client X','boss@x.test') as id`))[0].id;
      expect(a).toBe(b);
      expect((await su(`select count(*)::int c from bots where business_id=$1`, [a]))[0].c).toBe(1);
      expect((await su(`select count(*)::int c from business_settings where business_id=$1`, [a]))[0].c).toBe(1);
      expect((await su(`select count(*)::int c from business_users where business_id=$1`, [a]))[0].c).toBe(0);
    });
    it('claim_business_ownership : seul l\'e-mail vérifié correspondant devient owner, une seule fois', async () => {
      const id = (await su(`select id from businesses where slug='client-x'`))[0]?.id ?? (await su(`select public.provision_business('client-x','Client X','boss@x.test') as id`))[0].id;
      await su(`insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000d1','boss@x.test'), ('00000000-0000-4000-8000-0000000000d2','intrus@x.test') on conflict do nothing`);
      const intrus = (await su(`select public.claim_business_ownership($1,'00000000-0000-4000-8000-0000000000d2','intrus@x.test') as ok`, [id]))[0].ok;
      expect(intrus).toBe(false);
      const boss = (await su(`select public.claim_business_ownership($1,'00000000-0000-4000-8000-0000000000d1','boss@x.test') as ok`, [id]))[0].ok;
      expect(boss).toBe(true);
      const again = (await su(`select public.claim_business_ownership($1,'00000000-0000-4000-8000-0000000000d2','boss@x.test') as ok`, [id]))[0].ok;
      expect(again).toBe(false);
      expect((await su(`select role from business_users where business_id=$1`, [id])).map((r) => r.role)).toEqual(['owner']);
    });
  });
});
