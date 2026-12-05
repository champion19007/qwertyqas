// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- polls until a condition holds or a deadline passes */

// End to end: the real Worker and Durable Objects (apps/edge) run locally under wrangler,
// and two SyncClients on in-memory SQLite talk to it over real WebSockets.

import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_dev, type Unstable_DevWorker } from "wrangler";
import { SyncClient, type TSocketLike } from "../src/client";
import type { TSnapshot } from "../src/types";
import { memoryDb } from "./fakes";

const rsaKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64");
const CONFIG = fileURLToPath(new URL("../../../apps/edge/wrangler.jsonc", import.meta.url));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

const waitFor = async (check: () => boolean, timeoutMs = 1000) => {
  const started = performance.now();
  while (!check()) {
    if (performance.now() - started > timeoutMs) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((wake) => setTimeout(wake, 10));
  }
  return performance.now() - started;
};

let worker: Unstable_DevWorker;
let base: string;

const api = async <T>(path: string, options: { token?: string; body?: unknown } = {}): Promise<T> => {
  const response = await fetch(`${base}${path}`, {
    method: options.body ? "POST" : "GET",
    headers: {
      origin: base,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await response.json()) as T;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
};

type TAccount = { token: string; user: { id: string; email: string } };

const signup = (name: string) =>
  api<TAccount>("/api/auth/signup", {
    body: {
      email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`,
      password: "e2e-test-password",
      displayName: name,
    },
  });

// Node's WebSocket (undici) takes headers as an option; browsers send Origin and the cookie themselves.
type TNodeWebSocket = new (url: string, init: { headers: Record<string, string> }) => TSocketLike;

const clientFor = async (slug: string, account: TAccount, name: string) => {
  const sockets: TSocketLike[] = [];
  const client = new SyncClient({
    sql: await memoryDb(),
    userId: account.user.id,
    clientId: `${name}-${crypto.randomUUID().slice(0, 8)}`,
    openSocket: () => {
      const socket = new (WebSocket as unknown as TNodeWebSocket)(
        `${base.replace(/^http/, "ws")}/api/workspaces/${slug}/ws`,
        {
          headers: { origin: base, cookie: `qq_session=${account.token}` },
        }
      );
      sockets.push(socket);
      return socket;
    },
    fetchSnapshot: () => api<TSnapshot>(`/api/workspaces/${slug}/snapshot`, { token: account.token }),
    backoff: { minMs: 50, maxMs: 200 },
  });
  return { client, sockets };
};

describe("sync client against the real Worker", () => {
  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    worker = await unstable_dev(fileURLToPath(new URL("../../../apps/edge/src/index.ts", import.meta.url)), {
      config: CONFIG,
      ip: "127.0.0.1",
      port,
      persist: false,
      logLevel: "warn",
      vars: {
        APP_ORIGIN: base,
        SESSION_SECRET: "e2e-only-session-secret-0123456789abcdef",
        RSA_SIGNING_KEY: rsaKey(),
        RSA_SEALING_KEY: rsaKey(),
        MAIL_MODE: "capture",
        PASSWORD_ITERATIONS: "1000",
      },
      experimental: { disableExperimentalWarning: true },
    });
  });

  afterAll(async () => {
    await worker?.stop();
  });

  it("delivers edits between two clients within a second and syncs offline edits on reconnect", async () => {
    const alice = await signup("alice");
    const bob = await signup("bob");
    const slug = `e2e-${crypto.randomUUID().slice(0, 8)}`;
    await api("/api/workspaces", { token: alice.token, body: { slug, name: "E2E" } });
    await api(`/api/workspaces/${slug}/members`, { token: alice.token, body: { email: bob.user.email, role: 15 } });

    const a = await clientFor(slug, alice, "alice");
    const b = await clientFor(slug, bob, "bob");
    a.client.start();
    b.client.start();
    await waitFor(() => a.client.connectionStatus === "live" && b.client.connectionStatus === "live", 5000);

    // Alice creates a project and adds Bob; the server adds her as admin and creates default states.
    const projectId = crypto.randomUUID();
    a.client.mutate("project", "create", projectId, { name: "Launch", identifier: "LCH" });
    a.client.mutate("project_member", "create", crypto.randomUUID(), {
      project_id: projectId,
      user_id: bob.user.id,
      role: 15,
    });
    await waitFor(() => a.client.pending.length === 0, 2000);

    // Bob sees the public project at once but its content only once he is a member: the server
    // tells his client to resync, and the states arrive.
    await waitFor(() => b.client.query("SELECT id FROM states").length === 5, 2000);
    expect(b.client.query("SELECT name FROM projects")).toEqual([{ name: "Launch" }]);
    expect(b.client.query("SELECT count(*) AS n FROM states")).toEqual([{ n: 5 }]);

    // A work item from Alice reaches Bob in under a second, with the server's number.
    const itemId = crypto.randomUUID();
    a.client.mutate("work_item", "create", itemId, { project_id: projectId, name: "Write the plan" });
    const deliveredMs = await waitFor(
      () => b.client.query("SELECT id FROM work_items WHERE id = ?", itemId).length === 1
    );
    expect(deliveredMs).toBeLessThan(1000);
    expect(b.client.query("SELECT sequence_id FROM work_items")).toEqual([{ sequence_id: 1 }]);

    // Bob goes offline, edits, and his edit reaches Alice once he reconnects.
    b.client.stop();
    b.client.mutate("work_item", "update", itemId, { name: "Write the plan, v2" });
    expect(b.client.pending).toHaveLength(1);
    b.client.start();
    await waitFor(
      () => a.client.query("SELECT name FROM work_items WHERE id = ?", itemId)[0]?.name === "Write the plan, v2",
      3000
    );
    // Alice can hear about the edit before Bob's own confirmation arrives.
    await waitFor(() => b.client.pending.length === 0, 2000);

    // The server refuses what the rules forbid, and the client rolls it back.
    const before = b.client.query("SELECT name FROM projects")[0]?.name;
    b.client.mutate("project", "update", projectId, { name: "Bob renames it" });
    await waitFor(() => b.client.pending.length === 0, 2000);
    expect(b.client.query("SELECT name FROM projects")[0]?.name).toBe(before);
    expect(a.client.query("SELECT name FROM projects")[0]?.name).toBe("Launch");

    // Both copies agree.
    const workItems = "SELECT id, name, sequence_id, state_id FROM work_items ORDER BY id";
    expect(a.client.query(workItems)).toEqual(b.client.query(workItems));

    a.client.stop();
    b.client.stop();
  });
});
