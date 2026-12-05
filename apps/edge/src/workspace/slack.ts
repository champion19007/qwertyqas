// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Slack connections: a project's new work items, status changes and comments posted to a channel
// through a Slack incoming webhook.
// - The webhook address is a secret (anyone holding it can post). It is kept in the server-only
//   integration_secrets table, encrypted with a key derived from SESSION_SECRET and bound to the
//   connection, so the synced copy, operation log and backups hold nothing usable.
// - Only hooks.slack.com addresses are accepted, so a connection cannot make the server call
//   anywhere else.

import type { TSqlLike } from "@plane/edge-sync";
import type { TKeyEnv } from "../keys";
import { seal, unseal } from "../seal";
import type { TCommittedOp } from "./sync/types";

export const SLACK_URL = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]{10,200}$/;
const DISCORD_URL = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d{5,30}\/[A-Za-z0-9_-]{20,100}$/;
const TEAMS_URL = /^https:\/\/[a-z0-9-]+\.webhook\.office\.com\/webhookb2\/[A-Za-z0-9@/_-]{20,500}$/;

/** A chat connection's address: Slack, Discord or Microsoft Teams incoming webhooks. */
export const isChatUrl = (url: string) => SLACK_URL.test(url) || DISCORD_URL.test(url) || TEAMS_URL.test(url);

/**
 * Where and what to post for one message. Discord takes Slack's format at its /slack address;
 * Teams reads Markdown, so Slack's <url|text> links become [text](url).
 */
export const chatRequest = (url: string, text: string): { url: string; body: string } | null => {
  if (SLACK_URL.test(url)) return { url, body: JSON.stringify({ text }) };
  if (DISCORD_URL.test(url)) return { url: `${url}/slack`, body: JSON.stringify({ text }) };
  if (TEAMS_URL.test(url)) {
    return { url, body: JSON.stringify({ text: text.replaceAll(/<([^|>]+)\|([^>]+)>/g, "[$2]($1)") }) };
  }
  return null;
};
const MAX_EXCERPT = 200;

/** Encrypts a webhook address for one connection (see seal.ts). */
export const sealSlackUrl = (env: TKeyEnv, integrationId: string, url: string) =>
  seal(env, "slack-webhook:v1", integrationId, url);

export const openSlackUrl = (env: TKeyEnv, integrationId: string, sealed: string) =>
  unseal(env, "slack-webhook:v1", integrationId, sealed);

// Messages

/** Slack's mrkdwn needs only these three escaped. */
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const plainText = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** Whether an operation is one a channel hears about. */
export const isSlackWorthy = (op: TCommittedOp) =>
  (op.entity === "work_item" && (op.type === "create" || (op.type === "update" && "state_id" in op.fields))) ||
  (op.entity === "comment" && op.type === "create");

const first = (sql: TSqlLike, query: string, ...bindings: unknown[]) =>
  sql.exec(query, ...bindings).toArray()[0] as Record<string, unknown> | undefined;

/** One line per operation, keyed by project; operations on rows since deleted are skipped. */
export const slackLines = (sql: TSqlLike, ops: TCommittedOp[], appOrigin: string, workspaceSlug: string) => {
  const lines = new Map<string, string[]>();
  for (const op of ops.filter(isSlackWorthy)) {
    const itemId = op.entity === "comment" ? String(op.fields.work_item_id ?? "") : op.entityId;
    const item = first(
      sql,
      `SELECT w.name, w.sequence_id, p.identifier, s.name AS state FROM work_items w
       JOIN projects p ON p.id = w.project_id LEFT JOIN states s ON s.id = w.state_id WHERE w.id = ?`,
      itemId
    );
    if (!item || !op.projectId) continue;
    const actor = String(
      first(sql, "SELECT display_name FROM members WHERE user_id = ?", op.actorId)?.display_name ?? "Someone"
    );
    const reference = `${String(item.identifier)}-${String(item.sequence_id)}`;
    const url = `${appOrigin}/${workspaceSlug}/browse/${reference}`;
    const link = `<${url}|${escape(`${reference} ${String(item.name)}`)}>`;
    const who = `*${escape(actor)}*`;
    let line: string;
    if (op.entity === "comment") {
      const body = plainText(String(op.fields.body_html ?? ""));
      const excerpt = body.length > MAX_EXCERPT ? `${body.slice(0, MAX_EXCERPT)}…` : body;
      line = `${who} commented on ${link}: ${escape(excerpt)}`;
    } else if (op.type === "create") {
      line = `${who} created ${link}`;
    } else {
      line = `${who} moved ${link} to *${escape(String(item.state ?? "no state"))}*`;
    }
    lines.set(op.projectId, [...(lines.get(op.projectId) ?? []), line]);
  }
  return lines;
};
