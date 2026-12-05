// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Webhooks (Settings > Webhooks): a workspace admin points an address at the workspace, and after
// each batch of changes to projects, work items, cycles, modules or comments the server POSTs
// what changed there, signed so the receiver can tell it came from here.
// - The address and its signing secret are kept in the server-only webhooks table, encrypted with
//   RSA_SEALING_KEY and bound to the webhook (seal.ts), like Slack addresses.
//   The secret is shown once, when it is made or regenerated.
// - Only https addresses with a host name are accepted (no IP addresses or internal names), and
//   redirects are not followed.
// - Body: { webhook_id, workspace_id, events: [{ event, action, id, project_id, actor_id, data }] }.
//   Header X-Plane-Signature: hex HMAC-SHA256 of the body with the secret.
//   Headers for the RSA signature, which a receiver checks with no shared secret (docs/rsa-keys.md):
//   - X-Plane-Timestamp: seconds since 1970 when it was sent; X-Plane-Delivery: a new id each time.
//   - X-Plane-Signature-RSA: base64url RS256 (RSASSA-PKCS1-v1_5, SHA-256) signature, with
//     RSA_SIGNING_KEY, of "<timestamp>.<delivery id>.<body>".
//   - X-Plane-Signature-Kid: the key's id in <APP_ORIGIN>/.well-known/jwks.json.
//   Signing the time and id stops replays: a receiver refuses an old timestamp (5 minutes) and an
//   id it has already seen. The HMAC header stays while receivers move over.

import type { TSqlLike } from "@plane/edge-sync";
import { RS256, signingKeys, type TKeyEnv } from "../keys";
import { base64url } from "../auth/tokens";
import { seal, unseal } from "../seal";
import { hmacHex } from "./hooks";
import { rowOf } from "./sync/rows";
import type { TCommittedOp } from "./sync/types";

export const MAX_WEBHOOKS = 10;

/** Plane's event names, by the entity that changed. */
const EVENT_OF = {
  project: "project",
  work_item: "issue",
  cycle: "cycle",
  module: "module",
  comment: "issue_comment",
} as const;
type TEvent = (typeof EVENT_OF)[keyof typeof EVENT_OF];
export type TWebhookEvents = Record<TEvent, boolean>;
export const EVENT_NAMES = Object.values(EVENT_OF);

/** The address to send to, or null if it is not one we send to. */
export const checkWebhookUrl = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  // A name with a real top-level domain: no IPv4 (digits), IPv6 ([...]), localhost or .internal.
  const tld = host.split(".").at(-1) ?? "";
  if (!host.includes(".") || !/^[a-z][a-z0-9-]*$/.test(tld) || /\.(localhost|local|internal|test)$/.test(host))
    return null;
  return url.toString();
};

/** The events a webhook wants: the given flags over the current ones (all off for a new one). */
export const eventsOf = (input: Record<string, unknown>, current?: TWebhookEvents): TWebhookEvents =>
  Object.fromEntries(
    EVENT_NAMES.map((name) => [name, typeof input[name] === "boolean" ? input[name] : (current?.[name] ?? false)])
  ) as TWebhookEvents;

export const newWebhookSecret = () =>
  `plane_wh_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("")}`;

export const sealWebhook = (env: TKeyEnv, webhookId: string, config: { url: string; secret: string }) =>
  seal(env, "webhook:v1", webhookId, JSON.stringify(config));

export const openWebhook = async (env: TKeyEnv, webhookId: string, sealed: string) =>
  JSON.parse(await unseal(env, "webhook:v1", webhookId, sealed)) as { url: string; secret: string };

export const signWebhook = (secret: string, body: string) => hmacHex(secret, new TextEncoder().encode(body));

/** The text the RSA signature covers: time and delivery id first, so a captured delivery cannot be replayed. */
export const rsaSignedText = (timestamp: string, deliveryId: string, body: string) =>
  `${timestamp}.${deliveryId}.${body}`;

/** The RSA signature headers for a body (see the top of this file). */
export const rsaSignatureHeaders = async (
  env: TKeyEnv,
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  deliveryId: string = crypto.randomUUID()
) => {
  const [key] = await signingKeys(env);
  const timestamp = String(nowSeconds);
  const text = new TextEncoder().encode(rsaSignedText(timestamp, deliveryId, body));
  const signature = await crypto.subtle.sign(RS256, key!.privateKey, text);
  return {
    "x-plane-timestamp": timestamp,
    "x-plane-delivery": deliveryId,
    "x-plane-signature-rsa": base64url(new Uint8Array(signature)),
    "x-plane-signature-kid": key!.kid,
  };
};

/** What a webhook hears about in one batch: the row as it is now (just the id once deleted). */
export const webhookEvents = (sql: TSqlLike, ops: TCommittedOp[], wanted: TWebhookEvents) =>
  ops.flatMap((op) => {
    const event = EVENT_OF[op.entity as keyof typeof EVENT_OF];
    if (!event || !wanted[event]) return [];
    const row = op.type === "delete" ? undefined : rowOf(sql, op.entity, op.entityId);
    return [
      {
        event,
        action: op.type === "create" ? "created" : op.type === "update" ? "updated" : "deleted",
        id: op.entityId,
        project_id: op.projectId,
        actor_id: op.actorId,
        data: row ?? { id: op.entityId },
      },
    ];
  });
