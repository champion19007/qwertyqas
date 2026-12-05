# RSA keys

The edge Worker (`apps/edge`) holds two RSA private keys as Worker secrets. Each key's public half is
derived from it, so there is nothing else to configure. The code is in `apps/edge/src/keys.ts`.

| Secret            | What it does                                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RSA_SIGNING_KEY` | Signs session tokens (JWT, RS256) and outgoing webhooks (Settings > Webhooks). Its public half is published at `<APP_ORIGIN>/.well-known/jwks.json`.                                                                                                                                    |
| `RSA_SEALING_KEY` | Encrypts stored secrets (webhook addresses and secrets, Slack addresses, Gmail refresh tokens, single sign-on client secrets). Each value has its own random AES-256-GCM key, wrapped with this key's public half (RSA-OAEP, SHA-256), so only the private key can open it (`seal.ts`). |

Optional, for rotation: `RSA_SIGNING_KEY_PREVIOUS` and `RSA_SEALING_KEY_PREVIOUS`.

Both keys are required: without them nobody can sign in and nothing can be sealed. `SESSION_SECRET`
stays too (see "Switching over" below).

## Make and set the keys

A key is an RSA private key of at least 2048 bits in PKCS#8 form. Any of these is accepted:

- a PEM file (`-----BEGIN PRIVATE KEY-----`);
- the same PEM on one line with `\n`;
- the base64 body without the header lines;
- a private JWK.

A PKCS#1 key (`-----BEGIN RSA PRIVATE KEY-----`) is not accepted. Use two different keys: one to sign,
one to seal.

This makes a new key and sets it without writing it to a file. It works in PowerShell and bash; run
it from the repository root:

```sh
node -e "process.stdout.write(require('crypto').generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'der'}).toString('base64'))" | pnpm --filter=edge exec wrangler secret put RSA_SIGNING_KEY --env production
```

```sh
node -e "process.stdout.write(require('crypto').generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'der'}).toString('base64'))" | pnpm --filter=edge exec wrangler secret put RSA_SEALING_KEY --env production
```

Repeat with `--env preview` for the preview Worker, with its own keys. To keep a copy (for example in a
password manager), use OpenSSL and paste the file's contents:

```sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out signing.pem
```

Never commit a key, paste it in a chat, or put it in `wrangler.jsonc`.

**Local dev:** `pnpm --filter=edge dev:local` adds new keys to `apps/edge/.dev.vars`, which is
git-ignored. **Tests:** `apps/edge/vitest.config.ts` and `packages/edge-sync/test/e2e.test.ts` make
fresh keys on each run.

## Switching over

When this version is deployed, nobody is signed out and nothing stored stops working:

- **Session tokens:** new sign-ins get RS256 tokens. Tokens signed with `SESSION_SECRET` before the
  switch (they start with `v1.`) are accepted until they expire, at most 30 days later.
  - Thirty days after the deploy, delete the `v1` branch in `verifySessionToken` (`auth/tokens.ts`).
    Until then, anyone who has `SESSION_SECRET` can still make a token that is accepted.
  - The trade-off: rejecting old tokens straight away would be safer, but it signs everyone out at once.
- **Stored secrets:** values sealed before the switch (no `v2.` prefix) are still opened with
  `SESSION_SECRET`. Each is sealed again with `RSA_SEALING_KEY` the next time it is saved. For example,
  editing a webhook re-seals it.
- **Webhooks:** every delivery still carries `X-Plane-Signature` (HMAC-SHA256 with the webhook's
  secret). It now also carries:
  - `X-Plane-Timestamp`: when it was sent, in seconds since 1970;
  - `X-Plane-Delivery`: an id that is new for every delivery;
  - `X-Plane-Signature-RSA`: the base64url RS256 signature of `<timestamp>.<delivery id>.<raw body>`;
  - `X-Plane-Signature-Kid`: which key in the JWKS made it.

  Keep the HMAC header until every receiver checks the RSA one.

`SESSION_SECRET` is still used for the two cases above. It also still derives the provider webhook
secrets (GitHub, GitLab, Bitbucket, Gogs). Those providers only support a shared secret, so RSA cannot
replace it there.

## Checking a webhook's RSA signature (receivers)

1. Fetch `<APP_ORIGIN>/.well-known/jwks.json` and cache it for a few minutes.
2. Pick the key whose `kid` equals `X-Plane-Signature-Kid`. If none matches, fetch the JWKS again,
   because the key may have been rotated.
3. Verify `X-Plane-Signature-RSA` (base64url) over `<X-Plane-Timestamp>.<X-Plane-Delivery>.<raw body>`
   with RSASSA-PKCS1-v1_5 and SHA-256. Use the body exactly as received, before parsing it.
4. Refuse a timestamp more than 5 minutes from your clock.
5. Refuse a delivery id you have already accepted. Keep the ids for at least the 5 minutes of step 4.

Steps 4 and 5 stop replays: anyone who captures a delivery cannot send it again later, and cannot
change its time or id without breaking the signature.

In Node:

```js
import { createPublicKey, verify } from "node:crypto";

const seen = new Map(); // delivery id -> time accepted; use a database or cache with several servers

async function checkDelivery(headers, rawBody) {
  const timestamp = headers["x-plane-timestamp"];
  const delivery = headers["x-plane-delivery"];
  if (!timestamp || !delivery || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  if (seen.has(delivery)) return false;
  const { keys } = await (await fetch(`${appOrigin}/.well-known/jwks.json`)).json();
  const jwk = keys.find((key) => key.kid === headers["x-plane-signature-kid"]);
  const ok =
    !!jwk &&
    verify(
      "sha256",
      Buffer.concat([Buffer.from(`${timestamp}.${delivery}.`), rawBody]),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(headers["x-plane-signature-rsa"], "base64url")
    );
  if (ok) seen.set(delivery, Date.now());
  return ok;
}
```

## Rotating a key

A key is named by its `kid`, the start of its RFC 7638 thumbprint, so the old and new keys can be held
side by side.

**Signing key:**

1. Copy the current `RSA_SIGNING_KEY` value into `RSA_SIGNING_KEY_PREVIOUS`, then set a new
   `RSA_SIGNING_KEY`. The JWKS now lists both keys:
   - new tokens and webhooks use the new key;
   - tokens signed with the old key still work.
2. After 30 days (the session lifetime), delete `RSA_SIGNING_KEY_PREVIOUS`:
   `pnpm --filter=edge exec wrangler secret delete RSA_SIGNING_KEY_PREVIOUS --env production`.

If the key leaked, skip the wait. Set the new key without a previous one: everyone is signed out
once, and receivers fetch the new JWKS.

**Sealing key:**

1. Copy the current `RSA_SEALING_KEY` value into `RSA_SEALING_KEY_PREVIOUS`, then set a new
   `RSA_SEALING_KEY`.
2. Values sealed with the old key still open. Each is sealed with the new key when it is next saved.
3. Keep `RSA_SEALING_KEY_PREVIOUS` until every stored secret has been saved again. There is no
   bulk re-seal yet.
