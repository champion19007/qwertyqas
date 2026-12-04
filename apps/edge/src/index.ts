// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
//
// Qwertyqas is free software: you can redistribute it and/or modify it under the terms of the
// GNU Affero General Public License version 3. It is based on Plane (https://plane.so),
// Copyright (c) 2023-present Plane Software, Inc. The source is published at SOURCE_URL.

// Request-routing Worker: authenticates, resolves the workspace, and hands off to Durable Objects.
// It does no password hashing and holds no state, so it stays inside the Workers Free CPU budget.

import {
  API_TOKEN_PREFIX,
  EMAIL_KINDS,
  type TApiToken,
  type TEmailPreferences,
  type TSession,
  type TUser,
  type TWorkspaceMode,
  WORKSPACE_MODES,
} from "./auth/auth-do";
import { authStub, workspaceStub } from "./auth/stub";
import { SessionCache } from "./auth/session-cache";
import {
  exchangeCode,
  googleAuthUrl,
  googleEnabled,
  googleSignupAllowed,
  idTokenPerson,
  OAUTH_COOKIE,
  OAUTH_COOKIE_SECONDS,
  oauthCookieValue,
  parseOauthCookie,
  safeNextPath,
  type TGoogleClient,
} from "./auth/google";
import {
  exchangeGitHubCode,
  GITHUB_OAUTH_COOKIE,
  githubAuthUrl,
  githubEnabled,
  githubPerson,
  type TGitHubClient,
} from "./auth/github";
import {
  authorizeUrl,
  discover,
  exchangeCode as exchangeOidcCode,
  idTokenPerson as oidcPerson,
  pkceChallenge,
  randomToken as oidcRandom,
  SSO_COOKIE,
  SSO_COOKIE_SECONDS,
} from "./auth/oidc";
import { messagePage } from "./auth/page";
import { seal, unseal } from "./seal";
import { randomToken, signSessionToken, verifySessionToken } from "./auth/tokens";
import type { Env } from "./env";
import {
  assertSameOrigin,
  errorResponse,
  getCookie,
  HttpError,
  json,
  normaliseEmail,
  normaliseSlug,
  readJson,
  SESSION_COOKIE,
  sessionCookie,
} from "./http";
import { defaultDeps, sendAlert } from "./ops/alerts";
import { authBackupKey, EXPORT_DAYS, exportKey, workspaceBackupKey } from "./ops/backup";
import { runRestoreTest } from "./ops/restore-test";
import { runScheduled } from "./ops/scheduled";
import {
  EDITOR_FOLDER,
  editorAssetKey,
  MAX_UPLOAD_BYTES,
  presignDownload,
  presignUpload,
  safeFileName,
  workspacePrefix,
} from "./r2";
/** A whole doc in base64 plus its html preview. */
const MAX_PAGE_SAVE_BYTES = 4 * 1024 * 1024;
import type { TResult } from "./sql";
import { MAX_HOOK_BYTES, sha256Hex, verifiedProviders, webhookSecret } from "./workspace/hooks";
import { isId } from "./workspace/sync/validate";
import { normalizeCommentFields, normalizeWorkItemFields } from "./workspace/rest";
import { handleMcpMessage, MAX_MCP_BATCH, type TMcpRequest } from "./mcp/handler";
import { USER_HEADER } from "./workspace/workspace-do";
import { PUBLIC_PAGE_HEADERS, renderBoard, renderDiscover, renderItem } from "./public-board";
import { APP_ONLY_AI_RULES, aiTextToSafeHtml, getConfiguredAiInfo, isAiAvailable, runAi, runAiJson } from "./ai";
import {
  AGENT_COMPACT_HARD_RATIO,
  AGENT_COMPACT_WARN_RATIO,
  AGENT_CONTEXT_LIMIT_TOKENS,
  APP_REFUSAL_MESSAGE,
  buildAiAgentPrompt,
  buildAutomationCustomizePrompt,
  buildCompactSummaryPrompt,
  compactAgentHistoryLocally,
  detectOffTopicOrInjection,
  estimateAgentContextTokens,
  isAppOnlyRequest,
  planAppCommandLocally,
  planAutomationRuleLocally,
  sanitizeAgentHistory,
  validateAiAgentPlanInput,
  validateAiAgentResponse,
  validateAutomationCustomizeResponse,
  validateAutomationRuleDraft,
} from "./ai-agent";
import {
  buildAutoTriagePrompt,
  buildCycleWrapUpPrompt,
  buildDraftWorkItemPrompt,
  buildParseFilterPrompt,
  buildSplitWorkItemPrompt,
  buildWeeklyRecapPrompt,
  validateAutoTriage,
  validateDraftWorkItem,
  validateParsedNlFilter,
  validateSplitTasks,
} from "./ai-features";

export { AuthDO } from "./auth/auth-do";
export { WorkspaceDO } from "./workspace/workspace-do";

const unwrap = <T>(result: TResult<T>): T => {
  if (!result.ok) throw new HttpError(result.status, result.code);
  return result.value;
};

const allowSignup = (env: Env) => env.ALLOW_SIGNUP === "1";

/** Set by Cloudflare on every request; clients cannot override it. Absent only in local tools. */
const clientIp = (request: Request) => request.headers.get("cf-connecting-ip") ?? "unknown";

/**
 * Joins the workspaces this person was invited to by email (auth/auth-do.ts invitations). Runs on
 * every sign-in; an invitation whose inviter is no longer an admin is dropped.
 */
const acceptInvitations = async (env: Env, user: TUser) => {
  for (const invitation of await authStub(env).takeInvitations(user.email)) {
    // oxlint-disable-next-line no-await-in-loop -- one workspace object at a time
    const result = await workspaceStub(env, invitation.workspaceId).addMember(
      invitation.invitedBy,
      { id: user.id, email: user.email, displayName: user.displayName, avatarUrl: user.avatarUrl },
      invitation.role
    );
    if (!result.ok && result.code !== "already_a_member") console.error("invitation not accepted", result.code);
  }
};

/** After any sign-in: pending invitations are joined and the session notes its browser. */
const afterSignIn = async (request: Request, env: Env, user: TUser, session: TSession) => {
  await acceptInvitations(env, user);
  await authStub(env).tagSession(session.id, request.headers.get("user-agent") ?? "");
};

const signedIn = async (request: Request, env: Env, result: { user: TUser; session: TSession }, status = 200) => {
  await afterSignIn(request, env, result.user, result.session);
  const token = await signSessionToken(
    { sid: result.session.id, uid: result.user.id, exp: result.session.expiresAt },
    env.SESSION_SECRET
  );
  const maxAge = result.session.expiresAt - Math.floor(Date.now() / 1000);
  return json(
    { user: result.user, token },
    { status, headers: { "set-cookie": sessionCookie(env.APP_ORIGIN, token, maxAge) } }
  );
};

// Most authenticated requests hit this instead of the global AuthDO. The 30s TTL bounds how long
// a revoked session (logout, password change) keeps working on an isolate that cached it.
const SESSION_CACHE_TTL_MS = 30_000;
const sessionCache = new SessionCache<{ user: TUser; session: TSession }>(SESSION_CACHE_TTL_MS, 10_000);

/**
 * Who is calling: a session from the cookie (browsers) or a bearer token (scripts, tests), or a
 * personal API token. API tokens get `session: null`; see authenticateSession.
 */
const authenticate = async (request: Request, env: Env): Promise<{ user: TUser; session: TSession | null }> => {
  const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (bearer?.startsWith(API_TOKEN_PREFIX)) {
    const user = await authStub(env).userForApiToken(bearer);
    if (!user) throw new HttpError(401, "unauthenticated");
    return { user, session: null };
  }
  const claims = await verifySessionToken(bearer ?? getCookie(request, SESSION_COOKIE), env.SESSION_SECRET);
  if (!claims) throw new HttpError(401, "unauthenticated");
  // Signature alone is not enough: the session may have been revoked (logout, password change).
  // The cache lets most requests skip the hop to the global AuthDO; session-cache.ts covers the lag.
  const cached = sessionCache.get(claims.sid);
  if (cached && cached.user.id === claims.uid) return cached;
  const current = await authStub(env).getSession(claims.sid);
  if (!current || current.user.id !== claims.uid) {
    sessionCache.delete(claims.sid);
    throw new HttpError(401, "unauthenticated");
  }
  sessionCache.set(claims.sid, current);
  return current;
};

/** A signed-in person, not an API token: for account changes, token management and secrets. */
const authenticateSession = async (request: Request, env: Env) => {
  const { user, session } = await authenticate(request, env);
  if (!session) throw new HttpError(403, "session_required");
  return { user, session };
};

const resolveWorkspace = async (env: Env, slugParam: string) => {
  const workspace = await authStub(env).resolveWorkspace(normaliseSlug(slugParam));
  if (!workspace) throw new HttpError(404, "workspace_not_found");
  return { workspace, stub: workspaceStub(env, workspace.id) };
};

type TRoute = (request: Request, env: Env, params: Record<string, string>, url: URL) => Promise<Response> | Response;

const routes: [method: string, pattern: URLPattern, handler: TRoute][] = [];
const route = (method: string, pathname: string, handler: TRoute) =>
  routes.push([method, new URLPattern({ pathname }), handler]);

// Public

route("GET", "/api/health", () => json({ ok: true }));

// Public: what the sign-in screen should offer.
route("GET", "/api/auth/config", (_request, env) =>
  json({ allowSignup: allowSignup(env), googleEnabled: googleEnabled(env), githubEnabled: githubEnabled(env) })
);

route("GET", "/api/source", (_request, env) =>
  json({
    name: "Qwertyqas",
    license: "AGPL-3.0-only",
    source: env.SOURCE_URL,
    upstream: { name: "Plane", url: "https://github.com/makeplane/plane", copyright: "Plane Software, Inc." },
  })
);

// Auth

route("POST", "/api/auth/signup", async (request, env) => {
  const body = await readJson<{ email?: unknown; password?: unknown; displayName?: unknown }>(request);
  const input: { email: string; password: string; allowSignup: boolean; clientIp: string; displayName?: string } = {
    email: normaliseEmail(body.email),
    password: typeof body.password === "string" ? body.password : "",
    allowSignup: allowSignup(env),
    clientIp: clientIp(request),
  };
  if (typeof body.displayName === "string") input.displayName = body.displayName;
  return signedIn(request, env, unwrap(await authStub(env).signup(input)), 201);
});

route("POST", "/api/auth/login", async (request, env) => {
  const body = await readJson<{ email?: unknown; password?: unknown }>(request);
  const password = typeof body.password === "string" ? body.password : "";
  if (!password) throw new HttpError(400, "password_required");
  return signedIn(
    request,
    env,
    unwrap(await authStub(env).login({ email: normaliseEmail(body.email), password, clientIp: clientIp(request) }))
  );
});

route("POST", "/api/auth/magic-link", async (request, env) => {
  const body = await readJson<{ email?: unknown }>(request);
  unwrap(
    await authStub(env).requestMagicLink({
      email: normaliseEmail(body.email),
      appOrigin: env.APP_ORIGIN,
      allowSignup: allowSignup(env),
      clientIp: clientIp(request),
    })
  );
  return json({ sent: true }, { status: 202 });
});

// POST only: mail scanners prefetch GET links, which would burn a single-use token.
route("POST", "/api/auth/magic-link/verify", async (request, env) => {
  const body = await readJson<{ token?: unknown }>(request);
  if (typeof body.token !== "string" || body.token.length < 20 || body.token.length > 100) {
    throw new HttpError(400, "invalid_or_expired_link");
  }
  const result = unwrap(await authStub(env).verifyMagicLink({ token: body.token, allowSignup: allowSignup(env) }));
  return signedIn(request, env, result, result.created ? 201 : 200);
});

// Google (auth/google.ts)

const googleClient = (env: Env): TGoogleClient => {
  if (!googleEnabled(env)) throw new HttpError(404, "google_not_configured");
  return { GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID!, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET! };
};

const oauthCookie = (env: Env, value: string, maxAge: number) =>
  `${OAUTH_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.APP_ORIGIN.startsWith("https://") ? "; Secure" : ""}`;

/** The end of a Google round trip that could not finish: a branded page, and the state cookie cleared. */
const googleProblem = (env: Env, message: string, status = 400) =>
  messagePage("Couldn't sign you in", message, status, { "set-cookie": oauthCookie(env, "", 0) });

// Starts "Continue with Google" (purpose=signin) or, for an instance admin, connecting the Gmail
// account app email is sent from (purpose=gmail).
route("GET", "/api/auth/google/start", async (request, env, _params, url) => {
  const client = googleClient(env);
  const purpose = url.searchParams.get("purpose") === "gmail" ? "gmail" : "signin";
  if (purpose === "gmail") await requireInstanceAdmin(request, env);
  const state = randomToken(24);
  const value = oauthCookieValue(state, purpose, safeNextPath(url.searchParams.get("next_path")));
  return new Response(null, {
    status: 302,
    headers: {
      location: googleAuthUrl(client, env.APP_ORIGIN, purpose, state),
      "set-cookie": oauthCookie(env, value, OAUTH_COOKIE_SECONDS),
    },
  });
});

route("GET", "/api/auth/google/callback", async (request, env, _params, url) => {
  const client = googleClient(env);
  const saved = parseOauthCookie(getCookie(request, OAUTH_COOKIE));
  if (!saved || url.searchParams.get("state") !== saved.state) {
    return googleProblem(env, "This Google sign-in expired or was started in another browser. Please start again.");
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return googleProblem(env, "Google sign-in was cancelled.");
  let person: ReturnType<typeof idTokenPerson>;
  let refreshToken: string | undefined;
  try {
    const tokens = await exchangeCode(client, env.APP_ORIGIN, code);
    person = idTokenPerson(tokens.id_token, client.GOOGLE_CLIENT_ID, Math.floor(Date.now() / 1000));
    refreshToken = tokens.refresh_token;
  } catch {
    return googleProblem(env, "Google could not confirm the sign-in. Please try again.", 502);
  }
  if (!person) return googleProblem(env, "Google did not confirm a verified email address for this account.");

  if (saved.purpose === "gmail") {
    const admin = await requireInstanceAdmin(request, env);
    if (!refreshToken) return googleProblem(env, "Google did not grant permission to send email. Please try again.");
    unwrap(await authStub(env).setGmailSender(admin.id, person.email, refreshToken));
    const headers = new Headers({ location: "/?gmail_connected=1" });
    headers.append("set-cookie", oauthCookie(env, "", 0));
    return new Response(null, { status: 302, headers });
  }

  const result = await authStub(env).signInWithGoogle({
    email: person.email,
    name: person.name,
    allowSignup: googleSignupAllowed(env),
    clientIp: clientIp(request),
  });
  if (!result.ok) {
    return googleProblem(
      env,
      result.code === "signup_disabled"
        ? "No account uses this Google address, and sign-ups are closed. Ask a workspace admin to let you in."
        : "Too many sign-ups from this network. Please try again later.",
      result.status
    );
  }
  const { user, session } = result.value;
  await afterSignIn(request, env, user, session);
  const token = await signSessionToken({ sid: session.id, uid: user.id, exp: session.expiresAt }, env.SESSION_SECRET);
  const headers = new Headers({ location: saved.next });
  headers.append("set-cookie", sessionCookie(env.APP_ORIGIN, token, session.expiresAt - Math.floor(Date.now() / 1000)));
  headers.append("set-cookie", oauthCookie(env, "", 0));
  return new Response(null, { status: 302, headers });
});

// GitHub (auth/github.ts)

const githubClient = (env: Env): TGitHubClient => {
  if (!githubEnabled(env)) throw new HttpError(404, "github_not_configured");
  return {
    GITHUB_OAUTH_CLIENT_ID: env.GITHUB_OAUTH_CLIENT_ID!,
    GITHUB_OAUTH_CLIENT_SECRET: env.GITHUB_OAUTH_CLIENT_SECRET!,
  };
};

const githubCookie = (env: Env, value: string, maxAge: number) =>
  `${GITHUB_OAUTH_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth/github; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.APP_ORIGIN.startsWith("https://") ? "; Secure" : ""}`;

const githubProblem = (env: Env, message: string, status = 400) =>
  messagePage("Couldn't sign you in", message, status, { "set-cookie": githubCookie(env, "", 0) });

route("GET", "/api/auth/github/start", async (_request, env, _params, url) => {
  const client = githubClient(env);
  const state = randomToken(24);
  // Same cookie format as Google's, with the only purpose GitHub has.
  const value = oauthCookieValue(state, "signin", safeNextPath(url.searchParams.get("next_path")));
  return new Response(null, {
    status: 302,
    headers: {
      location: githubAuthUrl(client, env.APP_ORIGIN, state),
      "set-cookie": githubCookie(env, value, OAUTH_COOKIE_SECONDS),
    },
  });
});

route("GET", "/api/auth/github/callback", async (request, env, _params, url) => {
  const client = githubClient(env);
  const saved = parseOauthCookie(getCookie(request, GITHUB_OAUTH_COOKIE));
  if (!saved || url.searchParams.get("state") !== saved.state) {
    return githubProblem(env, "This GitHub sign-in expired or was started in another browser. Please start again.");
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return githubProblem(env, "GitHub sign-in was cancelled.");
  let person: Awaited<ReturnType<typeof githubPerson>>;
  try {
    person = await githubPerson(await exchangeGitHubCode(client, env.APP_ORIGIN, code));
  } catch {
    return githubProblem(env, "GitHub could not confirm the sign-in. Please try again.", 502);
  }
  if (!person) {
    return githubProblem(
      env,
      "Your GitHub account has no verified primary email. Verify one on GitHub, then try again."
    );
  }
  const result = await authStub(env).signInWithGitHub({
    email: person.email,
    name: person.name,
    allowSignup: allowSignup(env),
    clientIp: clientIp(request),
  });
  if (!result.ok) {
    const message =
      result.code === "signup_disabled"
        ? "No account uses this GitHub email, and sign-ups are closed. Ask a workspace admin to let you in."
        : result.code === "sso_required"
          ? "Your company signs in with single sign-on. Use 'Log in with SSO' instead."
          : "Too many sign-ups from this network. Please try again later.";
    return githubProblem(env, message, result.status);
  }
  const { user, session } = result.value;
  await afterSignIn(request, env, user, session);
  const token = await signSessionToken({ sid: session.id, uid: user.id, exp: session.expiresAt }, env.SESSION_SECRET);
  const headers = new Headers({ location: saved.next });
  headers.append("set-cookie", sessionCookie(env.APP_ORIGIN, token, session.expiresAt - Math.floor(Date.now() / 1000)));
  headers.append("set-cookie", githubCookie(env, "", 0));
  return new Response(null, { status: 302, headers });
});

// Sessions (Profile > Security)

route("GET", "/api/auth/sessions", async (request, env) => {
  const { user, session } = await authenticateSession(request, env);
  return json({ sessions: await authStub(env).listSessions(user.id, session.id) });
});

route("POST", "/api/auth/sessions/revoke-others", async (request, env) => {
  const { user, session } = await authenticateSession(request, env);
  await authStub(env).revokeOtherSessions(user.id, session.id);
  return new Response(null, { status: 204 });
});

route("DELETE", "/api/auth/sessions/:sessionId", async (request, env, params) => {
  const { user } = await authenticateSession(request, env);
  unwrap(await authStub(env).revokeSession(user.id, params.sessionId ?? ""));
  return new Response(null, { status: 204 });
});

route("GET", "/api/auth/me", async (request, env) => {
  const { user } = await authenticate(request, env);
  return json({ user });
});

route("POST", "/api/auth/password", async (request, env) => {
  const { session } = await authenticateSession(request, env);
  const body = await readJson<{ currentPassword?: unknown; newPassword?: unknown }>(request);
  const input: { sessionId: string; newPassword: string; currentPassword?: string } = {
    sessionId: session.id,
    newPassword: typeof body.newPassword === "string" ? body.newPassword : "",
  };
  if (typeof body.currentPassword === "string") input.currentPassword = body.currentPassword;
  unwrap(await authStub(env).setPassword(input));
  return json({ ok: true });
});

route("GET", "/api/auth/email-preferences", async (request, env) => {
  const { user } = await authenticate(request, env);
  return json(await authStub(env).emailPreferences(user.id));
});

route("PATCH", "/api/auth/email-preferences", async (request, env) => {
  const { user } = await authenticate(request, env);
  const body = await readJson<Record<string, unknown>>(request);
  const changes = Object.fromEntries(
    EMAIL_KINDS.filter((kind) => typeof body[kind] === "boolean").map((kind) => [kind, body[kind]])
  ) as Partial<TEmailPreferences>;
  return json(await authStub(env).setEmailPreferences(user.id, changes));
});

route("POST", "/api/auth/logout", async (request, env) => {
  try {
    const { session } = await authenticateSession(request, env);
    await authStub(env).logout(session.id);
    sessionCache.delete(session.id); // best-effort on this isolate; others clear at the TTL
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
  return json({ ok: true }, { headers: { "set-cookie": sessionCookie(env.APP_ORIGIN, "", 0) } });
});

// Personal API tokens
// Plane's paths and field names, so its settings screen calls these directly. A token works
// like its owner's session on the API above and below, except for the session-only routes.

const isoOrNull = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());

const toPlaneToken = (token: TApiToken) => ({
  id: token.id,
  label: token.label,
  description: token.description,
  created_at: new Date(token.createdAt * 1000).toISOString(),
  updated_at: new Date(token.createdAt * 1000).toISOString(),
  expired_at: isoOrNull(token.expiresAt),
  last_used: isoOrNull(token.lastUsedAt),
  is_active: token.expiresAt === null || token.expiresAt > Date.now() / 1000,
  user: token.userId,
  created_by: token.userId,
  updated_by: token.userId,
  user_type: 0,
  workspace: "",
});

route("GET", "/api/users/api-tokens{/}?", async (request, env) => {
  const { user } = await authenticateSession(request, env);
  return json((await authStub(env).listApiTokens(user.id)).map(toPlaneToken));
});

route("POST", "/api/users/api-tokens{/}?", async (request, env) => {
  const { user } = await authenticateSession(request, env);
  const body = await readJson<{ label?: unknown; description?: unknown; expired_at?: unknown }>(request);
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 255) : "";
  if (!label) throw new HttpError(400, "label_required");
  let expiresAt: number | null = null;
  if (body.expired_at !== null && body.expired_at !== undefined) {
    const ms = typeof body.expired_at === "string" ? Date.parse(body.expired_at) : Number.NaN;
    if (Number.isNaN(ms)) throw new HttpError(400, "invalid_expiry");
    expiresAt = Math.floor(ms / 1000);
  }
  const description = typeof body.description === "string" ? body.description.slice(0, 2000) : "";
  const created = unwrap(await authStub(env).createApiToken(user.id, { label, description, expiresAt }));
  return json({ ...toPlaneToken(created), token: created.token }, { status: 201 });
});

route("DELETE", "/api/users/api-tokens/:id{/}?", async (request, env, params) => {
  const { user } = await authenticateSession(request, env);
  if (!(await authStub(env).deleteApiToken(user.id, params.id!))) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
});

// Personal data and name

// One person's own things (quick links, stickies, drafts, recents), stored per key as JSON text.
route("GET", "/api/users/me/data/:key", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  return json({ value: await authStub(env).getUserData(user.id, decodeURIComponent(params.key!)) });
});

route("PUT", "/api/users/me/data/:key", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { value } = await readJson<{ value?: unknown }>(request);
  if (typeof value !== "string") throw new HttpError(400, "value_required");
  // The browser encodes the key (":" arrives as %3A); the path keeps it encoded.
  unwrap(await authStub(env).setUserData(user.id, decodeURIComponent(params.key!), value));
  return new Response(null, { status: 204 });
});

route("PATCH", "/api/users/me/name", async (request, env) => {
  const { user, session } = await authenticate(request, env);
  const { displayName } = await readJson<{ displayName?: unknown }>(request);
  const result = unwrap(await authStub(env).renameUser(user.id, typeof displayName === "string" ? displayName : ""));
  // The cached session holds the old name; best-effort on this isolate, others clear at the TTL.
  if (session) sessionCache.delete(session.id);
  // Every workspace shows the new name in its member list.
  await Promise.all(
    result.workspaceIds.map((id) => workspaceStub(env, id).renameMember(user.id, result.user.displayName))
  );
  return json({ user: result.user });
});

/**
 * Deletes the signed-in person's account (Settings > Account > Deactivate). Refused while they are
 * the only admin of a workspace, which is named so they can hand it over or delete it first.
 */
route("DELETE", "/api/users/me", async (request, env) => {
  const { user, session } = await authenticateSession(request, env);
  const workspaces = await authStub(env).listWorkspaces(user.id);
  const sole = await Promise.all(workspaces.map((w) => workspaceStub(env, w.id).isSoleAdmin(user.id)));
  const blocking = workspaces.filter((_w, index) => sole[index]).map((w) => w.name);
  if (blocking.length > 0) return json({ error: "sole_admin", workspaces: blocking }, { status: 409 });
  for (const workspace of workspaces)
    // oxlint-disable-next-line no-await-in-loop -- one workspace object at a time
    unwrap(await workspaceStub(env, workspace.id).leave(user.id));
  const prefix = `users/${user.id}/`;
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- pagination needs the cursor from the previous page
    const page = await env.FILES.list(cursor ? { prefix, cursor } : { prefix });
    // oxlint-disable-next-line no-await-in-loop
    if (page.objects.length > 0) await env.FILES.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  await authStub(env).deleteUser(user.id);
  sessionCache.delete(session.id);
  return new Response(null, { status: 204, headers: { "set-cookie": sessionCookie(env.APP_ORIGIN, "", 0) } });
});

// Profile pictures and covers

const IMAGE_KINDS = new Set(["avatar", "cover"]);
const IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Stores an image for the signed-in person; it shows once the profile is saved with its address. */
route("PUT", "/api/users/me/images", async (request, env, _params, url) => {
  const { user } = await authenticate(request, env);
  const kind = url.searchParams.get("kind") ?? "";
  if (!IMAGE_KINDS.has(kind)) throw new HttpError(400, "invalid_kind");
  const contentType = request.headers.get("content-type") ?? "";
  if (!IMAGE_TYPES.test(contentType)) throw new HttpError(415, "image_required");
  const size = Number(request.headers.get("content-length"));
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(411, "length_required");
  if (size > MAX_IMAGE_BYTES) throw new HttpError(413, "file_too_large");
  // Refused near R2's free amounts, so storage never bills.
  if (!(await authStub(env).reserveR2Write(size, "upload"))) throw new HttpError(507, "storage_full");
  const path = `${user.id}/${kind}/${crypto.randomUUID()}`;
  await env.FILES.put(`users/${path}`, request.body, { httpMetadata: { contentType } });
  return json({ url: `/api/users/images/${path}` }, { status: 201 });
});

/** Profile images, for anyone signed in (teammates see each other's pictures). */
route("GET", "/api/users/images/:userId/:kind/:file", async (request, env, params) => {
  await authenticate(request, env);
  if (!isId(params.userId) || !IMAGE_KINDS.has(params.kind!) || !isId(params.file))
    throw new HttpError(404, "not_found");
  const file = await env.FILES.get(`users/${params.userId}/${params.kind}/${params.file}`);
  if (!file || !IMAGE_TYPES.test(file.httpMetadata?.contentType ?? "")) throw new HttpError(404, "not_found");
  return new Response(file.body, {
    headers: {
      "content-type": file.httpMetadata!.contentType!,
      // The address changes with every upload, so a long private cache is safe.
      "cache-control": "private, max-age=604800, immutable",
      "x-content-type-options": "nosniff",
    },
  });
});

/** Sets or clears the picture and cover ("" clears); member lists everywhere follow. */
route("PATCH", "/api/users/me/images", async (request, env) => {
  const { user, session } = await authenticate(request, env);
  const body = await readJson<{ avatarUrl?: unknown; coverUrl?: unknown }>(request);
  const images: { avatarUrl?: string; coverUrl?: string } = {};
  if (typeof body.avatarUrl === "string") images.avatarUrl = body.avatarUrl;
  if (typeof body.coverUrl === "string") images.coverUrl = body.coverUrl;
  const result = unwrap(await authStub(env).setUserImages(user.id, images));
  if (session) sessionCache.delete(session.id);
  if (images.avatarUrl !== undefined)
    await Promise.all(
      result.workspaceIds.map((id) => workspaceStub(env, id).setMemberAvatar(user.id, result.user.avatarUrl))
    );
  // Replaced images are no longer shown anywhere.
  const keys = result.replaced.map((old) => `users/${old.slice("/api/users/images/".length)}`);
  if (keys.length > 0) await env.FILES.delete(keys);
  return json({ user: result.user });
});

// Email invitations

const requireWorkspaceAdmin = async (request: Request, env: Env, slug: string) => {
  const { user } = await authenticate(request, env);
  const { workspace, stub } = await resolveWorkspace(env, slug);
  const role = await stub.roleFor(user.id);
  if (role === null) throw new HttpError(403, "not_a_member");
  if (role !== 20) throw new HttpError(403, "admin_required");
  return { user, workspace, stub };
};

// Workspace labels

route("GET", "/api/workspaces/:slug/labels/everywhere", async (request, env, params) => {
  const { user, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json(unwrap(await stub.workspaceLabels(user.id)));
});

route("POST", "/api/workspaces/:slug/labels/everywhere", async (request, env, params) => {
  const { user, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.addLabelEverywhere(user.id, input)));
});

// Insights

route("GET", "/api/workspaces/:slug/insights", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const project = new URL(request.url).searchParams.get("project");
  if (project && !isId(project)) throw new HttpError(404, "not_found");
  return json(unwrap(await stub.insights(user.id, project || null)));
});

// Inbound webhooks

const INBOUND = "/api/workspaces/:slug/projects/:projectId/inbound";

route("GET", INBOUND, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  return json(unwrap(await stub.inboundHook(user.id, params.projectId)));
});

route("POST", INBOUND, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const { token } = unwrap(await stub.createInboundHook(user.id, params.projectId));
  const origin = new URL(env.APP_ORIGIN).origin;
  return json({ url: `${origin}/api/inbound/${workspace.id}/${params.projectId}/${token}` }, { status: 201 });
});

route("DELETE", INBOUND, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  unwrap(await stub.deleteInboundHook(user.id, params.projectId));
  return new Response(null, { status: 204 });
});

/** The secret address itself: no sign-in, no Origin (called by Zapier, Make, Sentry, forms...). */
route("POST", "/api/inbound/:workspaceId/:projectId/:token", async (request, env, params) => {
  if (!isId(params.workspaceId) || !isId(params.projectId) || !/^[0-9a-f]{48}$/.test(params.token ?? "")) {
    throw new HttpError(404, "not_found");
  }
  const input = await readJson<Record<string, unknown>>(request).catch(() => ({}) as Record<string, unknown>);
  const result = unwrap(
    await workspaceStub(env, params.workspaceId!).receiveInbound(params.projectId!, params.token!, input)
  );
  return json(result, { status: 201 });
});

// Work item templates

const TEMPLATES = "/api/workspaces/:slug/projects/:projectId/templates";

route("GET", TEMPLATES, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  return json({ templates: unwrap(await stub.listTemplates(user.id, params.projectId)) });
});

route("POST", TEMPLATES, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveTemplate(user.id, params.projectId, null, input)), { status: 201 });
});

route("PATCH", `${TEMPLATES}/:templateId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveTemplate(user.id, params.projectId, params.templateId ?? "", input)));
});

route("DELETE", `${TEMPLATES}/:templateId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  unwrap(await stub.deleteTemplate(user.id, params.projectId, params.templateId ?? ""));
  return new Response(null, { status: 204 });
});

// Audit log

route("GET", "/api/workspaces/:slug/audit-log", async (request, env, params) => {
  const { user, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const query = new URL(request.url).searchParams;
  const before = Number(query.get("before"));
  const filter = {
    actor: query.get("actor") ?? "",
    entity: query.get("entity") ?? "",
    project: query.get("project") ?? "",
  };
  return json(unwrap(await stub.auditLog(user.id, Number.isInteger(before) && before > 0 ? before : null, filter)));
});

route("GET", "/api/workspaces/:slug/security-events", async (request, env, params) => {
  const { user, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json(unwrap(await stub.securityEvents(user.id)));
});

// Initiatives and roadmap

const INITIATIVES = "/api/workspaces/:slug/initiatives";

/** Initiatives and every module the caller can see (the roadmap draws both). */
route("GET", INITIATIVES, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.listInitiatives(user.id)));
});

route("POST", INITIATIVES, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveInitiative(user.id, null, input)), { status: 201 });
});

route("PATCH", `${INITIATIVES}/:initiativeId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveInitiative(user.id, params.initiativeId ?? "", input)));
});

route("GET", `${INITIATIVES}/:initiativeId/updates`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json({ updates: unwrap(await stub.initiativeUpdates(user.id, params.initiativeId ?? "")) });
});

route("POST", `${INITIATIVES}/:initiativeId/updates`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.postInitiativeUpdate(user.id, params.initiativeId ?? "", input)), { status: 201 });
});

route("POST", `${INITIATIVES}/:initiativeId/milestones`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveMilestone(user.id, params.initiativeId ?? "", null, input)), { status: 201 });
});

route("PATCH", `${INITIATIVES}/:initiativeId/milestones/:milestoneId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.saveMilestone(user.id, params.initiativeId ?? "", params.milestoneId ?? "", input)));
});

route("DELETE", `${INITIATIVES}/:initiativeId/milestones/:milestoneId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.deleteMilestone(user.id, params.initiativeId ?? "", params.milestoneId ?? ""));
  return new Response(null, { status: 204 });
});

route("DELETE", `${INITIATIVES}/:initiativeId`, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.deleteInitiative(user.id, params.initiativeId ?? ""));
  return new Response(null, { status: 204 });
});

// Single sign-on (OpenID Connect)

const SSO = "/api/workspaces/:slug/sso";

route("GET", SSO, async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  const origin = new URL(env.APP_ORIGIN).origin;
  return json({
    ...(await authStub(env).ssoConnection(workspace.id)),
    redirect_uri: `${origin}/api/auth/sso/callback`,
  });
});

route("PUT", SSO, async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const input = await readJson<Record<string, unknown>>(request);
  unwrap(await authStub(env).setSsoConnection(workspace.id, user.id, input));
  const secret = typeof input.client_secret === "string" && input.client_secret.trim() ? ", new client secret" : "";
  const required = input.enforced === true ? "required" : "optional";
  await stub.recordSecurityEvent(user.id, "Saved single sign-on", `${String(input.issuer)}, ${required}${secret}`);
  return new Response(null, { status: 204 });
});

route("DELETE", SSO, async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  await authStub(env).deleteSsoConnection(workspace.id);
  await stub.recordSecurityEvent(user.id, "Turned single sign-on off");
  return new Response(null, { status: 204 });
});

const ssoCookie = (env: Env, value: string, maxAge: number) =>
  `${SSO_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth/sso; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${env.APP_ORIGIN.startsWith("https://") ? "; Secure" : ""}`;

const ssoProblem = (env: Env, message: string, status = 400) =>
  messagePage("Couldn't sign you in", message, status, { "set-cookie": ssoCookie(env, "", 0) });

/** Starts SSO for an address: its workspace's provider, a sealed state cookie, and where to go. */
route("POST", "/api/auth/sso/start", async (request, env) => {
  const { email } = await readJson<{ email?: unknown }>(request);
  const address = normaliseEmail(email);
  const connection = await authStub(env).ssoForEmail(address);
  if (!connection) throw new HttpError(404, "sso_not_configured");
  let provider: Awaited<ReturnType<typeof discover>>;
  try {
    provider = await discover(connection.issuer);
  } catch {
    throw new HttpError(502, "sso_provider_unreachable");
  }
  const state = oidcRandom();
  const nonce = oidcRandom();
  const verifier = oidcRandom(48);
  const flow = JSON.stringify({ state, nonce, verifier, workspaceId: connection.workspaceId });
  const sealed = await seal(env.SESSION_SECRET, "sso-flow:v1", "sso", flow);
  const origin = new URL(env.APP_ORIGIN).origin;
  const url = authorizeUrl(provider, {
    clientId: connection.clientId,
    redirectUri: `${origin}/api/auth/sso/callback`,
    state,
    nonce,
    challenge: await pkceChallenge(verifier),
    loginHint: address,
  });
  return json({ url }, { headers: { "set-cookie": ssoCookie(env, sealed, SSO_COOKIE_SECONDS) } });
});

/** The provider's answer: check everything, sign the person in, put them in the workspace. */
route("GET", "/api/auth/sso/callback", async (request, env, _params, url) => {
  let flow: { state: string; nonce: string; verifier: string; workspaceId: string };
  try {
    const cookie = getCookie(request, SSO_COOKIE);
    if (!cookie) throw new Error("no cookie");
    flow = JSON.parse(await unseal(env.SESSION_SECRET, "sso-flow:v1", "sso", cookie)) as typeof flow;
  } catch {
    return ssoProblem(env, "This sign-in expired or was started in another browser. Please start again.");
  }
  if (url.searchParams.get("state") !== flow.state) {
    return ssoProblem(env, "This sign-in expired or was started in another browser. Please start again.");
  }
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code)
    return ssoProblem(env, "The sign-in was cancelled at your company's login page.");
  const connection = await authStub(env).ssoConnection(flow.workspaceId);
  const secret = await authStub(env).ssoClientSecret(flow.workspaceId);
  if (!connection.configured || !secret)
    return ssoProblem(env, "Single sign-on is no longer set up for this workspace.");
  const origin = new URL(env.APP_ORIGIN).origin;
  let person: ReturnType<typeof oidcPerson>;
  try {
    const provider = await discover(connection.issuer);
    const tokens = await exchangeOidcCode(provider, {
      clientId: connection.client_id,
      clientSecret: secret,
      code,
      redirectUri: `${origin}/api/auth/sso/callback`,
      verifier: flow.verifier,
    });
    person = oidcPerson(tokens.id_token, {
      issuer: connection.issuer,
      clientId: connection.client_id,
      nonce: flow.nonce,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
  } catch {
    return ssoProblem(env, "Your company's login could not confirm the sign-in. Please try again.", 502);
  }
  if ("error" in person)
    return ssoProblem(env, `Your company's login answered in a way we cannot accept (${person.error}).`);
  const result = await authStub(env).signInWithSso({ workspaceId: flow.workspaceId, ...person });
  if (!result.ok) return ssoProblem(env, "Your address is not at one of this workspace's approved domains.", 403);
  const { user, session } = result.value;
  await afterSignIn(request, env, user, session);
  const joined = await workspaceStub(env, flow.workspaceId).joinByDomain({
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  });
  if (!joined.ok && joined.code !== "already_a_member") console.error("sso join failed", joined.code);
  const slug = (await authStub(env).listWorkspaces(user.id)).find((w) => w.id === flow.workspaceId)?.slug ?? "";
  const token = await signSessionToken({ sid: session.id, uid: user.id, exp: session.expiresAt }, env.SESSION_SECRET);
  const headers = new Headers({ location: `${origin}/${slug}` });
  headers.append("set-cookie", sessionCookie(env.APP_ORIGIN, token, session.expiresAt - Math.floor(Date.now() / 1000)));
  headers.append("set-cookie", ssoCookie(env, "", 0));
  return new Response(null, { status: 302, headers });
});

// SCIM 2.0 (user provisioning)

const SCIM_TOKEN = "/api/workspaces/:slug/scim";

route("GET", SCIM_TOKEN, async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json({ enabled: await authStub(env).hasScimToken(workspace.id) });
});

route("POST", SCIM_TOKEN, async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const token = await authStub(env).createScimToken(workspace.id);
  await stub.recordSecurityEvent(user.id, "Made a new SCIM token");
  const origin = new URL(env.APP_ORIGIN).origin;
  return json({ url: `${origin}/api/scim/v2/${workspace.id}`, token }, { status: 201 });
});

route("DELETE", SCIM_TOKEN, async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  await authStub(env).deleteScimToken(workspace.id);
  await stub.recordSecurityEvent(user.id, "Turned SCIM off");
  return new Response(null, { status: 204 });
});

const SCIM_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const scimJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/scim+json" } });
const scimError = (status: number, detail: string) =>
  scimJson({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: String(status), detail }, status);

const scimUserView = (user: { id: string; email: string; displayName: string }, active: boolean) => ({
  schemas: [SCIM_USER],
  id: user.id,
  userName: user.email,
  displayName: user.displayName,
  name: { formatted: user.displayName },
  emails: [{ value: user.email, primary: true }],
  active,
  meta: { resourceType: "User" },
});

/** The directory's bearer token for this workspace, or a SCIM error response. */
const scimScope = async (request: Request, env: Env, workspaceId: string | undefined) => {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!isId(workspaceId) || !token || !(await authStub(env).checkScimToken(workspaceId!, token))) return null;
  return workspaceStub(env, workspaceId!);
};

const scimNameOf = (input: Record<string, unknown>) => {
  const name = (input.name ?? {}) as Record<string, unknown>;
  return String(
    input.displayName ?? name.formatted ?? [name.givenName, name.familyName].filter(Boolean).join(" ") ?? ""
  );
};

route("GET", "/api/scim/v2/:workspaceId/ServiceProviderConfig", async (request, env, params) => {
  if (!(await scimScope(request, env, params.workspaceId))) return scimError(401, "Invalid token");
  return scimJson({
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "Workspace SCIM token" }],
  });
});

route("GET", "/api/scim/v2/:workspaceId/Users", async (request, env, params, url) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const filter = /^userName eq "([^"]+)"$/i.exec(url.searchParams.get("filter") ?? "")?.[1]?.toLowerCase();
  const members = (await stub.scimMembers()).filter((member) => !filter || member.email.toLowerCase() === filter);
  const start = Math.max(1, Number(url.searchParams.get("startIndex")) || 1);
  const count = Math.min(200, Math.max(0, Number(url.searchParams.get("count") ?? 100)));
  const page = members.slice(start - 1, start - 1 + count);
  return scimJson({
    schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
    totalResults: members.length,
    startIndex: start,
    itemsPerPage: page.length,
    Resources: page.map((member) =>
      scimUserView({ id: member.user_id, email: member.email, displayName: member.display_name }, true)
    ),
  });
});

route("GET", "/api/scim/v2/:workspaceId/Users/:userId", async (request, env, params) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const member = (await stub.scimMembers()).find((row) => row.user_id === params.userId);
  if (member)
    return scimJson(scimUserView({ id: member.user_id, email: member.email, displayName: member.display_name }, true));
  const user = await authStub(env).userForScim(params.userId ?? "");
  return user ? scimJson(scimUserView(user, false)) : scimError(404, "User not found");
});

route("POST", "/api/scim/v2/:workspaceId/Users", async (request, env, params) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const input = await readJson<Record<string, unknown>>(request);
  const email = normaliseEmail(input.userName ?? (input.emails as { value?: string }[] | undefined)?.[0]?.value);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return scimError(400, "userName must be an email address");
  const user = await authStub(env).scimUser(email, scimNameOf(input));
  if (input.active === false) return scimJson(scimUserView(user, false), 201);
  const joined = await stub.joinByDomain({
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
  });
  if (!joined.ok && joined.code === "already_a_member") return scimError(409, "User already exists");
  await stub.recordSecurityEvent("scim", "Added a person", user.email);
  return scimJson(scimUserView(user, true), 201);
});

/** Activates or deactivates someone (PATCH and PUT both end here). */
const scimSetActive = async (env: Env, stub: ReturnType<typeof workspaceStub>, userId: string, active: boolean) => {
  const user = await authStub(env).userForScim(userId);
  if (!user) return scimError(404, "User not found");
  if (active) {
    await stub.joinByDomain({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
    });
    await stub.recordSecurityEvent("scim", "Activated a person", user.email);
  } else {
    const removed = await stub.removeMemberBySystem(user.id);
    if (!removed.ok) return scimError(409, "The workspace's last admin cannot be deactivated");
    await authStub(env).revokeAllSessions(user.id);
    await stub.recordSecurityEvent("scim", "Deactivated a person and ended their sessions", user.email);
  }
  return scimJson(scimUserView(user, active));
};

route("PATCH", "/api/scim/v2/:workspaceId/Users/:userId", async (request, env, params) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const input = await readJson<{ Operations?: { op?: string; path?: string; value?: unknown }[] }>(request);
  let active: boolean | undefined;
  for (const operation of input.Operations ?? []) {
    const value = operation.value;
    if (operation.path?.toLowerCase() === "active") active = value === true || value === "true" || value === "True";
    else if (value && typeof value === "object" && "active" in value) {
      const flag = (value as { active: unknown }).active;
      active = flag === true || flag === "true" || flag === "True";
    }
  }
  if (active === undefined) {
    const member = (await stub.scimMembers()).find((row) => row.user_id === params.userId);
    const user = await authStub(env).userForScim(params.userId ?? "");
    return user ? scimJson(scimUserView(user, !!member)) : scimError(404, "User not found");
  }
  return scimSetActive(env, stub, params.userId ?? "", active);
});

route("PUT", "/api/scim/v2/:workspaceId/Users/:userId", async (request, env, params) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const input = await readJson<Record<string, unknown>>(request);
  return scimSetActive(env, stub, params.userId ?? "", input.active !== false);
});

route("DELETE", "/api/scim/v2/:workspaceId/Users/:userId", async (request, env, params) => {
  const stub = await scimScope(request, env, params.workspaceId);
  if (!stub) return scimError(401, "Invalid token");
  const response = await scimSetActive(env, stub, params.userId ?? "", false);
  return response.status === 200 ? new Response(null, { status: 204 }) : response;
});

// Approved domains

route("GET", "/api/workspaces/:slug/domains", async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json({ domains: await authStub(env).workspaceDomains(workspace.id) });
});

route("PUT", "/api/workspaces/:slug/domains", async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const { domains } = await readJson<{ domains?: unknown }>(request);
  const saved = unwrap(await authStub(env).setWorkspaceDomains(workspace.id, domains));
  await stub.recordSecurityEvent(user.id, "Changed approved email domains", saved.join(", ") || "none");
  return json({ domains: saved });
});

/** A sign-in by email link or Google proved the address; a password alone did not. */
const provedEmail = (session: TSession | null) =>
  session?.method === "magic_link" || session?.method === "google" || session?.method === "sso";

route("GET", "/api/users/me/joinable-workspaces", async (request, env) => {
  const { user, session } = await authenticate(request, env);
  return json({ workspaces: await authStub(env).joinableWorkspaces(user.id), emailProved: provedEmail(session) });
});

route("POST", "/api/workspaces/:slug/join", async (request, env, params) => {
  const { user, session } = await authenticateSession(request, env);
  if (!provedEmail(session)) throw new HttpError(403, "email_not_proved");
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  if (!(await authStub(env).canJoinByDomain(user.id, workspace.id))) throw new HttpError(403, "domain_not_approved");
  unwrap(
    await stub.joinByDomain({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
    })
  );
  return json({ joined: true, slug: workspace.slug }, { status: 201 });
});

// Ownership transfer

const OWNERSHIP = "/api/workspaces/:slug/ownership";

/** Who owns the workspace, and the transfer waiting to be accepted, if any. */
route("GET", OWNERSHIP, async (request, env, params) => {
  const { user, workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  const auth = authStub(env);
  const listed = (await auth.listWorkspaces(user.id)).find((w) => w.id === workspace.id);
  return json({ ownerId: listed?.ownerId ?? null, pending: await auth.pendingOwnershipTransfer(workspace.id) });
});

/** The owner offers the workspace to another of its admins: { userId }. They accept by email. */
route("POST", OWNERSHIP, async (request, env, params) => {
  const { user, workspace, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const { userId } = await readJson<{ userId?: unknown }>(request);
  if (typeof userId !== "string" || (await stub.roleFor(userId)) !== 20) {
    throw new HttpError(400, "new_owner_must_be_admin");
  }
  const result = unwrap(
    await authStub(env).requestOwnershipTransfer({
      workspaceId: workspace.id,
      actorId: user.id,
      toUserId: userId,
      appOrigin: env.APP_ORIGIN,
    })
  );
  return json(result, { status: 201 });
});

route("DELETE", OWNERSHIP, async (request, env, params) => {
  const { user, workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  unwrap(await authStub(env).cancelOwnershipTransfer(workspace.id, user.id));
  return new Response(null, { status: 204 });
});

/** The emailed link's page (public/accept-ownership.html) posts here: { token }. */
route("POST", "/api/ownership/accept", async (request, env) => {
  const { user } = await authenticate(request, env);
  const { token } = await readJson<{ token?: unknown }>(request);
  if (typeof token !== "string" || token.length < 20 || token.length > 100) {
    throw new HttpError(400, "invalid_or_expired_link");
  }
  const accepted = unwrap(await authStub(env).acceptOwnershipTransfer(token, user.id));
  await workspaceStub(env, accepted.workspaceId).setOwner(user.id);
  return json(accepted);
});

/** Invites an address with no account yet; it joins the workspace when it signs up or signs in. */
route("POST", "/api/workspaces/:slug/invites", async (request, env, params) => {
  const { user, workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  const body = await readJson<{ email?: unknown; role?: unknown }>(request);
  const invitation = unwrap(
    await authStub(env).createInvitation({
      workspace,
      email: normaliseEmail(body.email),
      role: Number(body.role ?? 15),
      invitedBy: user.id,
      appOrigin: env.APP_ORIGIN,
    })
  );
  return json({ invitation }, { status: 201 });
});

route("GET", "/api/workspaces/:slug/invites", async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json({ invitations: await authStub(env).listInvitations(workspace.id) });
});

route("PATCH", "/api/workspaces/:slug/invites/:id", async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  const { role } = await readJson<{ role?: unknown }>(request);
  unwrap(await authStub(env).updateInvitationRole(workspace.id, params.id!, role));
  return new Response(null, { status: 204 });
});

route("DELETE", "/api/workspaces/:slug/invites/:id", async (request, env, params) => {
  const { workspace } = await requireWorkspaceAdmin(request, env, params.slug!);
  if (!(await authStub(env).deleteInvitation(workspace.id, params.id!))) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
});

// Description history

// A work item's earlier descriptions (workspace-do.ts descriptionVersions), for anyone who may see it.
route("GET", "/api/workspaces/:slug/work-items/:itemId/description-versions", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.itemId)) throw new HttpError(404, "not_found");
  return json({ versions: unwrap(await stub.descriptionVersions(user.id, params.itemId)) });
});

route(
  "GET",
  "/api/workspaces/:slug/work-items/:itemId/description-versions/:versionId",
  async (request, env, params) => {
    const { user } = await authenticate(request, env);
    const { stub } = await resolveWorkspace(env, params.slug!);
    if (!isId(params.itemId) || !isId(params.versionId)) throw new HttpError(404, "not_found");
    return json({ version: unwrap(await stub.descriptionVersion(user.id, params.itemId, params.versionId)) });
  }
);

// AI assistant & structured workflows

const AI_SYSTEM =
  `${APP_ONLY_AI_RULES}\n\n` +
  "You help people write and improve Qwertyqas project-management content: work items, descriptions, docs, and beginner guidance on Qwertyqas features. " +
  "Answer the request directly in plain text or simple Markdown. Be concise and practical. " +
  "Never invent facts about the person's project.";

const consumeAiQuota = async (env: Env, userId: string) => {
  if (!isAiAvailable(env)) throw new HttpError(503, "ai_unavailable");
  if (!(await authStub(env).allowAiCall(userId))) throw new HttpError(429, "ai_resting");
};

const resolveAiWorkspace = async (request: Request, env: Env, params: Record<string, string | undefined>) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return { user, stub };
};

route("GET", "/api/workspaces/:slug/ai/status", async (request, env, params) => {
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  unwrap(await stub.info(user.id));
  return json(getConfiguredAiInfo(env));
});

/** App-scoped AI Agent: turns commands into validated plans, clarifying options, or feature guides with thread memory & compaction. */
route("POST", "/api/workspaces/:slug/ai/agent", async (request, env, params) => {
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const body = await readJson<{
    command?: unknown;
    projectId?: unknown;
    apply?: unknown;
    plan?: unknown;
    history?: unknown;
    compactedSummary?: unknown;
    compact?: unknown;
    autoCompact?: unknown;
  }>(request);
  const projectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? isId(body.projectId.trim())
        ? body.projectId.trim()
        : (() => {
            throw new HttpError(404, "not_found");
          })()
      : undefined;

  let history = sanitizeAgentHistory(body.history);
  let compactedSummary = typeof body.compactedSummary === "string" ? body.compactedSummary.trim().slice(0, 2000) : "";

  const compactConversation = async () => {
    const keepTail = 2;
    const older = history.length > keepTail ? history.slice(0, -keepTail) : history;
    const keptHistory = history.length > keepTail ? history.slice(-keepTail) : [];
    if (older.length === 0) {
      return { compactedSummary, keptHistory: history, summarizedCount: 0 };
    }
    if (isAiAvailable(env)) {
      await consumeAiQuota(env, user.id);
      try {
        const promptSpec = buildCompactSummaryPrompt(older, compactedSummary || undefined);
        const summaryText = await runAi(env, promptSpec);
        const trimmedSummary = summaryText.trim().slice(0, 1500);
        if (trimmedSummary) {
          return { compactedSummary: trimmedSummary, keptHistory, summarizedCount: older.length };
        }
      } catch (error) {
        if (!(error instanceof HttpError && (error.code === "ai_unavailable" || error.code === "ai_provider_error"))) {
          throw error;
        }
      }
    }
    return compactAgentHistoryLocally(history, compactedSummary || undefined);
  };

  if (body.compact === true) {
    unwrap(await stub.info(user.id));
    const compacted = await compactConversation();
    const tokensUsed = estimateAgentContextTokens(compacted.keptHistory, compacted.compactedSummary);
    return json({
      compacted,
      contextUsage: {
        tokensUsed,
        tokenLimit: AGENT_CONTEXT_LIMIT_TOKENS,
        warnRatio: AGENT_COMPACT_WARN_RATIO,
      },
    });
  }

  if (body.plan && body.apply === true) {
    const ctx = unwrap(await stub.aiAgentContext(user.id, projectId));
    const validated = validateAiAgentPlanInput(ctx, body.plan);
    if (!validated) throw new HttpError(400, "invalid_agent_plan");
    const execution = unwrap(await stub.executeAiAgentPlan(user.id, validated));
    return json({ mode: "plan", plan: validated, execution });
  }

  const command = typeof body.command === "string" ? body.command.trim().slice(0, 2000) : "";
  if (!command) throw new HttpError(400, "command_required");

  const ctx = unwrap(await stub.aiAgentContext(user.id, projectId));
  if (!isAppOnlyRequest(command, ctx, history)) {
    return json({ mode: "refusal", summary: "Outside Qwertyqas scope", reply: APP_REFUSAL_MESSAGE });
  }

  let compactedResult: { compactedSummary: string; keptHistory: typeof history; summarizedCount: number } | undefined;
  const projectedTokens = estimateAgentContextTokens(
    [...history, { role: "user", content: command }],
    compactedSummary || undefined
  );
  if (projectedTokens >= Math.floor(AGENT_CONTEXT_LIMIT_TOKENS * AGENT_COMPACT_HARD_RATIO)) {
    if (body.autoCompact === true) {
      compactedResult = await compactConversation();
      compactedSummary = compactedResult.compactedSummary;
      history = compactedResult.keptHistory;
    } else {
      return json({
        mode: "compact_required",
        summary: "Context limit reached",
        reply:
          "This conversation reached its context limit. Compact older turns to keep going with full project memory.",
        tokensUsed: projectedTokens,
        tokenLimit: AGENT_CONTEXT_LIMIT_TOKENS,
      });
    }
  }

  let agentResponse;
  if (!isAiAvailable(env)) {
    agentResponse = planAppCommandLocally(ctx, command, history, compactedSummary || undefined);
  } else {
    await consumeAiQuota(env, user.id);
    try {
      agentResponse = await runAiJson(
        env,
        buildAiAgentPrompt(ctx, command, history, compactedSummary || undefined),
        (raw) => validateAiAgentResponse(ctx, raw)
      );
    } catch (error) {
      if (error instanceof HttpError && (error.code === "ai_unavailable" || error.code === "ai_provider_error")) {
        agentResponse = planAppCommandLocally(ctx, command, history, compactedSummary || undefined);
      } else {
        throw error;
      }
    }
  }

  const tokensAfter = estimateAgentContextTokens(
    [
      ...history,
      { role: "user", content: command },
      { role: "assistant", content: "summary" in agentResponse ? agentResponse.summary : "" },
    ],
    compactedSummary || undefined
  );
  const contextUsage = {
    tokensUsed: tokensAfter,
    tokenLimit: AGENT_CONTEXT_LIMIT_TOKENS,
    warnRatio: AGENT_COMPACT_WARN_RATIO,
  };

  if (agentResponse.mode === "plan" && body.apply === true) {
    const execution = unwrap(await stub.executeAiAgentPlan(user.id, agentResponse.plan));
    return json({
      ...agentResponse,
      execution,
      contextUsage,
      ...(compactedResult ? { compacted: compactedResult } : {}),
    });
  }
  return json({ ...agentResponse, contextUsage, ...(compactedResult ? { compacted: compactedResult } : {}) });
});

/** { prompt, context? } from a workspace member; answers { response }. */
route("POST", "/api/workspaces/:slug/ai", async (request, env, params) => {
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  unwrap(await stub.info(user.id));
  const body = await readJson<{ prompt?: unknown; context?: unknown }>(request);
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
  const context = typeof body.context === "string" ? body.context.trim().slice(0, 8000) : "";
  if (!prompt) throw new HttpError(400, "prompt_required");
  // Plainly off-topic or injected prompts are refused whether or not AI is set up. Otherwise say AI is
  // off before the softer app-topic check, so people learn why nothing will answer.
  if (detectOffTopicOrInjection(prompt)) return json({ response: APP_REFUSAL_MESSAGE });
  if (!isAiAvailable(env)) throw new HttpError(503, "ai_unavailable");
  if (!context && !isAppOnlyRequest(prompt)) return json({ response: APP_REFUSAL_MESSAGE });
  await consumeAiQuota(env, user.id);
  const response = await runAi(env, {
    system: AI_SYSTEM,
    prompt: context ? `${prompt}\n\nContent:\n${context}` : prompt,
    maxTokens: 600,
  });
  return json({ response });
});

/** "Describe it, get a work item": turns one sentence into validated work item fields. */
route("POST", "/api/workspaces/:slug/projects/:projectId/ai/draft-work-item", async (request, env, params) => {
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const ctx = unwrap(await stub.aiProjectContext(user.id, params.projectId));
  const body = await readJson<{ prompt?: unknown }>(request);
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 1500) : "";
  if (!prompt) throw new HttpError(400, "prompt_required");
  await consumeAiQuota(env, user.id);
  const draft = await runAiJson(env, buildDraftWorkItemPrompt(ctx, prompt), (raw) => validateDraftWorkItem(ctx, raw));
  return json({ draft });
});

/** Auto-triage an intake item: labels, priority and potential duplicate, checked before saving. */
route(
  "POST",
  "/api/workspaces/:slug/projects/:projectId/intake/:workItemId/auto-triage",
  async (request, env, params) => {
    if (!isId(params.projectId) || !isId(params.workItemId)) throw new HttpError(404, "not_found");
    const { user, stub } = await resolveAiWorkspace(request, env, params);
    const ctx = unwrap(await stub.aiIntakeContext(user.id, params.projectId, params.workItemId));
    await consumeAiQuota(env, user.id);
    const suggestion = await runAiJson(env, buildAutoTriagePrompt(ctx), (raw) => validateAutoTriage(ctx, raw));
    const applied = unwrap(await stub.applyAutoTriage(user.id, params.projectId, params.workItemId, suggestion, true));
    return json({ suggestion, applied });
  }
);

/** "Ask instead of filtering": natural-language query -> Plane rich_filters expression. */
route("POST", "/api/workspaces/:slug/projects/:projectId/ai/parse-filter", async (request, env, params) => {
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const ctx = unwrap(await stub.aiProjectContext(user.id, params.projectId));
  const body = await readJson<{ query?: unknown }>(request);
  const query = typeof body.query === "string" ? body.query.trim().slice(0, 500) : "";
  if (!query) throw new HttpError(400, "query_required");
  await consumeAiQuota(env, user.id);
  const parsed = await runAiJson(env, buildParseFilterPrompt(ctx, user.id, query), (raw) =>
    validateParsedNlFilter(ctx, user.id, raw)
  );
  return json(parsed);
});

/** "Break it down": splits a work item or epic into actionable sub-items (preview or create). */
route("POST", "/api/workspaces/:slug/projects/:projectId/work-items/:itemId/ai/split", async (request, env, params) => {
  if (!isId(params.projectId) || !isId(params.itemId)) throw new HttpError(404, "not_found");
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const body = await readJson<{ instruction?: unknown; apply?: unknown; tasks?: unknown }>(request);
  if (Array.isArray(body.tasks)) {
    const validated = validateSplitTasks({ tasks: body.tasks });
    if (!validated) throw new HttpError(400, "tasks_required");
    const created = unwrap(await stub.applySplitTasks(user.id, params.projectId, params.itemId, validated));
    return json({ created });
  }
  const ctx = unwrap(await stub.aiSplitContext(user.id, params.projectId, params.itemId));
  const instruction = typeof body.instruction === "string" ? body.instruction.trim().slice(0, 600) : undefined;
  await consumeAiQuota(env, user.id);
  const tasks = await runAiJson(env, buildSplitWorkItemPrompt(ctx, instruction), validateSplitTasks);
  if (body.apply === true) {
    const created = unwrap(await stub.applySplitTasks(user.id, params.projectId, params.itemId, tasks));
    return json({ tasks, created });
  }
  return json({ tasks });
});

/** Weekly project recap summary grounded in the last 7 days of project activity. */
route("POST", "/api/workspaces/:slug/projects/:projectId/ai/weekly-recap", async (request, env, params) => {
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const ctx = unwrap(await stub.aiWeeklyRecapContext(user.id, params.projectId));
  await consumeAiQuota(env, user.id);
  const markdown = await runAi(env, buildWeeklyRecapPrompt(ctx));
  return json({
    markdown,
    html: aiTextToSafeHtml(markdown),
    stats: ctx.stats,
    periodStart: ctx.periodStart,
    periodEnd: ctx.periodEnd,
  });
});

/** Cycle wrap-up summary grounded in cycle completion and carry-over items. */
route("POST", "/api/workspaces/:slug/projects/:projectId/cycles/:cycleId/ai/wrap-up", async (request, env, params) => {
  if (!isId(params.projectId) || !isId(params.cycleId)) throw new HttpError(404, "not_found");
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const ctx = unwrap(await stub.aiCycleWrapUpContext(user.id, params.projectId, params.cycleId));
  await consumeAiQuota(env, user.id);
  const markdown = await runAi(env, buildCycleWrapUpPrompt(ctx));
  return json({ markdown, html: aiTextToSafeHtml(markdown), stats: ctx.stats, cycle: ctx.cycle });
});

// Publishing

// Project > Publish (project or workspace admins): settings in Plane's shape, and the public,
// read-only page at /spaces/issues/<anchor> (public-board.ts).
const PUBLISH = "/api/workspaces/:slug/projects/:projectId/publish";

route("GET", PUBLISH, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  return json({ publish: unwrap(await stub.publishSettings(user.id, params.projectId)) });
});

route("POST", PUBLISH, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const input = await readJson<Record<string, unknown>>(request);
  return json({ publish: unwrap(await stub.publishProject(user.id, params.projectId, input)) }, { status: 201 });
});

/** Project settings > Email me a full export: built now, emailed as a link that works 7 days. */
route("POST", "/api/workspaces/:slug/projects/:projectId/export", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  return json(unwrap(await stub.exportProject(user.id, params.projectId)), { status: 202 });
});

/** The emailed link: the export as a .json download, for EXPORT_DAYS after it was made. */
route("GET", "/api/exports/:workspaceId/:token", async (_request, env, params) => {
  if (!isId(params.workspaceId) || !ANCHOR.test(params.token ?? "")) return notFoundPage();
  const object = await env.FILES.get(exportKey(params.workspaceId!, params.token!));
  if (!object || Date.now() - object.uploaded.getTime() > EXPORT_DAYS * 24 * 60 * 60 * 1000) return notFoundPage();
  return new Response(object.body, {
    encodeBody: "manual",
    headers: {
      "content-type": "application/json",
      "content-encoding": "gzip",
      "content-disposition": `attachment; filename="project-export-${object.uploaded.toISOString().slice(0, 10)}.json"`,
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
});

route("PATCH", PUBLISH, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const input = await readJson<Record<string, unknown>>(request);
  return json({ publish: unwrap(await stub.updatePublish(user.id, params.projectId, input)) });
});

route("DELETE", PUBLISH, async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.projectId)) throw new HttpError(404, "not_found");
  const { anchor } = unwrap(await stub.unpublishProject(user.id, params.projectId));
  // The page is cached for a minute; drop it now so the address stops working at once.
  await forgetPublicPages(env, anchor);
  return new Response(null, { status: 204 });
});

const notFoundPage = () =>
  new Response("This page is not published.", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" },
  });

const ANCHOR = /^[0-9a-f]{32}$/;

/** A public page from the edge cache, or made and cached for a minute. */
const cachedPage = async (request: Request, make: () => Promise<string | null>, cache = true) => {
  const cached = cache ? await caches.default.match(request) : undefined;
  if (cached) return cached;
  const html = await make();
  if (html === null) return notFoundPage();
  const response = new Response(html, { headers: PUBLIC_PAGE_HEADERS });
  if (cache) await caches.default.put(request, response.clone());
  return response;
};

/**
 * Drops a project's cached public pages (after a like or an unpublish) and Discover's.
 * ponytail: searched or sorted Discover pages (?q=, ?sort=) stay up to their minute; purge by tag if that matters.
 */
const forgetPublicPages = async (env: Env, anchor: string) => {
  const origin = new URL(env.APP_ORIGIN).origin;
  const page = `${origin}/spaces/issues/${anchor}`;
  await Promise.all([page, `${page}/`, `${origin}/spaces/discover`].map((url) => caches.default.delete(url)));
};

const boardOf = async (env: Env, anchor: string) => {
  const workspaceId = await authStub(env).resolveAnchor(anchor);
  return workspaceId ? { workspaceId, board: await workspaceStub(env, workspaceId).publicBoard(anchor) } : null;
};

/** A published project's public page: no sign-in. Cached for a minute at the edge. */
route("GET", "/spaces/issues/:anchor{/}?", async (request, env, params) => {
  if (!ANCHOR.test(params.anchor ?? "")) return notFoundPage();
  // A page right after a like or a message ("?notice=") shows fresh counts, so it is not cached.
  const notice = new URL(request.url).searchParams.get("notice") ?? "";
  return cachedPage(
    request,
    async () => {
      const found = await boardOf(env, params.anchor!);
      return found?.board ? renderBoard(found.board, await authStub(env).likesOf(params.anchor!), notice) : null;
    },
    notice === ""
  );
});

/** One work item of a published project: /spaces/issues/<anchor>/LCH-12. */
route("GET", "/spaces/issues/:anchor/:key", async (request, env, params) => {
  const sequence = Number(/^[A-Za-z0-9]+-(\d+)$/.exec(params.key ?? "")?.[1]);
  if (!ANCHOR.test(params.anchor ?? "") || !Number.isInteger(sequence)) return notFoundPage();
  return cachedPage(request, async () => {
    const workspaceId = await authStub(env).resolveAnchor(params.anchor!);
    const item = workspaceId ? await workspaceStub(env, workspaceId).publicItem(params.anchor!, sequence) : null;
    return item ? renderItem(item) : null;
  });
});

/** Discover: the published projects their admins listed (?q= search, ?sort=liked|active|new). */
route("GET", "/spaces/discover{/}?", async (request, env) =>
  cachedPage(request, async () => {
    const url = new URL(request.url);
    const search = (url.searchParams.get("q") ?? "").slice(0, 100);
    const sort = url.searchParams.get("sort") ?? "";
    return renderDiscover(await authStub(env).listDirectory({ search, sort }), search, sort);
  })
);

/** A form posted from our own public page; anything else is refused. */
const fromOurPage = (request: Request, env: Env) => request.headers.get("origin") === new URL(env.APP_ORIGIN).origin;

const backTo = (env: Env, anchor: string, notice: string) =>
  Response.redirect(`${new URL(env.APP_ORIGIN).origin}/spaces/issues/${anchor}?notice=${notice}`, 303);

/** The like button: signed-in people like a public project, or take the like back. */
route("POST", "/spaces/like/:anchor", async (request, env, params) => {
  if (!ANCHOR.test(params.anchor ?? "") || !fromOurPage(request, env)) return notFoundPage();
  let userId: string;
  try {
    userId = (await authenticate(request, env)).user.id;
  } catch {
    // Not signed in: sign in, then come back to the page.
    const origin = new URL(env.APP_ORIGIN).origin;
    return Response.redirect(`${origin}/?next_path=${encodeURIComponent(`/spaces/issues/${params.anchor}`)}`, 303);
  }
  const result = unwrap(await authStub(env).toggleLike(params.anchor!, userId));
  await forgetPublicPages(env, params.anchor!);
  return backTo(env, params.anchor!, result.liked ? "liked" : "unliked");
});

/** The contact form: a visitor's message, emailed to the project's admins. */
route("POST", "/spaces/contact/:anchor", async (request, env, params) => {
  if (!ANCHOR.test(params.anchor ?? "") || !fromOurPage(request, env)) return notFoundPage();
  const form = await request.formData().catch(() => new FormData());
  // The hidden field only bots fill in: pretend it worked.
  if (String(form.get("website") ?? "") !== "") return backTo(env, params.anchor!, "sent");
  const fromEmail = String(form.get("email") ?? "")
    .trim()
    .slice(0, 254);
  const message = String(form.get("message") ?? "")
    .trim()
    .slice(0, 4000);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail) || message.length === 0) {
    return backTo(env, params.anchor!, "invalid");
  }
  const workspaceId = await authStub(env).resolveAnchor(params.anchor!);
  const target = workspaceId ? await workspaceStub(env, workspaceId).contactTarget(params.anchor!) : null;
  if (!target) return notFoundPage();
  const result = await authStub(env).sendContact({
    projectName: target.projectName,
    to: target.to,
    fromName: String(form.get("name") ?? "")
      .trim()
      .slice(0, 100),
    fromEmail,
    message,
    clientIp: clientIp(request),
  });
  if (!result.ok) return backTo(env, params.anchor!, result.code === "too_many_requests" ? "limit" : "failed");
  return backTo(env, params.anchor!, "sent");
});

/** Instance admins feature a listed project at the top of Discover: { featured }. */
route("POST", "/api/admin/discover/:anchor", async (request, env, params) => {
  const user = await requireInstanceAdmin(request, env);
  const { featured } = await readJson<{ featured?: unknown }>(request);
  unwrap(await authStub(env).setFeatured(user.id, params.anchor ?? "", featured === true));
  await forgetPublicPages(env, params.anchor ?? "");
  return new Response(null, { status: 204 });
});

// Webhooks

// Settings > Webhooks (workspace/webhooks.ts), workspace admins only.
route("GET", "/api/workspaces/:slug/webhooks", async (request, env, params) => {
  const { stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  return json({ webhooks: await stub.listWebhooks() });
});

route("POST", "/api/workspaces/:slug/webhooks", async (request, env, params) => {
  const { user, stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  const webhook = unwrap(await stub.createWebhook(user.id, await readJson<Record<string, unknown>>(request)));
  return json({ webhook }, { status: 201 });
});

route("PATCH", "/api/workspaces/:slug/webhooks/:id", async (request, env, params) => {
  const { stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  if (!isId(params.id)) throw new HttpError(404, "not_found");
  return json({
    webhook: unwrap(await stub.updateWebhook(params.id, await readJson<Record<string, unknown>>(request))),
  });
});

route("DELETE", "/api/workspaces/:slug/webhooks/:id", async (request, env, params) => {
  const { stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  if (!isId(params.id) || !(await stub.deleteWebhook(params.id))) throw new HttpError(404, "not_found");
  return new Response(null, { status: 204 });
});

route("POST", "/api/workspaces/:slug/webhooks/:id/regenerate", async (request, env, params) => {
  const { stub } = await requireWorkspaceAdmin(request, env, params.slug!);
  if (!isId(params.id)) throw new HttpError(404, "not_found");
  return json({ webhook: unwrap(await stub.regenerateWebhookSecret(params.id)) });
});

// Workspaces

const RESERVED_SLUGS = new Set(["api", "spaces", "collaboration"]);

route("GET", "/api/workspaces", async (request, env) => {
  const { user } = await authenticate(request, env);
  return json({ workspaces: await authStub(env).listWorkspaces(user.id) });
});

route("POST", "/api/workspaces", async (request, env) => {
  const { user } = await authenticate(request, env);
  const body = await readJson<{ slug?: unknown; name?: unknown; mode?: unknown }>(request);
  const slug = normaliseSlug(body.slug);
  // Addresses the server itself answers can never be workspace names.
  if (RESERVED_SLUGS.has(slug)) throw new HttpError(400, "slug_reserved");
  // The answer to "does your team work in sprints?" at creation (optional).
  if (body.mode !== undefined && !WORKSPACE_MODES.includes(body.mode as TWorkspaceMode))
    throw new HttpError(400, "invalid_mode");
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : slug;
  const auth = authStub(env);
  const workspace = unwrap(await auth.registerWorkspace({ slug, name, ownerId: user.id }));
  try {
    unwrap(
      await workspaceStub(env, workspace.id).init({
        workspace,
        owner: { id: user.id, email: user.email, displayName: user.displayName, avatarUrl: user.avatarUrl },
      })
    );
  } catch (error) {
    await auth.unregisterWorkspace(workspace.id);
    throw error;
  }
  const mode = (body.mode as TWorkspaceMode | undefined) ?? "combined";
  if (body.mode !== undefined) await auth.setWorkspaceMode(workspace.id, mode);
  return json({ workspace: { ...workspace, mode, role: 20 } }, { status: 201 });
});

route("GET", "/api/workspaces/:slug", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.info(user.id)));
});

/** Settings > General (admins): { name?, logoUrl?, mode? }; the logo must be this workspace's own upload. */
route("PATCH", "/api/workspaces/:slug", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  const role = await stub.roleFor(user.id);
  if (role === null) throw new HttpError(403, "not_a_member");
  if (role !== 20) throw new HttpError(403, "admin_required");
  const body = await readJson<{ name?: unknown; logoUrl?: unknown; mode?: unknown }>(request);
  if (body.mode !== undefined && !WORKSPACE_MODES.includes(body.mode as TWorkspaceMode))
    throw new HttpError(400, "invalid_mode");
  const updated = typeof body.name === "string" ? unwrap(await stub.renameWorkspace(user.id, body.name)) : workspace;
  if (typeof body.logoUrl === "string") {
    const own = `/api/assets/v2/workspaces/${workspace.slug}/`;
    if (
      body.logoUrl !== "" &&
      !(body.logoUrl.startsWith(own) && body.logoUrl.length < 400 && !body.logoUrl.includes(".."))
    )
      throw new HttpError(400, "invalid_logo");
    await authStub(env).setWorkspaceLogo(workspace.id, body.logoUrl);
  }
  if (body.mode !== undefined) await authStub(env).setWorkspaceMode(workspace.id, body.mode as TWorkspaceMode);
  const listed = (await authStub(env).listWorkspaces(user.id)).find((w) => w.id === workspace.id);
  return json({
    workspace: { ...updated, logoUrl: listed?.logoUrl ?? "", mode: listed?.mode ?? "combined", role: 20 },
  });
});

/** Deletes the workspace and everything in it (workspace-do.ts deleteWorkspace). */
route("DELETE", "/api/workspaces/:slug", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.deleteWorkspace(user.id));
  return new Response(null, { status: 204 });
});

route("GET", "/api/workspaces/:slug/members", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json({ members: unwrap(await stub.listMembers(user.id)) });
});

route("POST", "/api/workspaces/:slug/members", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<{ email?: unknown; role?: unknown }>(request);
  // Check the actor before looking the address up, so non-admins cannot probe for accounts.
  const actorRole = await stub.roleFor(user.id);
  if (actorRole === null) throw new HttpError(403, "not_a_member");
  if (actorRole !== 20) throw new HttpError(403, "admin_required");
  const invitee = await authStub(env).findUserByEmail(normaliseEmail(body.email));
  // Phase 1 adds existing accounts only; email invitations for new people come with phase 6.
  if (!invitee) throw new HttpError(404, "user_not_found");
  const member = unwrap(
    await stub.addMember(
      user.id,
      { id: invitee.id, email: invitee.email, displayName: invitee.displayName, avatarUrl: invitee.avatarUrl },
      body.role
    )
  );
  return json({ member }, { status: 201 });
});

route("PATCH", "/api/workspaces/:slug/members/:userId", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<{ role?: unknown }>(request);
  return json({ member: unwrap(await stub.updateMemberRole(user.id, params.userId!, body.role)) });
});

route("DELETE", "/api/workspaces/:slug/members/:userId", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.removeMember(user.id, params.userId!));
  return json({ ok: true });
});

route("POST", "/api/workspaces/:slug/leave", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.leave(user.id));
  return json({ ok: true });
});

route("POST", "/api/workspaces/:slug/files/upload-url", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const workspace = unwrap(await stub.checkUpload(user.id));
  const body = await readJson<{ fileName?: unknown; contentType?: unknown; size?: unknown }>(request);
  return json(
    await presignUpload(env, {
      workspaceId: workspace.id,
      fileName: body.fileName,
      contentType: body.contentType,
      size: body.size,
    })
  );
});

route("GET", "/api/workspaces/:slug/files/download-url", async (request, env, params, url) => {
  const { user } = await authenticate(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.info(user.id));
  return json(await presignDownload(env, { workspaceId: workspace.id, key: url.searchParams.get("key") }));
});

// Uploads a file through the app's own origin, so the storage bucket needs no CORS rule. The
// server chooses the key, under this workspace's prefix; the client keeps it on the record.
route("PUT", "/api/workspaces/:slug/files/upload", async (request, env, params, url) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const workspace = unwrap(await stub.checkUpload(user.id));
  const size = Number(request.headers.get("content-length"));
  if (!Number.isInteger(size) || size <= 0) throw new HttpError(411, "length_required");
  if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, "file_too_large");
  // Refused near R2's free amounts, so storage never bills.
  if (!(await authStub(env).reserveR2Write(size, "upload"))) throw new HttpError(507, "storage_full");
  const contentType = request.headers.get("content-type") ?? "";
  // Images inside documents (kind=editor) live in their own folder, which the daily orphan
  // clean-up leaves alone: unlike attachments, nothing records them as rows.
  const folder = url.searchParams.get("kind") === "editor" ? EDITOR_FOLDER : "";
  const key = `${workspacePrefix(workspace.id)}${folder}${crypto.randomUUID()}/${safeFileName(url.searchParams.get("name"))}`;
  await env.FILES.put(key, request.body, {
    httpMetadata: { contentType: /^[\w.+-]+\/[\w.+-]+$/.test(contentType) ? contentType : "application/octet-stream" },
  });
  return json({ key, size }, { status: 201 });
});

// Opens a workspace file (an attachment link): checks membership, then streams it. The address
// stays the same, so it can be stored on the record.
route("GET", "/api/workspaces/:slug/files/open", async (request, env, params, url) => {
  const { user } = await authenticate(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  unwrap(await stub.info(user.id));
  const key = url.searchParams.get("key") ?? "";
  if (!key.startsWith(workspacePrefix(workspace.id)) || key.includes("..")) throw new HttpError(404, "not_found");
  const file = await env.FILES.get(key);
  if (!file) throw new HttpError(404, "not_found");
  const name = key.split("/").at(-1) ?? "file";
  return new Response(file.body, {
    headers: {
      "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
      // Shown in the browser only for types that cannot run script; everything else downloads.
      "content-disposition": `${/^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)$/.test(file.httpMetadata?.contentType ?? "") ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    },
  });
});

// Images inside documents, at the addresses Plane's editor uses. The asset id is the file's key
// (base64url); after the usual checks this redirects to the file route above.
for (const path of [
  "/api/assets/v2/workspaces/:slug/:assetId{/}?",
  "/api/assets/v2/workspaces/:slug/download/:assetId{/}?",
  "/api/assets/v2/workspaces/:slug/projects/:projectId/:assetId{/}?",
  "/api/assets/v2/workspaces/:slug/projects/:projectId/download/:assetId{/}?",
]) {
  route("GET", path, async (request, env, params) => {
    const { user } = await authenticate(request, env);
    const { workspace, stub } = await resolveWorkspace(env, params.slug!);
    unwrap(await stub.info(user.id));
    const key = editorAssetKey(params.assetId!);
    if (!key?.startsWith(`${workspacePrefix(workspace.id)}${EDITOR_FOLDER}`)) throw new HttpError(404, "not_found");
    const target = `/api/workspaces/${encodeURIComponent(params.slug!)}/files/open?key=${encodeURIComponent(key)}`;
    return new Response(null, { status: 302, headers: { location: target } });
  });
}

// A doc's document: the Yjs state as raw bytes (empty when never saved). Read access follows the
// doc's visibility; x-can-edit says whether a save would be accepted.
route("GET", "/api/workspaces/:slug/pages/:pageId/content", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const { state, canEdit } = unwrap(await stub.pageContent(user.id, params.pageId!));
  return new Response(state ?? new Uint8Array(), {
    headers: { "content-type": "application/octet-stream", "x-can-edit": canEdit ? "1" : "0" },
  });
});

// Saves a doc when the live socket is not connected: a Yjs update (base64) merged into the stored
// document, and the editor's html as the synced preview. Plane's editor sends exactly this shape.
route("PUT", "/api/workspaces/:slug/pages/:pageId/content", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (Number(request.headers.get("content-length")) > MAX_PAGE_SAVE_BYTES) throw new HttpError(413, "page_too_large");
  const body = await readJson<{ description_binary?: unknown; description_html?: unknown }>(request);
  if (typeof body.description_binary !== "string" || typeof body.description_html !== "string") {
    throw new HttpError(400, "invalid_document");
  }
  let update: Uint8Array;
  try {
    update = Uint8Array.from(atob(body.description_binary), (c) => c.charCodeAt(0));
  } catch {
    throw new HttpError(400, "invalid_document");
  }
  unwrap(await stub.savePageContent(user.id, params.pageId!, update, body.description_html));
  return json({ ok: true });
});

route("GET", "/api/workspaces/:slug/projects/:projectId/automation-runs", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const runs = unwrap(await stub.automationRuns(user.id, params.projectId!));
  return json(runs);
});

route("GET", "/api/workspaces/:slug/projects/:projectId/digital-pm", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.digitalPmState(user.id, params.projectId!)));
});

route("PATCH", "/api/workspaces/:slug/projects/:projectId/digital-pm", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const patch = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.updateDigitalPm(user.id, params.projectId!, patch)));
});

route("POST", "/api/workspaces/:slug/projects/:projectId/digital-pm/run", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.runDigitalPmNow(user.id, params.projectId!)));
});

route("POST", "/api/workspaces/:slug/projects/:projectId/automations/ai-customize", async (request, env, params) => {
  const { user, stub } = await resolveAiWorkspace(request, env, params);
  const body = await readJson<{ command?: unknown; existingRule?: unknown }>(request);
  const command = typeof body.command === "string" ? body.command.trim().slice(0, 1200) : "";
  if (!command) throw new HttpError(400, "command_required");

  const ctx = unwrap(await stub.aiProjectContext(user.id, params.projectId!));
  if (ctx.role < 20) throw new HttpError(403, "admin_required");

  if (detectOffTopicOrInjection(command) || !isAppOnlyRequest(command)) {
    return json({ mode: "refusal", summary: "Outside Qwertyqas scope", reply: APP_REFUSAL_MESSAGE });
  }

  const existingRule = body.existingRule ? validateAutomationRuleDraft(body.existingRule, user.id) : null;
  if (!isAiAvailable(env)) {
    return json(planAutomationRuleLocally(user.id, command, existingRule));
  }

  await consumeAiQuota(env, user.id);
  try {
    const promptSpec = buildAutomationCustomizePrompt(ctx.project.name, user.id, command, existingRule);
    const result = await runAiJson(env, promptSpec, (raw) => validateAutomationCustomizeResponse(raw, user.id));
    return json(result);
  } catch (error) {
    if (error instanceof HttpError && (error.code === "ai_unavailable" || error.code === "ai_provider_error")) {
      return json(planAutomationRuleLocally(user.id, command, existingRule));
    }
    throw error;
  }
});

route("GET", "/api/workspaces/:slug/projects/:projectId/pages/:pageId/versions", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const versions = unwrap(await stub.pageVersions(user.id, params.pageId!));
  return json(versions);
});

route(
  "GET",
  "/api/workspaces/:slug/projects/:projectId/pages/:pageId/versions/:versionId",
  async (request, env, params) => {
    const { user } = await authenticate(request, env);
    const { stub } = await resolveWorkspace(env, params.slug!);
    const version = unwrap(await stub.pageVersion(user.id, params.pageId!, params.versionId!));
    return json(version);
  }
);

route(
  "POST",
  "/api/workspaces/:slug/projects/:projectId/pages/:pageId/versions/:versionId/restore",
  async (request, env, params) => {
    const { user } = await authenticate(request, env);
    const { stub } = await resolveWorkspace(env, params.slug!);
    unwrap(await stub.restorePageVersion(user.id, params.pageId!, params.versionId!));
    return json({ ok: true });
  }
);

// Full reload of everything the user may see, with the seq it reflects. Changes go through the
// WebSocket operation stream only; this route is read-only.
route("GET", "/api/workspaces/:slug/snapshot", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.snapshot(user.id)));
});

route("GET", "/api/workspaces/:slug/ws", async (request, env, params) => {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "websocket_required");
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  // Build a fresh request so no client-supplied header can claim an identity.
  const headers = new Headers({ upgrade: "websocket", [USER_HEADER]: user.id });
  return stub.fetch(new Request("https://workspace.internal/ws", { headers }));
});

// REST API (v1)

// Workspaces and auth info
route("GET", "/api/v1/workspaces{/}?", async (request, env) => {
  const { user } = await authenticate(request, env);
  return json({ workspaces: await authStub(env).listWorkspaces(user.id) });
});

route("GET", "/api/v1/workspaces/:slug{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.info(user.id)));
});

route("GET", "/api/v1/workspaces/:slug/members{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json({ members: unwrap(await stub.listMembers(user.id)) });
});

route("GET", "/api/v1/users/me{/}?", async (request, env) => {
  const { user } = await authenticate(request, env);
  return json({ user });
});

// Projects
route("GET", "/api/v1/workspaces/:slug/projects{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListProjects(user.id)));
});

route("POST", "/api/v1/workspaces/:slug/projects{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<Record<string, unknown>>(request);
  const id = crypto.randomUUID();
  const fields = {
    name: body.name,
    identifier: body.identifier,
    description: body.description ?? "",
    network: body.network ?? 2,
  };
  return json(unwrap(await stub.restSubmitOp(user.id, "project", "create", id, fields)), { status: 201 });
});

route("GET", "/api/v1/workspaces/:slug/projects/:projectId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restGetProject(user.id, params.projectId!)));
});

route("PATCH", "/api/v1/workspaces/:slug/projects/:projectId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  const body = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.restSubmitOp(user.id, "project", "update", pid, body)));
});

route("DELETE", "/api/v1/workspaces/:slug/projects/:projectId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  return json(unwrap(await stub.restSubmitOp(user.id, "project", "delete", pid, {})));
});

route("GET", "/api/v1/workspaces/:slug/projects/:projectId/members{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListProjectMembers(user.id, params.projectId!)));
});

// Work items / Issues (supports both /work-items and /issues)
for (const itemSegment of ["work-items", "issues"]) {
  route("GET", `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}{/}?`, async (request, env, params, url) => {
    const { user } = await authenticate(request, env);
    const { stub } = await resolveWorkspace(env, params.slug!);
    const filters = Object.fromEntries(url.searchParams.entries());
    return json(unwrap(await stub.restListWorkItems(user.id, params.projectId!, filters)));
  });

  route("POST", `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}{/}?`, async (request, env, params) => {
    const { user } = await authenticate(request, env);
    const { stub } = await resolveWorkspace(env, params.slug!);
    const pid = await stub.resolveProjectId(params.projectId!);
    if (!pid) throw new HttpError(404, "project_not_found");
    const body = await readJson<Record<string, unknown>>(request);
    const id = crypto.randomUUID();
    const fields = normalizeWorkItemFields(body, pid);
    return json(unwrap(await stub.restSubmitOp(user.id, "work_item", "create", id, fields)), { status: 201 });
  });

  route(
    "GET",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      return json(unwrap(await stub.restGetWorkItem(user.id, params.projectId!, params.workItemId!)));
    }
  );

  route(
    "PATCH",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      const pid = await stub.resolveProjectId(params.projectId!);
      if (!pid) throw new HttpError(404, "project_not_found");
      const itemId = await stub.resolveWorkItemId(pid, params.workItemId!);
      if (!itemId) throw new HttpError(404, "work_item_not_found");
      const body = await readJson<Record<string, unknown>>(request);
      const fields = normalizeWorkItemFields(body, pid);
      delete fields.project_id;
      return json(unwrap(await stub.restSubmitOp(user.id, "work_item", "update", itemId, fields)));
    }
  );

  route(
    "DELETE",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      const pid = await stub.resolveProjectId(params.projectId!);
      if (!pid) throw new HttpError(404, "project_not_found");
      const itemId = await stub.resolveWorkItemId(pid, params.workItemId!);
      if (!itemId) throw new HttpError(404, "work_item_not_found");
      return json(unwrap(await stub.restSubmitOp(user.id, "work_item", "delete", itemId, {})));
    }
  );

  // Comments
  route(
    "GET",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId/comments{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      return json(unwrap(await stub.restListComments(user.id, params.projectId!, params.workItemId!)));
    }
  );

  route(
    "POST",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId/comments{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      const pid = await stub.resolveProjectId(params.projectId!);
      if (!pid) throw new HttpError(404, "project_not_found");
      const itemId = await stub.resolveWorkItemId(pid, params.workItemId!);
      if (!itemId) throw new HttpError(404, "work_item_not_found");
      const body = await readJson<Record<string, unknown>>(request);
      const id = crypto.randomUUID();
      const fields = normalizeCommentFields(body, itemId);
      return json(unwrap(await stub.restSubmitOp(user.id, "comment", "create", id, fields)), { status: 201 });
    }
  );

  route(
    "PATCH",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId/comments/:commentId{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      const body = await readJson<Record<string, unknown>>(request);
      const fields = normalizeCommentFields(body, "");
      delete fields.work_item_id;
      return json(unwrap(await stub.restSubmitOp(user.id, "comment", "update", params.commentId!, fields)));
    }
  );

  route(
    "DELETE",
    `/api/v1/workspaces/:slug/projects/:projectId/${itemSegment}/:workItemId/comments/:commentId{/}?`,
    async (request, env, params) => {
      const { user } = await authenticate(request, env);
      const { stub } = await resolveWorkspace(env, params.slug!);
      return json(unwrap(await stub.restSubmitOp(user.id, "comment", "delete", params.commentId!, {})));
    }
  );
}

route("GET", "/api/v1/workspaces/:slug/projects/:projectId/states{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListStates(user.id, params.projectId!)));
});

route("POST", "/api/v1/workspaces/:slug/projects/:projectId/states{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  const body = await readJson<Record<string, unknown>>(request);
  const id = crypto.randomUUID();
  const fields = { project_id: pid, ...body };
  return json(unwrap(await stub.restSubmitOp(user.id, "state", "create", id, fields)), { status: 201 });
});

// Labels
route("GET", "/api/v1/workspaces/:slug/projects/:projectId/labels{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListLabels(user.id, params.projectId!)));
});

route("POST", "/api/v1/workspaces/:slug/projects/:projectId/labels{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  const body = await readJson<Record<string, unknown>>(request);
  const id = crypto.randomUUID();
  const fields = { project_id: pid, name: body.name, color: body.color };
  return json(unwrap(await stub.restSubmitOp(user.id, "label", "create", id, fields)), { status: 201 });
});

route("PATCH", "/api/v1/workspaces/:slug/projects/:projectId/labels/:labelId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.restSubmitOp(user.id, "label", "update", params.labelId!, body)));
});

route("DELETE", "/api/v1/workspaces/:slug/projects/:projectId/labels/:labelId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restSubmitOp(user.id, "label", "delete", params.labelId!, {})));
});

// Cycles
route("GET", "/api/v1/workspaces/:slug/projects/:projectId/cycles{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListCycles(user.id, params.projectId!)));
});

route("POST", "/api/v1/workspaces/:slug/projects/:projectId/cycles{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  const body = await readJson<Record<string, unknown>>(request);
  const id = crypto.randomUUID();
  const fields = { project_id: pid, ...body };
  return json(unwrap(await stub.restSubmitOp(user.id, "cycle", "create", id, fields)), { status: 201 });
});

route("PATCH", "/api/v1/workspaces/:slug/projects/:projectId/cycles/:cycleId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.restSubmitOp(user.id, "cycle", "update", params.cycleId!, body)));
});

route("DELETE", "/api/v1/workspaces/:slug/projects/:projectId/cycles/:cycleId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restSubmitOp(user.id, "cycle", "delete", params.cycleId!, {})));
});

// Modules
route("GET", "/api/v1/workspaces/:slug/projects/:projectId/modules{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restListModules(user.id, params.projectId!)));
});

route("POST", "/api/v1/workspaces/:slug/projects/:projectId/modules{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const pid = await stub.resolveProjectId(params.projectId!);
  if (!pid) throw new HttpError(404, "project_not_found");
  const body = await readJson<Record<string, unknown>>(request);
  const id = crypto.randomUUID();
  const fields = { project_id: pid, ...body };
  return json(unwrap(await stub.restSubmitOp(user.id, "module", "create", id, fields)), { status: 201 });
});

route("PATCH", "/api/v1/workspaces/:slug/projects/:projectId/modules/:moduleId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  const body = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await stub.restSubmitOp(user.id, "module", "update", params.moduleId!, body)));
});

route("DELETE", "/api/v1/workspaces/:slug/projects/:projectId/modules/:moduleId{/}?", async (request, env, params) => {
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.restSubmitOp(user.id, "module", "delete", params.moduleId!, {})));
});

// MCP (Model Context Protocol)

// Streamable HTTP transport: everything goes over POST. We send no server-initiated messages, so
// the optional GET event stream is refused as the specification asks.
route("GET", "/api/v1/mcp{/}?", () => new Response(null, { status: 405, headers: { allow: "POST" } }));

route("POST", "/api/v1/mcp{/}?", async (request, env) => {
  const { user } = await authenticate(request, env);
  const body = await readJson<TMcpRequest | TMcpRequest[]>(request);
  if (Array.isArray(body)) {
    if (body.length > MAX_MCP_BATCH) throw new HttpError(400, "batch_too_large");
    const results = (await Promise.all(body.map((req) => handleMcpMessage(env, user, req)))).filter(Boolean);
    return results.length ? json(results) : new Response(null, { status: 202 });
  }
  const result = await handleMcpMessage(env, user, body);
  // Notifications get 202 Accepted with no body.
  return result ? json(result) : new Response(null, { status: 202 });
});

// Live doc editing. Plane's editor opens <origin>/collaboration?workspaceSlug=... and names the doc
// inside each message; the workspace object checks access per doc (see workspace/collab.ts).
route("GET", "/collaboration", async (request, env, _params, url) => {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "websocket_required");
  const { user } = await authenticate(request, env);
  const { stub } = await resolveWorkspace(env, url.searchParams.get("workspaceSlug") ?? "");
  const headers = new Headers({ upgrade: "websocket", [USER_HEADER]: user.id });
  return stub.fetch(new Request("https://workspace.internal/collab", { headers }));
});

// Operations (instance admins)
// Backups, restores and alert tests for the runbook (docs/operations.md). Scripts call these
// with the session token from /api/auth/login as a bearer token.

const requireInstanceAdmin = async (request: Request, env: Env) => {
  const { user } = await authenticateSession(request, env);
  if (!user.isInstanceAdmin) throw new HttpError(403, "instance_admin_required");
  return user;
};

const backupDay = async (request: Request) => {
  const { date } = await readJson<{ date?: unknown }>(request);
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "date_required");
  return date;
};

// Provider connections

/**
 * The signing secret of a connection, for the person who made it. It is derived, not stored
 * (workspace/hooks.ts), so there is nothing to leak from the database or a backup.
 */
route("GET", "/api/workspaces/:slug/agile-hooks/:integrationId/secret", async (request, env, params) => {
  const { user } = await authenticateSession(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.integrationId)) throw new HttpError(404, "not_found");
  if ((await stub.hookOwner(params.integrationId)) !== user.id) throw new HttpError(404, "not_found");
  return json({ secret: await webhookSecret(env.SESSION_SECRET, workspace.id, params.integrationId) });
});

/** Stores a Slack connection's incoming-webhook address (workspace/slack.ts), for whoever made it. */
route("PUT", "/api/workspaces/:slug/agile-hooks/:integrationId/slack-url", async (request, env, params) => {
  const { user } = await authenticateSession(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  if (!isId(params.integrationId)) throw new HttpError(404, "not_found");
  const { url } = await readJson<{ url?: unknown }>(request);
  unwrap(await stub.setSlackWebhook(user.id, params.integrationId, typeof url === "string" ? url : ""));
  return new Response(null, { status: 204 });
});

/**
 * Receives a GitHub, GitLab or Bitbucket webhook. There is no session: the request is trusted
 * only if it carries the connection's signature, which is checked here, before the workspace's
 * Durable Object is woken. A forged request therefore costs one HMAC and touches no data.
 */
// A trailing slash is accepted too: the address is pasted into the provider by hand.
route("POST", "/api/agile-hooks/:workspaceId/:integrationId{/}?", async (request, env, params) => {
  const { workspaceId, integrationId } = params;
  if (!isId(workspaceId) || !isId(integrationId)) throw new HttpError(404, "not_found");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_HOOK_BYTES)
    throw new HttpError(413, "payload_too_large");
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_HOOK_BYTES) throw new HttpError(413, "payload_too_large");
  const secret = await webhookSecret(env.SESSION_SECRET, workspaceId, integrationId);
  const verified = await verifiedProviders(secret, request.headers, body);
  if (verified.length === 0) throw new HttpError(403, "invalid_webhook_signature");
  const result = await workspaceStub(env, workspaceId).receiveHook({
    integrationId,
    verified,
    event:
      request.headers.get("x-github-event") ??
      request.headers.get("x-gogs-event") ??
      request.headers.get("x-event-key") ??
      "",
    body: new TextDecoder().decode(body),
    eventKey: await sha256Hex(body),
  });
  return new Response(result.body, {
    status: result.status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
});

route("POST", "/api/admin/workspaces/:slug/backup", async (request, env, params) => {
  await requireInstanceAdmin(request, env);
  const { stub } = await resolveWorkspace(env, params.slug!);
  return json(unwrap(await stub.writeBackup()));
});

route("GET", "/api/admin/workspaces/:slug/backups", async (request, env, params) => {
  await requireInstanceAdmin(request, env);
  const { workspace } = await resolveWorkspace(env, params.slug!);
  const listed = await env.FILES.list({ prefix: `backups/workspaces/${workspace.id}/` });
  const backups = listed.objects
    .map((o) => ({ date: o.key.split("/").at(-1)!.replace(".json.gz", ""), bytes: o.size, uploaded: o.uploaded }))
    .toSorted((a, b) => b.date.localeCompare(a.date));
  return json({ workspaceId: workspace.id, backups });
});

route("POST", "/api/admin/workspaces/:slug/restore", async (request, env, params) => {
  await requireInstanceAdmin(request, env);
  const { workspace, stub } = await resolveWorkspace(env, params.slug!);
  const key = workspaceBackupKey(workspace.id, await backupDay(request));
  return json({ key, ...unwrap(await stub.restoreBackup(key, "replace")) });
});

route("POST", "/api/admin/auth/backup", async (request, env) => {
  await requireInstanceAdmin(request, env);
  return json(await authStub(env).writeBackup());
});

route("POST", "/api/admin/auth/restore", async (request, env) => {
  await requireInstanceAdmin(request, env);
  const key = authBackupKey(await backupDay(request));
  return json({ key, ...unwrap(await authStub(env).restoreBackup(key)) });
});

route("POST", "/api/admin/restore-test", async (request, env) => {
  await requireInstanceAdmin(request, env);
  return json(await runRestoreTest(env, defaultDeps()));
});

route("POST", "/api/admin/alerts/test", async (request, env) => {
  const user = await requireInstanceAdmin(request, env);
  const result = await sendAlert(
    env,
    `test-${Date.now()}`,
    "Test alert",
    `A test alert requested by ${user.email}. Alerts reach this address.`,
    defaultDeps()
  );
  return json({ result });
});

// Feedback

/** Help menu > Send feedback: { kind: bug | idea | question | other, message, page?, workspaceSlug? }. */
route("POST", "/api/feedback", async (request, env) => {
  const { user } = await authenticate(request, env);
  const body = await readJson<Record<string, unknown>>(request);
  return json(unwrap(await authStub(env).submitFeedback(user.id, body)), { status: 201 });
});

/** One CSV cell. A leading = + - @ would run as a formula in a spreadsheet; an apostrophe keeps it text. */
const csvCell = (value: unknown) => {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

/** Everything people sent, newest first; ?format=csv downloads it as a spreadsheet. */
route("GET", "/api/admin/feedback", async (request, env) => {
  const user = await requireInstanceAdmin(request, env);
  const feedback = unwrap(await authStub(env).listFeedback(user.id));
  if (new URL(request.url).searchParams.get("format") !== "csv") return json({ feedback });
  const cell = csvCell;
  const rows = feedback.map((f) =>
    [new Date(f.created_at * 1000).toISOString(), f.email, f.kind, f.workspace_slug, f.page, f.message].map(cell)
  );
  const csv = [["Time (UTC)", "From", "Kind", "Workspace", "Page", "Message"].map(cell), ...rows]
    .map((row) => row.join(","))
    .join("\r\n");
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="qwertyqas-feedback.csv"',
      "cache-control": "no-store",
    },
  });
});

route("GET", "/api/admin/safety-nets", async (request, env) => {
  await requireInstanceAdmin(request, env);
  const tests = await env.FILES.list({ prefix: "backups/restore-tests/" });
  const latest = tests.objects.toSorted((a, b) => b.key.localeCompare(a.key))[0];
  const auth = await env.FILES.list({ prefix: "backups/auth/" });
  return json({
    configured: {
      email: await authStub(env).mailReady(),
      alertRecipient: Boolean(env.ALERT_EMAIL_TO),
      analytics: Boolean(env.CF_ACCOUNT_ID && env.CF_ANALYTICS_TOKEN),
    },
    latestAuthExport:
      auth.objects
        .map((o) => o.key)
        .toSorted()
        .at(-1) ?? null,
    latestRestoreTest: latest ? await (await env.FILES.get(latest.key))?.json() : null,
  });
});

// Entry point

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const handleApi = async (request: Request, env: Env, url: URL): Promise<Response> => {
  const isWebSocket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  if (STATE_CHANGING.has(request.method) || isWebSocket) assertSameOrigin(request, env.APP_ORIGIN);
  let methodMismatch = false;
  for (const [method, pattern, handler] of routes) {
    const match = pattern.exec(url);
    if (!match) continue;
    if (method !== request.method) {
      methodMismatch = true;
      continue;
    }
    return handler(request, env, match.pathname.groups as Record<string, string>, url);
  }
  throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? "method_not_allowed" : "not_found");
};

const withSecurityHeaders = (response: Response) => {
  if (response.status === 101) return response;
  const secured = new Response(response.body, response);
  secured.headers.set("cache-control", "no-store");
  secured.headers.set("x-content-type-options", "nosniff");
  secured.headers.set("referrer-policy", "same-origin");
  return secured;
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    // Published projects' public pages set their own headers (public-board.ts).
    if (url.pathname.startsWith("/spaces/")) {
      try {
        return await handleApi(request, env, url);
      } catch (error) {
        return withSecurityHeaders(errorResponse(error));
      }
    }
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/collaboration") {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response("not found", { status: 404 });
    }
    try {
      return withSecurityHeaders(await handleApi(request, env, url));
    } catch (error) {
      return withSecurityHeaders(errorResponse(error));
    }
  },

  // Hourly: usage and error checks; the restore test at 03:xx UTC (see src/ops/scheduled.ts).
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, { ...defaultDeps(), now: () => new Date(controller.scheduledTime) }));
  },
} satisfies ExportedHandler<Env>;
