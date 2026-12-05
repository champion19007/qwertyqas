// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Encrypts small secrets the server must keep (a Slack webhook address, a Gmail refresh token).
// `purpose` separates kinds of secret and `bound` ties a ciphertext to its row, so one cannot be
// copied over another. Backups hold only ciphertext.
// - v2 (envelope): each value gets its own random AES-GCM key, wrapped with the public half of
//   RSA_SEALING_KEY (RSA-OAEP, SHA-256), so only the private key can unwrap it.
//   "v2.<kid>.<wrapped key>.<iv>.<ciphertext>", each part base64.
// - v1: "<iv>.<ciphertext>", AES-GCM with a key derived from SESSION_SECRET. Still opened; a value
//   is sealed again as v2 the next time it is saved.

import { RSA_OAEP, sealingKeys, type TKeyEnv } from "./keys";

const encoder = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const aesGcm = (iv: Uint8Array, additional: string) => ({
  name: "AES-GCM",
  iv,
  additionalData: encoder.encode(additional),
});

export const seal = async (env: TKeyEnv, purpose: string, bound: string, plain: string) => {
  const [key] = await sealingKeys(env);
  const valueKey = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"])) as CryptoKey;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    aesGcm(iv, JSON.stringify([purpose, bound])),
    valueKey,
    encoder.encode(plain)
  );
  const wrapped = await crypto.subtle.wrapKey("raw", valueKey, key!.publicKey, RSA_OAEP);
  return ["v2", key!.kid, b64(new Uint8Array(wrapped)), b64(iv), b64(new Uint8Array(data))].join(".");
};

const v1Key = async (sessionSecret: string, purpose: string) => {
  const base = await crypto.subtle.importKey("raw", encoder.encode(sessionSecret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(purpose) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
};

/** Throws when the value was not sealed for this purpose and row, or by a key the server holds. */
export const unseal = async (env: TKeyEnv, purpose: string, bound: string, sealed: string) => {
  const parts = sealed.split(".");
  let plain: ArrayBuffer;
  if (parts[0] === "v2") {
    const [, kid, wrapped = "", iv = "", data = ""] = parts;
    const key = (await sealingKeys(env)).find((candidate) => candidate.kid === kid);
    if (!key) throw new Error("sealed with an unknown key");
    const valueKey = await crypto.subtle.unwrapKey("raw", unb64(wrapped), key.privateKey, RSA_OAEP, "AES-GCM", false, [
      "decrypt",
    ]);
    plain = await crypto.subtle.decrypt(aesGcm(unb64(iv), JSON.stringify([purpose, bound])), valueKey, unb64(data));
  } else {
    const [iv = "", data = ""] = parts;
    plain = await crypto.subtle.decrypt(
      aesGcm(unb64(iv), bound),
      await v1Key(env.SESSION_SECRET, purpose),
      unb64(data)
    );
  }
  return new TextDecoder().decode(plain);
};
