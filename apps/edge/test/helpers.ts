// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- test steps must run in order (rate limits, polling) */

import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { authStub } from "../src/auth/stub";

export const ORIGIN = "http://localhost:8787";

type TCallOptions = {
  method?: string;
  body?: unknown;
  /** A body sent as is (a file upload), instead of JSON. */
  raw?: BodyInit;
  token?: string;
  cookie?: string;
  /** Defaults to the app origin; pass null to omit the header. */
  origin?: string | null;
  headers?: Record<string, string>;
  /** "manual" returns a redirect instead of following it. */
  redirect?: "follow" | "manual";
};

export const call = (path: string, options: TCallOptions = {}) => {
  const headers = new Headers(options.headers);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.cookie) headers.set("cookie", options.cookie);
  const origin = options.origin === undefined ? ORIGIN : options.origin;
  if (origin !== null) headers.set("origin", origin);
  // Cloudflare sets this on every real request. A fresh value per call keeps tests independent of
  // the per-IP rate limits; abuse.test.ts passes a fixed one to exercise them.
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", `test-${crypto.randomUUID()}`);
  const init: RequestInit = { method: options.method ?? (options.body === undefined ? "GET" : "POST"), headers };
  if (options.redirect) init.redirect = options.redirect;
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.raw !== undefined) init.body = options.raw;
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, init));
};

export const callJson = async <T = Record<string, unknown>>(path: string, options: TCallOptions = {}) => {
  const response = await call(path, options);
  return { status: response.status, body: (await response.json()) as T, response };
};

export const uniqueEmail = (label = "user") => `${label}-${crypto.randomUUID().slice(0, 8)}@example.com`;
export const uniqueSlug = (label = "ws") => `${label}-${crypto.randomUUID().slice(0, 8)}`;

export type TTestUser = { id: string; email: string; token: string };

export const signup = async (label = "user", password = "a-strong-password"): Promise<TTestUser> => {
  const email = uniqueEmail(label);
  const { status, body } = await callJson<{ user: { id: string }; token: string }>("/api/auth/signup", {
    body: { email, password, displayName: label },
  });
  expect(status).toBe(201);
  return { id: body.user.id, email, token: body.token };
};

export const createWorkspace = async (owner: TTestUser, label = "ws") => {
  const slug = uniqueSlug(label);
  const { status, body } = await callJson<{ workspace: { id: string; slug: string; name: string } }>(
    "/api/workspaces",
    {
      token: owner.token,
      body: { slug, name: `Workspace ${label}` },
    }
  );
  expect(status).toBe(201);
  return body.workspace;
};

export const addMember = async (slug: string, admin: TTestUser, member: TTestUser, role: number) => {
  const { status } = await callJson(`/api/workspaces/${slug}/members`, {
    token: admin.token,
    body: { email: member.email, role },
  });
  expect(status).toBe(201);
};

export const capturedMagicToken = async (email: string) => {
  const mail = await authStub(env).capturedMail(email);
  const body = mail.at(-1)?.body ?? "";
  const token = body.match(/token=([A-Za-z0-9_%-]+)/)?.[1];
  if (!token) throw new Error(`no magic link captured for ${email}`);
  return decodeURIComponent(token);
};

/** Opens a workspace WebSocket and queues incoming JSON messages. */
export const connect = async (slug: string, user: TTestUser, origin: string = ORIGIN) => {
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}/api/workspaces/${slug}/ws`, {
      headers: { upgrade: "websocket", origin, authorization: `Bearer ${user.token}` },
    })
  );
  const socket = response.webSocket;
  if (response.status !== 101 || !socket) return { status: response.status, socket: null, client: null };
  socket.accept();
  const queue: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  let closed: { code: number; reason: string } | null = null;
  socket.addEventListener("message", (event) => {
    queue.push(JSON.parse(event.data as string) as Record<string, unknown>);
    waiters.splice(0).forEach((wake) => wake());
  });
  socket.addEventListener("close", (event) => {
    closed = { code: event.code, reason: event.reason };
    waiters.splice(0).forEach((wake) => wake());
  });

  const client = {
    send: (message: unknown) => socket.send(typeof message === "string" ? message : JSON.stringify(message)),
    /** Resolves with the first queued message matching `predicate`; fails after `timeoutMs`. */
    next: async (predicate: (m: Record<string, unknown>) => boolean, timeoutMs = 1000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const index = queue.findIndex(predicate);
        if (index >= 0) return queue.splice(index, 1)[0]!;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`timed out; queued: ${JSON.stringify(queue)}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, remaining);
        });
      }
    },
    closed: async (timeoutMs = 1000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (closed || Date.now() >= deadline) break;
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, deadline - Date.now());
        });
      }
      return closed as { code: number; reason: string } | null;
    },
    close: () => socket.close(1000, "done"),
  };
  return { status: response.status, socket, client };
};

/** A new RSA private key as base64 PKCS#8, the way a Worker secret holds it (for signing or sealing). */
export const newRsaKey = async () => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  const pair = (await crypto.subtle.generateKey({ ...algorithm, hash: "SHA-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  return btoa(String.fromCharCode(...der));
};
