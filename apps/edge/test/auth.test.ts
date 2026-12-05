// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- test steps must run in order (rate limits, polling) */

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { LOGIN_FAILURE_LIMIT, MAGIC_LINK_LIMIT } from "../src/auth/auth-do";
import { hashPassword } from "../src/auth/password";
import { authStub } from "../src/auth/stub";
import { call, callJson, capturedMagicToken, signup, uniqueEmail } from "./helpers";

const DJANGO_1M = "pbkdf2_sha256$1000000$Qx7pLmN2sT9vYz$ibQvObZb3qa91mZY0ccCPNZCI7Cln3tYlO+wR5/z69o=";

const sql = (query: string, ...bindings: unknown[]) =>
  runInDurableObject(authStub(env), (_instance, state) => state.storage.sql.exec(query, ...bindings).toArray());

describe("password sign-up and login", () => {
  it("signs up, sets an HttpOnly cookie and returns the user", async () => {
    const email = uniqueEmail();
    const response = await call("/api/auth/signup", { body: { email, password: "a-strong-password" } });
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^qq_session=eyJ[\w-]+\.[\w-]+\.[\w-]+;/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const body = (await response.json()) as { user: { email: string; hasPassword: boolean } };
    expect(body.user).toMatchObject({ email, hasPassword: true });
  });

  it("rejects duplicate emails, weak passwords and bad addresses", async () => {
    const user = await signup();
    expect((await call("/api/auth/signup", { body: { email: user.email, password: "another-password" } })).status).toBe(
      409
    );
    expect((await call("/api/auth/signup", { body: { email: uniqueEmail(), password: "short" } })).status).toBe(400);
    expect((await call("/api/auth/signup", { body: { email: "not-an-email", password: "long-enough" } })).status).toBe(
      400
    );
  });

  it("logs in with the right password only", async () => {
    const user = await signup("login", "right-password");
    expect((await call("/api/auth/login", { body: { email: user.email, password: "right-password" } })).status).toBe(
      200
    );
    const wrong = await callJson("/api/auth/login", { body: { email: user.email, password: "wrong-password" } });
    expect(wrong).toMatchObject({ status: 401, body: { error: "invalid_credentials" } });
    const unknown = await callJson("/api/auth/login", { body: { email: uniqueEmail(), password: "whatever-pw" } });
    expect(unknown).toMatchObject({ status: 401, body: { error: "invalid_credentials" } });
  });

  it("locks an address after repeated failures, even for the right password", async () => {
    const user = await signup("lock", "right-password");
    for (let i = 0; i < LOGIN_FAILURE_LIMIT; i++) {
      await call("/api/auth/login", { body: { email: user.email, password: "wrong-password" } });
    }
    const locked = await callJson("/api/auth/login", { body: { email: user.email, password: "right-password" } });
    expect(locked).toMatchObject({ status: 429, body: { error: "too_many_attempts" } });
  });

  it("accepts a password hash migrated from Django (1,000,000 iterations)", async () => {
    const email = uniqueEmail("django");
    await sql(
      "INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, 'Django', ?, 0)",
      crypto.randomUUID(),
      email,
      DJANGO_1M
    );
    expect((await call("/api/auth/login", { body: { email, password: "correct horse battery" } })).status).toBe(200);
  });

  it("upgrades a weaker stored hash after a successful login", async () => {
    const email = uniqueEmail("rehash");
    await sql(
      "INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, 'Old', ?, 0)",
      crypto.randomUUID(),
      email,
      await hashPassword("old-but-valid", 10)
    );
    expect((await call("/api/auth/login", { body: { email, password: "old-but-valid" } })).status).toBe(200);
    const [row] = await sql("SELECT password_hash FROM users WHERE email = ?", email);
    expect(String(row!.password_hash)).toMatch(/^pbkdf2_sha256\$1000\$/);
  });

  it("asks for a reset when the stored hash cannot be checked", async () => {
    const email = uniqueEmail("argon");
    await sql(
      "INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, 'Argon', ?, 0)",
      crypto.randomUUID(),
      email,
      "argon2$argon2id$v=19$m=102400,t=2,p=8$abc$def"
    );
    const result = await callJson("/api/auth/login", { body: { email, password: "anything-at-all" } });
    expect(result).toMatchObject({ status: 409, body: { error: "password_reset_required" } });
  });

  it("refuses sign-up when it is disabled", async () => {
    const result = await authStub(env).signup({
      email: uniqueEmail(),
      password: "a-strong-password",
      allowSignup: false,
    });
    expect(result).toEqual({ ok: false, status: 403, code: "signup_disabled" });
  });
});

describe("sessions", () => {
  it("authenticates with the bearer token and with the cookie", async () => {
    const user = await signup();
    expect((await callJson("/api/auth/me", { token: user.token })).body).toMatchObject({ user: { id: user.id } });
    expect((await callJson("/api/auth/me", { cookie: `qq_session=${user.token}` })).status).toBe(200);
    expect((await call("/api/auth/me")).status).toBe(401);
    expect((await call("/api/auth/me", { token: `${user.token}x` })).status).toBe(401);
  });

  it("logout revokes the token server-side and clears the cookie", async () => {
    const user = await signup();
    const response = await call("/api/auth/logout", { method: "POST", token: user.token });
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("/api/auth/me", { token: user.token })).status).toBe(401);
  });

  it("changing the password needs the current one and signs out other sessions", async () => {
    const user = await signup("pw", "first-password");
    const other = await callJson<{ token: string }>("/api/auth/login", {
      body: { email: user.email, password: "first-password" },
    });
    const noCurrent = await callJson("/api/auth/password", { token: user.token, body: { newPassword: "second-pass" } });
    expect(noCurrent).toMatchObject({ status: 403, body: { error: "current_password_required" } });
    const changed = await call("/api/auth/password", {
      token: user.token,
      body: { currentPassword: "first-password", newPassword: "second-password" },
    });
    expect(changed.status).toBe(200);
    expect((await call("/api/auth/me", { token: user.token })).status).toBe(200);
    expect((await call("/api/auth/me", { token: other.body.token })).status).toBe(401);
    expect((await call("/api/auth/login", { body: { email: user.email, password: "second-password" } })).status).toBe(
      200
    );
  });
});

describe("magic links", () => {
  it("signs in an existing user once per link", async () => {
    const user = await signup("magic");
    expect((await call("/api/auth/magic-link", { body: { email: user.email } })).status).toBe(202);
    const token = await capturedMagicToken(user.email);
    const first = await callJson<{ user: { id: string } }>("/api/auth/magic-link/verify", { body: { token } });
    expect(first).toMatchObject({ status: 200, body: { user: { id: user.id } } });
    const again = await callJson("/api/auth/magic-link/verify", { body: { token } });
    expect(again).toMatchObject({ status: 400, body: { error: "invalid_or_expired_link" } });
  });

  it("creates the account on first use when sign-up is allowed", async () => {
    const email = uniqueEmail("new");
    await call("/api/auth/magic-link", { body: { email } });
    const result = await callJson<{ user: { email: string; hasPassword: boolean } }>("/api/auth/magic-link/verify", {
      body: { token: await capturedMagicToken(email) },
    });
    expect(result).toMatchObject({ status: 201, body: { user: { email, hasPassword: false } } });
  });

  it("stores only a hash of the token", async () => {
    const email = uniqueEmail("hash");
    await call("/api/auth/magic-link", { body: { email } });
    const token = await capturedMagicToken(email);
    const rows = await sql("SELECT token_hash FROM magic_links WHERE email = ?", email);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(String(rows[0]!.token_hash)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects expired links", async () => {
    const email = uniqueEmail("expired");
    await call("/api/auth/magic-link", { body: { email } });
    const token = await capturedMagicToken(email);
    await sql("UPDATE magic_links SET expires_at = 0 WHERE email = ?", email);
    expect((await call("/api/auth/magic-link/verify", { body: { token } })).status).toBe(400);
  });

  it("does not reveal or create accounts when sign-up is disabled", async () => {
    const email = uniqueEmail("nobody");
    const result = await authStub(env).requestMagicLink({
      email,
      appOrigin: "http://localhost:8787",
      allowSignup: false,
    });
    expect(result).toEqual({ ok: true, value: null });
    expect(await authStub(env).capturedMail(email)).toEqual([]);
  });

  it("rate-limits requests per address", async () => {
    const email = uniqueEmail("flood");
    for (let i = 0; i < MAGIC_LINK_LIMIT; i++) {
      expect((await call("/api/auth/magic-link", { body: { email } })).status).toBe(202);
    }
    expect((await call("/api/auth/magic-link", { body: { email } })).status).toBe(429);
  });

  it("a fresh magic-link session may set a password without the old one (account recovery)", async () => {
    const user = await signup("recover", "forgotten-password");
    await call("/api/auth/magic-link", { body: { email: user.email } });
    const { body } = await callJson<{ token: string }>("/api/auth/magic-link/verify", {
      body: { token: await capturedMagicToken(user.email) },
    });
    expect(
      (await call("/api/auth/password", { token: body.token, body: { newPassword: "brand-new-pass" } })).status
    ).toBe(200);
    expect((await call("/api/auth/login", { body: { email: user.email, password: "brand-new-pass" } })).status).toBe(
      200
    );
  });

  it("verification clears a password lock-out", async () => {
    const user = await signup("unlock", "right-password");
    for (let i = 0; i < LOGIN_FAILURE_LIMIT; i++) {
      await call("/api/auth/login", { body: { email: user.email, password: "wrong-password" } });
    }
    await call("/api/auth/magic-link", { body: { email: user.email } });
    await call("/api/auth/magic-link/verify", { body: { token: await capturedMagicToken(user.email) } });
    expect((await call("/api/auth/login", { body: { email: user.email, password: "right-password" } })).status).toBe(
      200
    );
  });
});

describe("request forgery protection", () => {
  it("rejects state-changing requests from another origin", async () => {
    const user = await signup();
    const result = await callJson("/api/workspaces", {
      cookie: `qq_session=${user.token}`,
      origin: "https://evil.example",
      body: { slug: "evil-workspace" },
    });
    expect(result).toMatchObject({ status: 403, body: { error: "bad_origin" } });
  });

  it("rejects cookie-authenticated writes without an Origin header", async () => {
    const user = await signup();
    const result = await callJson("/api/auth/logout", {
      method: "POST",
      cookie: `qq_session=${user.token}`,
      origin: null,
    });
    expect(result).toMatchObject({ status: 403, body: { error: "origin_required" } });
  });

  it("requires JSON bodies", async () => {
    const response = await call("/api/auth/login", { headers: { "content-type": "text/plain" }, method: "POST" });
    expect(response.status).toBe(415);
  });
});

describe("public endpoints", () => {
  it("publishes the source link and license (AGPL section 13)", async () => {
    const { body } = await callJson("/api/source");
    expect(body).toMatchObject({ license: "AGPL-3.0-only", source: env.SOURCE_URL });
  });

  it("sets no-store and nosniff on API responses", async () => {
    const response = await call("/api/health");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("answers unknown API routes with 404 and wrong methods with 405", async () => {
    expect((await call("/api/nope")).status).toBe(404);
    expect((await call("/api/health", { method: "DELETE" })).status).toBe(405);
  });
});
