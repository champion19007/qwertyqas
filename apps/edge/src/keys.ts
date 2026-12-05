// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// RSA key pairs from Worker secrets (docs/rsa-keys.md). Each secret is a private key: PKCS#8 PEM
// (with or without its header lines, newlines or "\n"), or a private JWK. The public half is
// derived from it.
// - RSA_SIGNING_KEY signs session tokens (RS256, auth/tokens.ts) and outgoing webhooks
//   (workspace/webhooks.ts). Its public half is published at /.well-known/jwks.json. One signature
//   cannot pass for the other: a token signs "<header>.<payload>" (one dot, base64url), a webhook
//   signs "<timestamp>.<delivery id>.<JSON body>" (at least two dots).
// - RSA_SEALING_KEY unwraps the per-value keys of stored secrets (RSA-OAEP, seal.ts).
// - The *_PREVIOUS secrets keep tokens and sealed values made with the last key working after a
//   rotation. A key is named by its kid: the start of its RFC 7638 thumbprint.

import type { Env } from "./env";

export type TKeyEnv = Pick<
  Env,
  "SESSION_SECRET" | "RSA_SIGNING_KEY" | "RSA_SIGNING_KEY_PREVIOUS" | "RSA_SEALING_KEY" | "RSA_SEALING_KEY_PREVIOUS"
>;

export const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
export const RSA_OAEP = { name: "RSA-OAEP", hash: "SHA-256" } as const;

type TUse = "sign" | "seal";
const USES = {
  sign: { algorithm: RS256, privateUse: "sign", publicUse: "verify" },
  seal: { algorithm: RSA_OAEP, privateUse: "unwrapKey", publicUse: "wrapKey" },
} as const;

export type TKeyPair = {
  kid: string;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicJwk: { kty: string; n: string; e: string };
};

const toJwk = async (secret: string, use: TUse): Promise<JsonWebKey> => {
  const text = secret.trim();
  if (text.startsWith("{")) return JSON.parse(text) as JsonWebKey;
  const der = Uint8Array.from(atob(text.replace(/-----[^-]+-----|\\n|\s/g, "")), (char) => char.charCodeAt(0));
  const { algorithm, privateUse } = USES[use];
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, true, [privateUse]);
  return (await crypto.subtle.exportKey("jwk", key)) as JsonWebKey;
};

const importPair = async (secret: string, use: TUse, name: string): Promise<TKeyPair> => {
  let jwk: JsonWebKey;
  try {
    jwk = await toJwk(secret, use);
  } catch {
    throw new Error(`${name} is not a PKCS#8 PEM or JWK RSA private key (docs/rsa-keys.md)`);
  }
  const { kty, n, e, d, p, q, dp, dq, qi } = jwk;
  if (kty !== "RSA" || !n || !e || !d || !p || !q || !dp || !dq || !qi)
    throw new Error(`${name} must be an RSA private key`);
  // 342 base64url characters are 256 bytes: a 2048-bit modulus.
  if (n.length < 342) throw new Error(`${name} must be at least 2048 bits`);
  const { algorithm, privateUse, publicUse } = USES[use];
  const publicJwk = { kty, n, e };
  const [privateKey, publicKey, thumbprint] = await Promise.all([
    crypto.subtle.importKey("jwk", { kty, n, e, d, p, q, dp, dq, qi }, algorithm, false, [privateUse]),
    crypto.subtle.importKey("jwk", publicJwk, algorithm, true, [publicUse]),
    // RFC 7638: the required members in lexical order, no spaces.
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ e, kty, n }))),
  ]);
  const kid = Array.from(new Uint8Array(thumbprint).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { kid, privateKey, publicKey, publicJwk };
};

// Imported once per isolate; secrets do not change while it runs.
const imported = new Map<string, Promise<TKeyPair>>();
const pair = (secret: string, use: TUse, name: string) => {
  const cacheKey = `${use}\n${secret}`;
  let found = imported.get(cacheKey);
  if (!found) imported.set(cacheKey, (found = importPair(secret, use, name)));
  return found;
};

/** The current key first, then the previous one when it is set. */
const keyring = (current: string | undefined, previous: string | undefined, use: TUse, name: string) => {
  if (!current) return Promise.reject(new Error(`${name} is not set (docs/rsa-keys.md)`));
  return Promise.all([pair(current, use, name), ...(previous ? [pair(previous, use, `${name}_PREVIOUS`)] : [])]);
};

export const signingKeys = (env: TKeyEnv) =>
  keyring(env.RSA_SIGNING_KEY, env.RSA_SIGNING_KEY_PREVIOUS, "sign", "RSA_SIGNING_KEY");

export const sealingKeys = (env: TKeyEnv) =>
  keyring(env.RSA_SEALING_KEY, env.RSA_SEALING_KEY_PREVIOUS, "seal", "RSA_SEALING_KEY");

/** The public signing keys, for /.well-known/jwks.json. */
export const jwks = async (env: TKeyEnv) => ({
  keys: (await signingKeys(env)).map(({ kid, publicJwk: { kty, n, e } }) => ({
    kty,
    n,
    e,
    kid,
    alg: "RS256",
    use: "sig",
  })),
});
