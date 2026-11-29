/**
 * Point d'entrée de la zone WhatsApp (IA-2).
 * Exports figés : createMessenger(env). Voir aussi routes.ts (whatsappRoutes) et connect.ts.
 */
import type { Messenger } from "../../../../packages/shared/src/contracts";
import type { Bindings } from "../env";
import { getSupabaseAdmin } from "../auth";
import { createMessengerFromDeps } from "./messenger";
import { createZernioClient, type ZernioClientOptions } from "./zernio-client";
import { createSupabaseWhatsappStore, type WhatsappStore } from "./store";

export interface CreateMessengerOptions extends ZernioClientOptions {
  store?: WhatsappStore;
}

export function createMessenger(env: Bindings, opts: CreateMessengerOptions = {}): Messenger {
  const store = opts.store ?? createSupabaseWhatsappStore(getSupabaseAdmin(env));
  const client = createZernioClient(env, opts);
  return createMessengerFromDeps({ client, store });
}

export { startConnection, getConnectionStatus } from "./connect";
export { ZernioError } from "./zernio-client";
