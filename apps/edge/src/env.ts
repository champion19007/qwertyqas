// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import type { AuthDO } from "./auth/auth-do";
import type { WorkspaceDO } from "./workspace/workspace-do";

export interface Env {
  /** Global Durable Object: users, sessions, magic links, workspace membership index. */
  AUTH: DurableObjectNamespace<AuthDO>;
  /** One Durable Object (with its own SQLite database) per workspace. */
  WORKSPACE: DurableObjectNamespace<WorkspaceDO>;
  /** File storage. Browsers upload/download with signed URLs; bytes never pass through the Worker. */
  FILES: R2Bucket;
  /** Workers AI (the AI assistant). Absent in tests and local dev, where AI answers "unavailable". */
  AI?: Ai;
  /** OpenAI-compatible chat completions URL for self-hosters or custom models (e.g. Ollama with Qwen, vLLM). */
  AI_URL?: string;
  /** Model id for Workers AI or AI_URL (optional; defaults to Llama 4 Scout on Workers AI). */
  AI_MODEL?: string;
  /** Bearer API key sent to AI_URL when the endpoint requires authentication. */
  AI_API_KEY?: string;
  /** Static web app (apps/web build). */
  ASSETS?: Fetcher;

  /** Public origin of the app, e.g. https://app.example.com (used for cookies, links, Origin checks). */
  APP_ORIGIN: string;
  /** Public source repository (AGPL-3.0 section 13). */
  SOURCE_URL: string;
  /**
   * Secret; at least 32 random bytes. Opens session tokens and sealed values made before the RSA
   * keys, and derives provider webhook secrets.
   */
  SESSION_SECRET: string;
  /** RSA private key (PKCS#8 PEM or JWK) that signs session tokens and webhooks. Secret; see src/keys.ts. */
  RSA_SIGNING_KEY: string;
  /** The signing key before the last rotation, so its tokens keep working until they expire. Secret. */
  RSA_SIGNING_KEY_PREVIOUS?: string;
  /** RSA private key (PKCS#8 PEM or JWK) that unwraps sealed secrets (seal.ts). Secret. */
  RSA_SEALING_KEY: string;
  /** The sealing key before the last rotation, so values sealed with it still open. Secret. */
  RSA_SEALING_KEY_PREVIOUS?: string;
  /**
   * Comma-separated email addresses that are instance admins, whoever signed up first (secret, so
   * the addresses are not in the repository). Applied when the auth object starts and on sign-up.
   */
  INSTANCE_ADMIN_EMAILS?: string;
  /** "1" allows self sign-up. */
  ALLOW_SIGNUP?: string;
  /** "1" lets a new Google-verified address create an account even when ALLOW_SIGNUP is off. */
  ALLOW_GOOGLE_SIGNUP?: string;
  /** "resend" or "gmail" sends email, "console" logs it (local dev), "capture" keeps it for tests. */
  MAIL_MODE?: string;
  /** Resend API key (secret). Needed when MAIL_MODE is "resend". */
  RESEND_API_KEY?: string;
  /** Sender address on a domain verified in Resend, e.g. "Qwertyqas <noreply@example.com>". */
  MAIL_FROM?: string;
  /** Where operator alerts go (secret, so the address is not in the repository). */
  ALERT_EMAIL_TO?: string;
  /** Cloudflare account id, for the usage and error checks. */
  CF_ACCOUNT_ID?: string;
  /** Read-only "Account Analytics" API token (secret), for the usage and error checks. */
  CF_ANALYTICS_TOKEN?: string;
  /** Maximum emails sent per UTC day (default 90; Resend's free tier allows 100). */
  MAIL_DAILY_LIMIT?: string;
  /** Google OAuth client (Google Cloud Console), for "Continue with Google" and Gmail sending. */
  GOOGLE_CLIENT_ID?: string;
  /** Its secret (wrangler secret). */
  GOOGLE_CLIENT_SECRET?: string;
  /** GitHub OAuth app (github.com › Settings › Developer settings), for "Sign in with GitHub". */
  GITHUB_OAUTH_CLIENT_ID?: string;
  /** Its client secret (wrangler secret). */
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  /** PBKDF2 iterations for new password hashes. */
  PASSWORD_ITERATIONS?: string;

  /** R2 S3-API credentials, only needed to sign upload/download URLs. Secrets. */
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  /** "1" on a self-hosted server (apps/edge/selfhost): files live on the server's own disk, so the R2 free-tier ceilings do not apply. */
  SELF_HOSTED?: string;
}
