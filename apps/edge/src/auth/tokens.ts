// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Session tokens are JWTs signed with RSA_SIGNING_KEY (RS256, src/keys.ts); the header's kid names
// the key, so a rotated key's tokens still verify while RSA_SIGNING_KEY_PREVIOUS is set. Tokens
// from before, "v1.<base64url(json payload)>.<base64url(HMAC-SHA256)>", verify until they expire.
// Verification is local (no Durable Object call); revocation is checked by the AuthDO
// where it matters (WebSocket connect, refresh).

import { RS256, signingKeys, type TKeyEnv } from "../keys";

export type TSessionClaims = {
  /** Session id (row in the AuthDO sessions table). */
  sid: string;
  /** User id. */
  uid: string;
  /** Expiry, seconds since epoch. */
  exp: number;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const base64url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export const fromBase64url = (value: string): Uint8Array => {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((value.length + 3) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};

export const randomToken = (bytes = 32) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

export const sha256Hex = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const hmacKey = (secret: string) => {
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
};

const encodeJson = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));

/** A JWT signed with the current RSA_SIGNING_KEY (RS256); its header names the key. */
export const signSessionToken = async (claims: TSessionClaims, env: TKeyEnv): Promise<string> => {
  const [key] = await signingKeys(env);
  const signed = `${encodeJson({ alg: "RS256", typ: "JWT", kid: key!.kid })}.${encodeJson(claims)}`;
  const signature = await crypto.subtle.sign(RS256, key!.privateKey, encoder.encode(signed));
  return `${signed}.${base64url(new Uint8Array(signature))}`;
};

/** Returns the claims of a valid, unexpired token, otherwise null. */
export const verifySessionToken = async (
  token: string | undefined,
  env: TKeyEnv,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<TSessionClaims | null> => {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const signed = encoder.encode(`${parts[0]}.${parts[1]}`);
  let valid = false;
  try {
    if (parts[0] === "v1") {
      // ponytail: HMAC tokens from before the RSA keys, accepted until they expire (SESSION_TTL_SECONDS,
      // 30 days). Delete this branch 30 days after the RSA deploy: until then SESSION_SECRET can still sign in.
      valid = await crypto.subtle.verify("HMAC", await hmacKey(env.SESSION_SECRET), fromBase64url(parts[2]!), signed);
    } else {
      const header = JSON.parse(decoder.decode(fromBase64url(parts[0]!))) as { alg?: unknown; kid?: unknown };
      // Only RS256 with a key we hold: the header cannot pick another algorithm.
      const key =
        header.alg === "RS256" ? (await signingKeys(env)).find((candidate) => candidate.kid === header.kid) : undefined;
      valid = key ? await crypto.subtle.verify(RS256, key.publicKey, fromBase64url(parts[2]!), signed) : false;
    }
  } catch {
    return null;
  }
  if (!valid) return null;
  try {
    const claims = JSON.parse(decoder.decode(fromBase64url(parts[1]!))) as TSessionClaims;
    if (typeof claims.sid !== "string" || typeof claims.uid !== "string" || typeof claims.exp !== "number") return null;
    return claims.exp > nowSeconds ? claims : null;
  } catch {
    return null;
  }
};
