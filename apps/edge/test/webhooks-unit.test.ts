// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Unit tests for the pure parts of webhooks (workspace/webhooks.ts): address checks, event flags,
// what each batch sends, and the signature.

import type { TSqlLike } from "@plane/edge-sync";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { fromBase64url } from "../src/auth/tokens";
import { jwks } from "../src/keys";
import {
  checkWebhookUrl,
  eventsOf,
  newWebhookSecret,
  openWebhook,
  rsaSignatureHeaders,
  rsaSignedText,
  sealWebhook,
  signWebhook,
  webhookEvents,
} from "../src/workspace/webhooks";
import type { TCommittedOp } from "../src/workspace/sync/types";

const op = (entity: string, type: "create" | "update" | "delete", fields: Record<string, unknown> = {}) =>
  ({
    entity,
    type,
    entityId: `${entity}-1`,
    fields,
    seq: 1,
    actorId: "u1",
    serverTs: 0,
    projectId: "p1",
  }) as TCommittedOp;

/** A database holding one row per table, whatever is asked for. */
const sqlWith = (row: Record<string, unknown> | undefined): TSqlLike =>
  ({ exec: () => ({ toArray: () => (row ? [row] : []) }) }) as unknown as TSqlLike;

describe("webhook addresses", () => {
  it("accepts https addresses with a real host name, keeping path and query", () => {
    expect(checkWebhookUrl("https://hooks.example.com/in?token=abc")).toBe("https://hooks.example.com/in?token=abc");
    expect(checkWebhookUrl("  https://Example.COM/x  ")).toBe("https://example.com/x");
    expect(checkWebhookUrl("https://xn--bcher-kva.example/hook")).toBe("https://xn--bcher-kva.example/hook");
    expect(checkWebhookUrl("https://api.example.com:8443/hook")).toBe("https://api.example.com:8443/hook");
  });

  it("refuses anything that is not a public https host name", () => {
    for (const bad of [
      "http://example.com/x",
      "ftp://example.com/x",
      "javascript:alert(1)",
      "https://10.0.0.1/x",
      "https://169.254.169.254/latest",
      "https://[fd00::1]/x",
      "https://localhost:8080/x",
      "https://app.localhost/x",
      "https://printer.local/x",
      "https://db.internal/x",
      "https://staging.test/x",
      "https://intranet/x",
      "https://me:secret@example.com/x",
      `https://example.com/${"a".repeat(2000)}`,
      "",
      42,
      null,
    ])
      expect(checkWebhookUrl(bad), String(bad).slice(0, 40)).toBeNull();
  });
});

describe("webhook events", () => {
  it("starts with nothing chosen, and changes only the flags given", () => {
    expect(eventsOf({})).toEqual({ project: false, issue: false, cycle: false, module: false, issue_comment: false });
    const chosen = eventsOf({ issue: true, cycle: true, junk: true, module: "yes" });
    expect(chosen).toEqual({ project: false, issue: true, cycle: true, module: false, issue_comment: false });
    expect(eventsOf({ cycle: false }, chosen)).toEqual({ ...chosen, cycle: false });
  });

  it("sends only the chosen kinds, with Plane's names and the row as it is now", () => {
    const wanted = eventsOf({ issue: true, issue_comment: true });
    const ops = [
      op("work_item", "create"),
      op("comment", "update", { body_html: "x" }),
      op("cycle", "create"),
      op("label", "create"),
      op("notification", "create"),
    ];
    const events = webhookEvents(sqlWith({ id: "row", name: "Now" }), ops, wanted);
    expect(events.map((e) => [e.event, e.action])).toEqual([
      ["issue", "created"],
      ["issue_comment", "updated"],
    ]);
    expect(events[0]).toMatchObject({ id: "work_item-1", project_id: "p1", actor_id: "u1", data: { name: "Now" } });
  });

  it("sends just the id once a row is deleted, or if it is already gone", () => {
    const wanted = eventsOf({ project: true, module: true });
    const [deleted] = webhookEvents(
      sqlWith({ id: "x", name: "should not be read" }),
      [op("project", "delete")],
      wanted
    );
    expect(deleted).toMatchObject({ event: "project", action: "deleted", data: { id: "project-1" } });
    const [gone] = webhookEvents(sqlWith(undefined), [op("module", "update")], wanted);
    expect(gone!.data).toEqual({ id: "module-1" });
  });
});

describe("webhook secrets and signatures", () => {
  it("signs with HMAC-SHA256 in hex (the published test vector)", async () => {
    expect(await signWebhook("key", "The quick brown fox jumps over the lazy dog")).toBe(
      "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
    );
  });

  it("makes a fresh 48-hex-digit secret each time", () => {
    const a = newWebhookSecret();
    expect(a).toMatch(/^plane_wh_[0-9a-f]{48}$/);
    expect(newWebhookSecret()).not.toBe(a);
  });

  it("seals the address and secret so only the same webhook can open them", async () => {
    const sealed = await sealWebhook(env, "hook-1", { url: "https://example.com/x", secret: "plane_wh_1" });
    expect(sealed).not.toContain("example.com");
    expect(await openWebhook(env, "hook-1", sealed)).toEqual({ url: "https://example.com/x", secret: "plane_wh_1" });
    await expect(openWebhook(env, "hook-2", sealed)).rejects.toThrow();
  });

  it("signs time, delivery id and body with RSA, and a receiver verifies it with only the published JWKS", async () => {
    const body = JSON.stringify({ webhook_id: "hook-1", events: [] });
    const headers = await rsaSignatureHeaders(env, body, 1_800_000_000, "delivery-1");
    expect(headers).toMatchObject({ "x-plane-timestamp": "1800000000", "x-plane-delivery": "delivery-1" });
    // What a receiver does: fetch /.well-known/jwks.json, pick the key by kid, verify.
    const published = (await jwks(env)).keys.find((key) => key.kid === headers["x-plane-signature-kid"]);
    expect(published).toBeDefined();
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const publicKey = await crypto.subtle.importKey("jwk", published!, algorithm, false, ["verify"]);
    const signature = fromBase64url(headers["x-plane-signature-rsa"]);
    const verify = (timestamp: string, delivery: string, text: string) =>
      crypto.subtle.verify(
        algorithm,
        publicKey,
        signature,
        new TextEncoder().encode(rsaSignedText(timestamp, delivery, text))
      );
    expect(await verify("1800000000", "delivery-1", body)).toBe(true);
    expect(await verify("1800000000", "delivery-1", body.replace("hook-1", "hook-2"))).toBe(false);
    // A replay with a fresh timestamp or another delivery id no longer matches the signature.
    expect(await verify("1800000600", "delivery-1", body)).toBe(false);
    expect(await verify("1800000000", "delivery-2", body)).toBe(false);
    // The body alone is not what is signed.
    expect(await crypto.subtle.verify(algorithm, publicKey, signature, new TextEncoder().encode(body))).toBe(false);
  });

  it("uses the current time and a new delivery id each time", async () => {
    const before = Math.floor(Date.now() / 1000);
    const a = await rsaSignatureHeaders(env, "{}");
    const b = await rsaSignatureHeaders(env, "{}");
    expect(Number(a["x-plane-timestamp"])).toBeGreaterThanOrEqual(before);
    expect(a["x-plane-delivery"]).not.toBe(b["x-plane-delivery"]);
  });
});
