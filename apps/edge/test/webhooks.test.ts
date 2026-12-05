// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Webhooks: signed POSTs to an admin's address after changes (workspace/webhooks.ts).

import { afterEach, describe, expect, it, vi } from "vitest";
import { fromBase64url } from "../src/auth/tokens";
import { rsaSignedText, signWebhook } from "../src/workspace/webhooks";
import { call, callJson } from "./helpers";
import { expectCommitted, op, setupProject, uuid } from "./sync-helpers";

const URL_OK = "https://hooks.example.com/qwertyqas";

type THook = { id: string; url: string; is_active: boolean; issue: boolean; secret_key?: string };

const setup = async () => {
  const p = await setupProject();
  const path = `/api/workspaces/${p.workspace.slug}/webhooks`;
  const create = (body: Record<string, unknown>, token = p.admin.token) =>
    callJson<{ webhook: THook; error?: string }>(path, { token, body });
  return { ...p, path, create };
};

afterEach(() => vi.restoreAllMocks());

describe("webhooks", () => {
  it("lets only workspace admins manage them, and takes only https addresses with a host name", async () => {
    const p = await setup();
    expect((await p.create({ url: URL_OK }, p.member.token)).status).toBe(403);
    expect((await call(p.path, { token: p.member.token })).status).toBe(403);
    for (const url of [
      "http://hooks.example.com/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://localhost/x",
      "https://db.internal/x",
      "https://user:pass@hooks.example.com/x",
      "not a url",
    ])
      // oxlint-disable-next-line no-await-in-loop -- one request at a time keeps failures readable
      expect(await p.create({ url }), url).toMatchObject({ status: 400, body: { error: "invalid_webhook_url" } });

    const made = await p.create({ url: URL_OK, issue: true });
    expect(made.status).toBe(201);
    expect(made.body.webhook).toMatchObject({ url: URL_OK, is_active: true, issue: true, project: false });
    expect(made.body.webhook.secret_key).toMatch(/^plane_wh_[0-9a-f]{48}$/);
  });

  it("shows the secret once, stores everything encrypted and keeps webhooks out of the synced copy", async () => {
    const p = await setup();
    const { webhook } = (await p.create({ url: URL_OK, issue: true })).body;
    const listed = await callJson<{ webhooks: THook[] }>(p.path, { token: p.admin.token });
    expect(listed.body.webhooks).toEqual([expect.objectContaining({ id: webhook.id, url: URL_OK })]);
    expect(listed.body.webhooks[0]!.secret_key).toBeUndefined();

    const [stored] = await p.sql("SELECT config FROM webhooks WHERE id = ?", webhook.id);
    expect(String(stored!.config)).not.toContain("example.com");
    expect(String(stored!.config)).not.toContain(webhook.secret_key!);
    expect(JSON.stringify(await p.snapshot(p.admin))).not.toContain("hooks.example.com");

    const regenerated = await callJson<{ webhook: THook }>(`${p.path}/${webhook.id}/regenerate`, {
      method: "POST",
      token: p.admin.token,
    });
    expect(regenerated.body.webhook.secret_key).toMatch(/^plane_wh_/);
    expect(regenerated.body.webhook.secret_key).not.toBe(webhook.secret_key);

    const updated = await callJson<{ webhook: THook }>(`${p.path}/${webhook.id}`, {
      method: "PATCH",
      token: p.admin.token,
      body: { is_active: false },
    });
    expect(updated.body.webhook).toMatchObject({ is_active: false, issue: true, url: URL_OK });
    expect((await call(`${p.path}/${webhook.id}`, { method: "DELETE", token: p.admin.token })).status).toBe(204);
    expect((await call(`${p.path}/${webhook.id}`, { method: "DELETE", token: p.admin.token })).status).toBe(404);
  });

  it("sends signed changes for the events it wants, and nothing when switched off", async () => {
    const p = await setup();
    const { webhook } = (await p.create({ url: URL_OK, issue: true })).body;
    const sent: {
      url: string;
      body: string;
      signature: string;
      rsa: string;
      kid: string;
      timestamp: string;
      delivery: string;
    }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      sent.push({
        url: String(input),
        body: String(init?.body),
        signature: String(headers.get("x-plane-signature")),
        rsa: String(headers.get("x-plane-signature-rsa")),
        kid: String(headers.get("x-plane-signature-kid")),
        timestamp: String(headers.get("x-plane-timestamp")),
        delivery: String(headers.get("x-plane-delivery")),
      });
      return new Response("ok");
    });

    const { itemId } = await p.createItem(p.member, { name: "Ship it" });
    // A comment: this webhook did not ask for comments.
    expectCommitted(
      await p.run(p.member, op("comment", "create", uuid(), { work_item_id: itemId, body_html: "<p>hi</p>" }))
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const body = JSON.parse(sent[0]!.body) as {
      webhook_id: string;
      workspace_id: string;
      events: { event: string; action: string; id: string; data: { name: string } }[];
    };
    expect(sent[0]!.url).toBe(URL_OK);
    expect(body).toMatchObject({ webhook_id: webhook.id, workspace_id: p.workspace.id });
    expect(body.events).toEqual([
      expect.objectContaining({
        event: "issue",
        action: "created",
        id: itemId,
        data: expect.objectContaining({ name: "Ship it" }) as unknown,
      }),
    ]);
    // The receiver checks the signature with the secret it was shown.
    expect(sent[0]!.signature).toBe(await signWebhook(webhook.secret_key!, sent[0]!.body));
    // Or the RSA signature, with only the public key published at /.well-known/jwks.json.
    const jwks = await call("/.well-known/jwks.json", { origin: null });
    expect(jwks.headers.get("cache-control")).toBe("public, max-age=300");
    const { keys } = (await jwks.json()) as { keys: (JsonWebKey & { kid: string })[] };
    const published = keys.find((key) => key.kid === sent[0]!.kid);
    expect(published).not.toHaveProperty("d");
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const publicKey = await crypto.subtle.importKey("jwk", published!, algorithm, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      algorithm,
      publicKey,
      fromBase64url(sent[0]!.rsa),
      new TextEncoder().encode(rsaSignedText(sent[0]!.timestamp, sent[0]!.delivery, sent[0]!.body))
    );
    expect(valid).toBe(true);
    expect(Math.abs(Number(sent[0]!.timestamp) - Date.now() / 1000)).toBeLessThan(60);

    await call(`${p.path}/${webhook.id}`, { method: "PATCH", token: p.admin.token, body: { is_active: false } });
    await p.createItem(p.member, { name: "Quietly" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(1);
  });
});

describe("webhooks, end to end", () => {
  it("refuses every role but admin, and admins of other workspaces", async () => {
    const p = await setup();
    const other = await setupProject();
    const { webhook } = (await p.create({ url: URL_OK })).body;
    const hookPath = `${p.path}/${webhook.id}`;
    const statuses = await Promise.all(
      [p.member.token, p.guest.token, p.outsider.token, other.admin.token].flatMap((token) => [
        call(p.path, { token }),
        call(hookPath, { method: "PATCH", token, body: { is_active: false } }),
        call(`${hookPath}/regenerate`, { method: "POST", token }),
        call(hookPath, { method: "DELETE", token }),
      ])
    );
    expect(statuses.map((r) => r.status)).toEqual(Array.from({ length: 16 }, () => 403));
    expect((await call(p.path)).status).toBe(401);
    // Another workspace's admin cannot reach it through their own workspace either.
    const theirs = `/api/workspaces/${other.workspace.slug}/webhooks/${webhook.id}`;
    expect((await call(theirs, { method: "DELETE", token: other.admin.token })).status).toBe(404);
    expect((await callJson<{ webhooks: THook[] }>(p.path, { token: p.admin.token })).body.webhooks).toHaveLength(1);
  });

  it("allows ten webhooks per workspace, and keeps a webhook unchanged when an update is refused", async () => {
    const p = await setup();
    for (let n = 0; n < 10; n += 1)
      // oxlint-disable-next-line no-await-in-loop -- the count is the point
      expect((await p.create({ url: `${URL_OK}/${n}` })).status).toBe(201);
    expect(await p.create({ url: `${URL_OK}/11` })).toMatchObject({
      status: 400,
      body: { error: "too_many_webhooks" },
    });

    const [first] = (await callJson<{ webhooks: THook[] }>(p.path, { token: p.admin.token })).body.webhooks;
    const refused = await callJson<{ error: string }>(`${p.path}/${first!.id}`, {
      method: "PATCH",
      token: p.admin.token,
      body: { url: "http://downgrade.example.com", issue: true },
    });
    expect(refused).toMatchObject({ status: 400, body: { error: "invalid_webhook_url" } });
    const after = (await callJson<{ webhooks: THook[] }>(p.path, { token: p.admin.token })).body.webhooks[0]!;
    expect(after).toMatchObject({ url: first!.url, issue: false });
    expect((await call(`${p.path}/not-an-id`, { method: "PATCH", token: p.admin.token, body: {} })).status).toBe(404);
  });

  it("sends to every webhook with its own signature, and a receiver that is down breaks nothing", async () => {
    const p = await setup();
    const a = (await p.create({ url: "https://a.example.com/in", issue: true })).body.webhook;
    const b = (await p.create({ url: "https://b.example.com/in", issue: true })).body.webhook;
    const sent = new Map<string, { body: string; signature: string }>();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).startsWith("https://a.")) throw new Error("connection refused");
      sent.set(String(input), {
        body: String(init?.body),
        signature: String(new Headers(init?.headers).get("x-plane-signature")),
      });
      return new Response("ok");
    });
    const { itemId, result } = await p.createItem(p.member, { name: "Still saved" });
    expectCommitted(result);
    await vi.waitFor(() => expect(sent.size).toBe(1));
    const delivery = sent.get("https://b.example.com/in")!;
    expect(delivery.signature).toBe(await signWebhook(b.secret_key!, delivery.body));
    expect(delivery.signature).not.toBe(await signWebhook(a.secret_key!, delivery.body));
    // The work item is there whatever the receivers did.
    expect(await p.sql("SELECT name FROM work_items WHERE id = ?", itemId)).toEqual([{ name: "Still saved" }]);
  });

  it("tells comment and delete events apart", async () => {
    const p = await setup();
    await p.create({ url: URL_OK, issue: true, issue_comment: true });
    const events: { event: string; action: string; id: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      events.push(...(JSON.parse(String(init?.body)) as { events: typeof events }).events);
      return new Response("ok");
    });
    const { itemId } = await p.createItem(p.member, { name: "Short-lived" });
    const commentId = uuid();
    expectCommitted(
      await p.run(p.member, op("comment", "create", commentId, { work_item_id: itemId, body_html: "<p>bye</p>" }))
    );
    expectCommitted(await p.run(p.member, op("work_item", "delete", itemId)));
    await vi.waitFor(() =>
      expect(events.map((e) => [e.event, e.action, e.id])).toEqual(
        expect.arrayContaining([
          ["issue", "created", itemId],
          ["issue_comment", "created", commentId],
          ["issue", "deleted", itemId],
        ])
      )
    );
  });
});
