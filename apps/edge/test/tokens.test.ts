// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- test steps must run in order (rate limits, polling) */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { base64url, fromBase64url, signSessionToken, verifySessionToken } from "../src/auth/tokens";
import { jwks, type TKeyEnv } from "../src/keys";
import { newRsaKey } from "./helpers";

const claims = { sid: "session-1", uid: "user-1", exp: 2_000_000_000 };
const encoder = new TextEncoder();
const encodeJson = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));

/** A token as the server signed them before the RSA keys: "v1.<payload>.<HMAC-SHA256>". */
const legacyToken = async (payload: unknown, secret = env.SESSION_SECRET) => {
  const signed = `v1.${encodeJson(payload)}`;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return `${signed}.${base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(signed))))}`;
};

const parts = (token: string) => token.split(".") as [string, string, string];

describe("session tokens (RS256)", () => {
  it("round-trips valid claims as a JWT that names its key", async () => {
    const token = await signSessionToken(claims, env);
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(parts(token)[0])));
    const { keys } = await jwks(env);
    expect(header).toEqual({ alg: "RS256", typ: "JWT", kid: keys[0]!.kid });
    expect(await verifySessionToken(token, env, 1_900_000_000)).toEqual(claims);
  });

  it("verifies with the public key published in the JWKS", async () => {
    const [header, payload, signature] = parts(await signSessionToken(claims, env));
    const { keys } = await jwks(env);
    expect(keys[0]).not.toHaveProperty("d");
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      keys[0]!,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        fromBase64url(signature),
        encoder.encode(`${header}.${payload}`)
      )
    ).toBe(true);
  });

  it("rejects expired tokens", async () => {
    const token = await signSessionToken(claims, env);
    expect(await verifySessionToken(token, env, claims.exp)).toBeNull();
  });

  it("rejects a token signed with another key", async () => {
    const other: TKeyEnv = { ...env, RSA_SIGNING_KEY: await newRsaKey() };
    expect(await verifySessionToken(await signSessionToken(claims, other), env, 1)).toBeNull();
  });

  it("rejects a tampered payload", async () => {
    const [header, , signature] = parts(await signSessionToken(claims, env));
    expect(
      await verifySessionToken(`${header}.${encodeJson({ ...claims, uid: "admin" })}.${signature}`, env, 1)
    ).toBeNull();
  });

  it("refuses any algorithm but RS256, so the header cannot pick HMAC or none", async () => {
    const [, payload, signature] = parts(await signSessionToken(claims, env));
    const { keys } = await jwks(env);
    for (const alg of ["none", "HS256", "PS256"]) {
      const header = encodeJson({ alg, typ: "JWT", kid: keys[0]!.kid });
      expect(await verifySessionToken(`${header}.${payload}.${signature}`, env, 1)).toBeNull();
      expect(await verifySessionToken(`${header}.${payload}.`, env, 1)).toBeNull();
    }
  });

  it("rejects malformed input", async () => {
    for (const bad of [undefined, "", "v1", "v1.a", "v2.a.b", "v1.!!!.???", "v1.e30.e30", "e30.e30.e30", "a.b.c.d"]) {
      expect(await verifySessionToken(bad, env, 1)).toBeNull();
    }
  });

  it("refuses to sign without RSA_SIGNING_KEY, or with a key that is not RSA", async () => {
    await expect(signSessionToken(claims, { ...env, RSA_SIGNING_KEY: "" })).rejects.toThrow(/RSA_SIGNING_KEY/);
    await expect(signSessionToken(claims, { ...env, RSA_SIGNING_KEY: "not a key" })).rejects.toThrow(/RSA_SIGNING_KEY/);
  });

  it("reads a PEM with header lines, and a JWK", async () => {
    const base64 = await newRsaKey();
    const pem = `-----BEGIN PRIVATE KEY-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
    const fromPem: TKeyEnv = { ...env, RSA_SIGNING_KEY: pem };
    const fromEscapedPem: TKeyEnv = { ...env, RSA_SIGNING_KEY: pem.replaceAll("\n", "\\n") };
    const der = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const imported = await crypto.subtle.importKey("pkcs8", der, { name: "RSA-PSS", hash: "SHA-256" }, true, ["sign"]);
    const fromJwk: TKeyEnv = {
      ...env,
      RSA_SIGNING_KEY: JSON.stringify({ ...(await crypto.subtle.exportKey("jwk", imported)), alg: "PS256" }),
    };
    const kids = await Promise.all(
      [fromPem, fromEscapedPem, fromJwk].map(async (keys) => (await jwks(keys)).keys[0]!.kid)
    );
    expect(new Set(kids).size).toBe(1);
    const token = await signSessionToken(claims, fromJwk);
    expect(await verifySessionToken(token, fromPem, 1)).toEqual(claims);
  });
});

describe("key rotation", () => {
  it("keeps the previous key's tokens working, and publishes both keys", async () => {
    const previous = await newRsaKey();
    const before: TKeyEnv = { ...env, RSA_SIGNING_KEY: previous };
    const after: TKeyEnv = { ...env, RSA_SIGNING_KEY_PREVIOUS: previous };
    const oldToken = await signSessionToken(claims, before);
    expect(await verifySessionToken(oldToken, after, 1)).toEqual(claims);
    expect((await jwks(after)).keys.map((key) => key.kid)).toEqual([
      (await jwks(env)).keys[0]!.kid,
      (await jwks(before)).keys[0]!.kid,
    ]);
    // New tokens are signed with the current key.
    expect(await verifySessionToken(await signSessionToken(claims, after), env, 1)).toEqual(claims);
    // Once the previous key is dropped, its tokens stop working.
    expect(await verifySessionToken(oldToken, env, 1)).toBeNull();
  });
});

describe("tokens from before the RSA keys (v1, HMAC)", () => {
  it("are accepted until they expire, so nobody is signed out at the switch", async () => {
    const token = await legacyToken(claims);
    expect(await verifySessionToken(token, env, 1)).toEqual(claims);
    expect(await verifySessionToken(token, env, claims.exp)).toBeNull();
  });

  it("are rejected when signed with another secret or tampered with", async () => {
    expect(await verifySessionToken(await legacyToken(claims, `${env.SESSION_SECRET}-other`), env, 1)).toBeNull();
    const [, , signature] = parts(await legacyToken(claims));
    expect(await verifySessionToken(`v1.${encodeJson({ ...claims, uid: "admin" })}.${signature}`, env, 1)).toBeNull();
  });
});

describe("base64url", () => {
  it("round-trips arbitrary bytes", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(97));
    expect(fromBase64url(base64url(bytes))).toEqual(bytes);
  });
});
