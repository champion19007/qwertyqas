// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// "Sign in with GitHub" (a GitHub OAuth app). GitHub tells us the person's primary, verified email
// address; we sign that person in, or create the account when sign-up allows it, exactly as with
// Google (auth/google.ts). The browser round trip is guarded by a random state value that must
// match an HttpOnly cookie set when the flow started.

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_API = "https://api.github.com";
export const GITHUB_OAUTH_COOKIE = "qq_github_oauth";

export type TGitHubConfig = {
  GITHUB_OAUTH_CLIENT_ID?: string | undefined;
  GITHUB_OAUTH_CLIENT_SECRET?: string | undefined;
};
export type TGitHubClient = { GITHUB_OAUTH_CLIENT_ID: string; GITHUB_OAUTH_CLIENT_SECRET: string };

export const githubEnabled = (env: TGitHubConfig) =>
  Boolean(env.GITHUB_OAUTH_CLIENT_ID && env.GITHUB_OAUTH_CLIENT_SECRET);

export const githubRedirectUri = (appOrigin: string) => `${new URL(appOrigin).origin}/api/auth/github/callback`;

export const githubAuthUrl = (env: TGitHubClient, appOrigin: string, state: string) => {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", githubRedirectUri(appOrigin));
  // read:user for the name, user:email for private addresses; nothing that can change anything.
  url.searchParams.set("scope", "read:user user:email");
  url.searchParams.set("state", state);
  return url.toString();
};

// GitHub's API refuses requests without a User-Agent.
const API_HEADERS = { accept: "application/vnd.github+json", "user-agent": "Friday" };

/** Swaps the one-time code for an access token. */
export const exchangeGitHubCode = async (env: TGitHubClient, appOrigin: string, code: string, fetcher = fetch) => {
  const response = await fetcher(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
      redirect_uri: githubRedirectUri(appOrigin),
    }),
  });
  // GitHub answers 200 with { error } for a bad code; keep only what we need.
  const body = response.ok ? ((await response.json()) as { access_token?: unknown }) : {};
  if (typeof body.access_token !== "string" || !body.access_token) throw new Error(`github_token_${response.status}`);
  return body.access_token;
};

type TEmail = { email?: unknown; primary?: unknown; verified?: unknown };

/**
 * The person the token belongs to: their primary email, only if GitHub has verified it (an
 * unverified address could belong to someone else), and a display name.
 */
export const githubPerson = async (accessToken: string, fetcher = fetch) => {
  const headers = { ...API_HEADERS, authorization: `Bearer ${accessToken}` };
  const [emailsResponse, userResponse] = await Promise.all([
    fetcher(`${GITHUB_API}/user/emails`, { headers }),
    fetcher(`${GITHUB_API}/user`, { headers }),
  ]);
  if (!emailsResponse.ok || !userResponse.ok) throw new Error(`github_api_${emailsResponse.status}`);
  const emails = (await emailsResponse.json()) as TEmail[];
  const user = (await userResponse.json()) as { name?: unknown; login?: unknown };
  const primary = Array.isArray(emails)
    ? emails.find((entry) => entry.primary === true && entry.verified === true && typeof entry.email === "string")
    : undefined;
  if (!primary) return null;
  const name =
    typeof user.name === "string" && user.name ? user.name : typeof user.login === "string" ? user.login : "";
  return { email: (primary.email as string).toLowerCase(), name };
};
