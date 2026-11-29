/**
 * Point d'entrée du moteur conversationnel (IA-2).
 *
 * Exports figés par le contrat :
 *   handleIncoming(env, job)                         — traite un message entrant
 *   (engine/queue.ts)  handleQueueBatch(batch, env, ctx)
 * Fonctions pour le tableau de bord (IA-4) — PASSER `{ businessId }` (issu du JWT) en dernier argument :
 *   confirmPaymentReceived(env, orderId, opts?)
 *   sendBusinessReply(env, conversationId, text, opts?)
 *   resumeBot(env, conversationId, opts?)
 *   notifyCustomerOrderStatus(env, orderId, status, opts?)
 *   notifyOrderReadyForPickup(env, orderId, opts?)
 * Cron : engine/cron.ts → sendAppointmentReminders(env)
 */
import type { IncomingJob, OrderStatus } from "../../../../packages/shared/src/contracts";
import type { Bindings } from "../env";
import * as actions from "./actions";
import { handleIncomingWith, type HandleResult } from "./handle";
import { defaultDeps } from "./wiring";
import type { PaymentEvidence } from "./payments";

export async function handleIncoming(env: Bindings, job: IncomingJob): Promise<HandleResult> {
  return handleIncomingWith(defaultDeps(env), job);
}

export const confirmPaymentReceived = (env: Bindings, orderId: string, opts: actions.ActionOpts = {}) => actions.confirmPaymentReceived(defaultDeps(env), orderId, opts);
export const applyPaymentConfirmation = (env: Bindings, orderId: string, evidence: PaymentEvidence) => actions.applyPaymentConfirmation(defaultDeps(env), orderId, evidence);
export const sendBusinessReply = (env: Bindings, conversationId: string, text: string, opts: actions.ActionOpts = {}) => actions.sendBusinessReply(defaultDeps(env), conversationId, text, opts);
export const resumeBot = (env: Bindings, conversationId: string, opts: actions.ActionOpts = {}) => actions.resumeBot(defaultDeps(env), conversationId, opts);
export const notifyCustomerOrderStatus = (env: Bindings, orderId: string, status: OrderStatus, opts: actions.ActionOpts = {}) => actions.notifyCustomerOrderStatus(defaultDeps(env), orderId, status, opts);
export const notifyOrderReadyForPickup = (env: Bindings, orderId: string, opts: actions.ActionOpts = {}) => actions.notifyOrderReadyForPickup(defaultDeps(env), orderId, opts);

export { EngineActionError, TEMPLATES } from "./actions";
export type { ActionOpts } from "./actions";
export type { HandleResult } from "./handle";
export type { PaymentConfirmationSource, PaymentEvidence } from "./payments";
export { manualPaymentSource } from "./payments";
export { handleQueueBatch } from "./queue";
export { sendAppointmentReminders, sendFollowUps } from "./cron";
