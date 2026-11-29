/**
 * Accès « identité » aux commerçants (IA-1). Les routes métier sont dans routes/business (IA-4).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessRow } from '@template/shared';

export type BusinessRole = 'owner' | 'admin' | 'manager' | 'support';
export const BUSINESS_ROLES: readonly BusinessRole[] = ['owner', 'admin', 'manager', 'support'];

export interface BusinessAccess {
  id: string;
  business_name: string;
  role: BusinessRole;
}
export type AccessResult =
  | { ok: true; access: BusinessAccess }
  | { ok: false; reason: 'not_member' | 'ambiguous' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

async function readMemberships(db: SupabaseClient, userId: string): Promise<{ business_id: string; role: BusinessRole }[]> {
  const { data, error } = await db.from('business_users').select('business_id, role').eq('user_id', userId);
  if (error) throw new Error(`Lecture des appartenances impossible : ${error.message}`);
  return ((data ?? []) as { business_id: string; role: BusinessRole }[]).filter((m) => BUSINESS_ROLES.includes(m.role));
}

/**
 * Résout l'entreprise ET le rôle d'un utilisateur, depuis la BASE (business_users) — jamais depuis le client.
 *  - déploiement client (`deploymentBusinessId` défini) : l'utilisateur doit être membre DE CETTE entreprise ;
 *    s'il ne l'est pas encore, on tente le rattachement du propriétaire (owner_email == e-mail VÉRIFIÉ).
 *  - déploiement multi-entreprises : une seule appartenance → celle-là ; plusieurs → ambigu (refus).
 */
export async function resolveBusinessAccess(
  db: SupabaseClient,
  userId: string,
  opts: { deploymentBusinessId?: string | null } = {}
): Promise<AccessResult> {
  const target = opts.deploymentBusinessId ?? null;
  if (target !== null && !isUuid(target)) throw new Error('BUSINESS_ID invalide (UUID attendu)');

  let memberships = await readMemberships(db, userId);
  let chosen: { business_id: string; role: BusinessRole } | undefined;

  if (target) {
    chosen = memberships.find((m) => m.business_id === target);
    if (!chosen) {
      const claimed = await tryClaimOwnership(db, userId, target);
      if (claimed) {
        memberships = await readMemberships(db, userId);
        chosen = memberships.find((m) => m.business_id === target);
      }
    }
    if (!chosen) return { ok: false, reason: 'not_member' };
  } else {
    if (memberships.length === 0) return { ok: false, reason: 'not_member' };
    if (memberships.length > 1) return { ok: false, reason: 'ambiguous' };
    chosen = memberships[0]!;
  }

  const { data, error } = await db
    .from('businesses')
    .select('id, business_name')
    .eq('id', chosen.business_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error(`Lecture de l'entreprise impossible : ${error.message}`);
  if (!data) return { ok: false, reason: 'not_member' };
  return { ok: true, access: { id: data.id as string, business_name: data.business_name as string, role: chosen.role } };
}

/** Rattache le propriétaire déclaré (owner_email) à sa première connexion, si l'e-mail est VÉRIFIÉ par Supabase Auth. */
async function tryClaimOwnership(db: SupabaseClient, userId: string, businessId: string): Promise<boolean> {
  const { data: u, error } = await db.auth.admin.getUserById(userId);
  if (error || !u?.user?.email || !u.user.email_confirmed_at) return false;
  const { data, error: rpcError } = await db.rpc('claim_business_ownership', {
    p_business_id: businessId,
    p_user_id: userId,
    p_verified_email: u.user.email
  });
  if (rpcError) throw new Error(`claim_business_ownership a échoué : ${rpcError.message}`);
  return data === true;
}

/** Anonymise un client final (vie privée). Renvoie les chemins Storage à supprimer par l'appelant. */
export async function anonymizeContact(
  db: SupabaseClient,
  businessId: string,
  contactId: string
): Promise<{ contact_id: string; messages_scrubbed: number; media_paths: string[] }> {
  const { data, error } = await db.rpc('anonymize_contact', {
    p_business_id: businessId,
    p_contact_id: contactId
  });
  if (error) throw new Error(`Anonymisation impossible : ${error.message}`);
  return data as { contact_id: string; messages_scrubbed: number; media_paths: string[] };
}
