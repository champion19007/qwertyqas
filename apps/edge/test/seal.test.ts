// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Stored secrets (seal.ts): v2 envelope encryption with RSA_SEALING_KEY, and v1 values sealed
// with SESSION_SECRET before it.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { TKeyEnv } from "../src/keys";
import { seal, unseal } from "../src/seal";
import { newRsaKey } from "./helpers";

const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** A value as seal.ts made them before the RSA keys: "<iv>.<ciphertext>", AES-GCM with an HKDF key. */
const sealV1 = async (purpose: string, bound: string, plain: string) => {
  const base = await crypto.subtle.importKey("raw", encoder.encode(env.SESSION_SECRET), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(purpose) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(bound) },
    key,
    encoder.encode(plain)
  );
  return `${b64(iv)}.${b64(new Uint8Array(data))}`;
};

describe("sealed secrets (v2, RSA-OAEP envelope)", () => {
  it("round-trips, with a fresh key and IV each time", async () => {
    const a = await seal(env, "webhook:v1", "row-1", "https://hooks.example.com/secret");
    const b = await seal(env, "webhook:v1", "row-1", "https://hooks.example.com/secret");
    expect(a.split(".")).toHaveLength(5);
    expect(a.startsWith("v2.")).toBe(true);
    expect(a).not.toContain("hooks.example.com");
    expect(a).not.toBe(b);
    expect(a.split(".")[2]).not.toBe(b.split(".")[2]);
    expect(await unseal(env, "webhook:v1", "row-1", a)).toBe("https://hooks.example.com/secret");
  });

  it("opens only for the same purpose and row", async () => {
    const sealed = await seal(env, "webhook:v1", "row-1", "secret");
    await expect(unseal(env, "webhook:v1", "row-2", sealed)).rejects.toThrow();
    await expect(unseal(env, "slack-webhook:v1", "row-1", sealed)).rejects.toThrow();
  });

  it("cannot be opened without the private key, even knowing SESSION_SECRET", async () => {
    const sealed = await seal(env, "webhook:v1", "row-1", "secret");
    const otherKey: TKeyEnv = { ...env, RSA_SEALING_KEY: await newRsaKey() };
    await expect(unseal(otherKey, "webhook:v1", "row-1", sealed)).rejects.toThrow(/unknown key/);
    // Same kid, so the key is found, but a tampered wrapped key or ciphertext does not open.
    const parts = sealed.split(".");
    const flip = (text: string) =>
      b64(Uint8Array.from(atob(text), (char, index) => char.charCodeAt(0) ^ (index === 0 ? 1 : 0)));
    const tampered = [2, 4].map((index) => parts.map((part, at) => (at === index ? flip(part) : part)).join("."));
    await Promise.all(tampered.map((value) => expect(unseal(env, "webhook:v1", "row-1", value)).rejects.toThrow()));
  });

  it("still opens values sealed with the previous key after a rotation", async () => {
    const previous = await newRsaKey();
    const sealed = await seal({ ...env, RSA_SEALING_KEY: previous }, "gmail-refresh:v1", "a@example.com", "token");
    const rotated: TKeyEnv = { ...env, RSA_SEALING_KEY_PREVIOUS: previous };
    expect(await unseal(rotated, "gmail-refresh:v1", "a@example.com", sealed)).toBe("token");
    // New values use the current key.
    const fresh = await seal(rotated, "gmail-refresh:v1", "a@example.com", "token");
    expect(await unseal(env, "gmail-refresh:v1", "a@example.com", fresh)).toBe("token");
  });

  it("refuses to seal without RSA_SEALING_KEY", async () => {
    await expect(seal({ ...env, RSA_SEALING_KEY: "" }, "webhook:v1", "row-1", "x")).rejects.toThrow(/RSA_SEALING_KEY/);
  });
});

describe("values sealed before the RSA keys (v1)", () => {
  it("still open, bound to the same purpose and row", async () => {
    const sealed = await sealV1("slack-webhook:v1", "integration-1", "https://hooks.slack.com/services/x");
    expect(await unseal(env, "slack-webhook:v1", "integration-1", sealed)).toBe("https://hooks.slack.com/services/x");
    await expect(unseal(env, "slack-webhook:v1", "integration-2", sealed)).rejects.toThrow();
    await expect(unseal(env, "webhook:v1", "integration-1", sealed)).rejects.toThrow();
  });
});
