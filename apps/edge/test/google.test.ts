// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// "Continue with Google" and sending app email through Gmail (auth/google.ts). Google itself is
// faked: the tests stand in for its token endpoint.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { googleSignupAllowed, idTokenPerson, rawEmail, safeNextPath } from "../src/auth/google";
import { createMailer } from "../src/auth/mailer";
import { messagePage } from "../src/auth/page";
import { authStub } from "../src/auth/stub";
import { call, callJson, signup, uniqueEmail, type TTestUser } from "./helpers";

const CLIENT = "test-client.apps.googleusercontent.com";
const now = () => Math.floor(Date.now() / 1000);

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
/** An ID token as Google's token endpoint returns it (the signature is not checked; see google.ts). */
const idToken = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "RS256" })}.${b64url({
    iss: "https://accounts.google.com",
    aud: CLIENT,
    exp: now() + 300,
    email_verified: true,
    ...claims,
  })}.signature`;

/** Google's token endpoint, answering with the given tokens. */
const fakeGoogle = (tokens: Record<string, unknown>) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input).startsWith("https://oauth2.googleapis.com/token")) return Response.json(tokens);
    return new Response("unexpected", { status: 500 });
  });

/** Starts a flow and returns the cookie and state Google would send back. */
const start = async (query = "", token?: string) => {
  const response = await call(`/api/auth/google/start${query}`, { redirect: "manual", ...(token ? { token } : {}) });
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  const state = new URL(response.headers.get("location") ?? "http://x").searchParams.get("state") ?? "";
  return { response, cookie, state };
};

const callback = (cookie: string, state: string, extra: Record<string, string> = {}) =>
  call(`/api/auth/google/callback?${new URLSearchParams({ state, code: "a-code", ...extra })}`, {
    redirect: "manual",
    headers: { cookie: extra.session ? `${cookie}; ${extra.session}` : cookie },
  });

afterEach(() => vi.restoreAllMocks());

describe("Google ID tokens and redirects", () => {
  it("accepts only an unexpired token for this client with a verified email", () => {
    expect(idTokenPerson(idToken({ email: "Ana@Example.com", name: "Ana" }), CLIENT, now())).toEqual({
      email: "ana@example.com",
      name: "Ana",
    });
    expect(idTokenPerson(idToken({ email: "a@example.com", aud: "another-client" }), CLIENT, now())).toBeNull();
    expect(idTokenPerson(idToken({ email: "a@example.com", iss: "https://evil.example" }), CLIENT, now())).toBeNull();
    expect(idTokenPerson(idToken({ email: "a@example.com", exp: now() - 1 }), CLIENT, now())).toBeNull();
    expect(idTokenPerson(idToken({ email: "a@example.com", email_verified: false }), CLIENT, now())).toBeNull();
    expect(idTokenPerson("not-a-token", CLIENT, now())).toBeNull();
  });

  it("lets Google create accounts when sign-up is open, or when only Google sign-up is", () => {
    expect(googleSignupAllowed({ ALLOW_SIGNUP: "1" })).toBe(true);
    expect(googleSignupAllowed({ ALLOW_SIGNUP: "0", ALLOW_GOOGLE_SIGNUP: "1" })).toBe(true);
    expect(googleSignupAllowed({ ALLOW_SIGNUP: "0", ALLOW_GOOGLE_SIGNUP: "0" })).toBe(false);
    expect(googleSignupAllowed({})).toBe(false);
  });

  it("returns only to a path on this site", () => {
    expect(safeNextPath("/acme/projects")).toBe("/acme/projects");
    expect(safeNextPath("//evil.example/x")).toBe("/");
    expect(safeNextPath("/\\evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
  });

  it("escapes the text of a message page", async () => {
    const page = await messagePage("<b>Title</b>", 'Say "hi" & <script>x</script>', 400).text();
    expect(page).not.toContain("<script>x</script>");
    expect(page).toContain("&lt;b&gt;Title&lt;/b&gt;");
  });

  it("keeps line breaks out of email headers", () => {
    const raw = rawEmail("me@gmail.com", "you@example.com\r\nBcc: x@example.com", "Hi\r\nBcc: y", "Body");
    const decoded = atob(raw.replaceAll("-", "+").replaceAll("_", "/"));
    expect(decoded).not.toMatch(/\r\nBcc:/);
    expect(decoded).toContain("Subject: =?UTF-8?B?");
  });
});

describe("Continue with Google", () => {
  it("tells the sign-in screen Google is available, and sends the browser to Google with a state cookie", async () => {
    expect((await callJson<{ googleEnabled: boolean }>("/api/auth/config")).body.googleEnabled).toBe(true);
    const { response, cookie, state } = await start("?next_path=/acme/projects");
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location")!);
    expect(location.origin).toBe("https://accounts.google.com");
    expect(location.searchParams.get("client_id")).toBe(CLIENT);
    expect(location.searchParams.get("scope")).toBe("openid email profile");
    expect(state.length).toBeGreaterThan(20);
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax/);
    expect(cookie).toContain(state);
  });

  it("signs in the account with Google's verified address, and returns to the page asked for", async () => {
    const existing = await signup("ana");
    fakeGoogle({ id_token: idToken({ email: existing.email.toUpperCase(), name: "Ana" }) });
    const { cookie, state } = await start("?next_path=/acme/projects");
    const response = await callback(cookie, state);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/acme/projects");
    const session = response.headers.getSetCookie().find((c) => c.startsWith("qq_session="))!;
    const me = await callJson<{ user: { id: string } }>("/api/auth/me", { cookie: session.split(";")[0] });
    expect(me.body.user.id).toBe(existing.id);
  });

  it("creates the account on first use when sign-up is allowed", async () => {
    const email = uniqueEmail("new");
    fakeGoogle({ id_token: idToken({ email, name: "New Person" }) });
    const { cookie, state } = await start();
    const response = await callback(cookie, state);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(response.headers.getSetCookie().some((c) => c.startsWith("qq_session="))).toBe(true);
  });

  it("refuses a reply whose state does not match the browser's cookie, or with no cookie at all", async () => {
    const fetchSpy = fakeGoogle({ id_token: idToken({ email: uniqueEmail() }) });
    const { cookie } = await start();
    const forged = await callback(cookie, "a-forged-state");
    expect(forged.status).toBe(400);
    // A branded page with a way back, not a bare error.
    expect(forged.headers.get("content-type")).toContain("text/html");
    const page = await forged.text();
    expect(page).toContain("Couldn't sign you in");
    expect(page).toContain('href="/"');
    expect((await callback("", "anything")).status).toBe(400);
    // Nothing was sent to Google for a forged reply.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses an address Google has not verified", async () => {
    fakeGoogle({ id_token: idToken({ email: uniqueEmail(), email_verified: false }) });
    const { cookie, state } = await start();
    const response = await callback(cookie, state);
    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie().some((c) => c.startsWith("qq_session="))).toBe(false);
  });
});

describe("Sending app email through Gmail", () => {
  const makeInstanceAdmin = (user: TTestUser) =>
    runInDurableObject(authStub(env), (_instance, state) => {
      state.storage.sql.exec("UPDATE users SET is_instance_admin = 1 WHERE id = ?", user.id);
    });

  it("lets only an instance admin connect a Gmail account, and keeps its token encrypted", async () => {
    const member = await signup("member");
    expect((await start("?purpose=gmail", member.token)).response.status).toBe(403);

    const admin = await signup("admin");
    await makeInstanceAdmin(admin);
    const { response, cookie, state } = await start("?purpose=gmail", admin.token);
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("scope")).toContain("gmail.send");
    expect(location.searchParams.get("access_type")).toBe("offline");

    fakeGoogle({ id_token: idToken({ email: "sender@gmail.com" }), refresh_token: "a-refresh-token" });
    const sessionCookie = `qq_session=${encodeURIComponent(admin.token)}`;
    const done = await callback(cookie, state, { session: sessionCookie });
    expect(done.status).toBe(302);
    expect(await authStub(env).gmailSenderEmail()).toBe("sender@gmail.com");
    const stored = await runInDurableObject(authStub(env), (_instance, s) =>
      s.storage.sql.exec("SELECT refresh_token FROM gmail_sender").one()
    );
    expect(String(stored.refresh_token)).not.toContain("a-refresh-token");
  });

  it("sends from the connected account through Gmail's API", async () => {
    const requests: { url: string; auth: string | null; raw: string }[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        auth: new Headers(init?.headers).get("authorization"),
        raw: String(JSON.parse(String(init?.body)).raw),
      });
      return new Response("{}");
    }) as typeof fetch;
    const mailer = createMailer(
      { MAIL_MODE: "gmail" },
      () => {},
      fetcher,
      async () => ({
        email: "sender@gmail.com",
        accessToken: "an-access-token",
      })
    );
    await mailer({ to: "you@example.com", subject: "Invite", text: "Join us" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(requests[0]!.auth).toBe("Bearer an-access-token");
    const decoded = atob(requests[0]!.raw.replaceAll("-", "+").replaceAll("_", "/"));
    expect(decoded).toContain("From: Friday <sender@gmail.com>");
    expect(decoded).toContain("To: you@example.com");

    // No account connected: the mailer refuses rather than sending nowhere.
    const unconnected = createMailer({ MAIL_MODE: "gmail" }, () => {}, fetcher);
    await expect(unconnected({ to: "you@example.com", subject: "x", text: "y" })).rejects.toThrow(/not configured/);
  });
});
