// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Runs the whole edge app on this computer: the web app built for the edge backend, served by
// the Worker under `wrangler dev`, with its Durable Objects and R2 simulated locally. No
// Cloudflare account is needed. Data is kept in apps/edge/.wrangler/state between runs.
//
//   pnpm --filter=edge dev:local            build the web app, then start the Worker
//   pnpm --filter=edge dev:local --no-build start the Worker with the last build
//
// Then open http://127.0.0.1:8787 and sign up. Sign-in emails are printed in this terminal.

import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const edge = dirname(fileURLToPath(import.meta.url));
const root = join(edge, "..", "..");
const port = process.env.PORT ?? "8787";
const origin = `http://127.0.0.1:${port}`;

const run = (command, args, options) =>
  new Promise((resolve, reject) => {
    // shell: needed on Windows to find pnpm.cmd and npx.cmd.
    const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32", ...options });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with ${code}`));
    });
  });

// A local session secret and RSA keys, made once. .dev.vars is git-ignored; these values are only for this computer.
const devVars = join(edge, ".dev.vars");
if (!existsSync(devVars)) {
  const example = readFileSync(join(edge, ".dev.vars.example"), "utf8");
  writeFileSync(
    devVars,
    example.replace(/^SESSION_SECRET=.*$/m, `SESSION_SECRET=${randomBytes(48).toString("base64")}`)
  );
  console.log("Created apps/edge/.dev.vars with a new local SESSION_SECRET.");
}
// Base64 PKCS#8 on one line, which src/keys.ts reads like a PEM.
const rsaKey = () =>
  generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64");
for (const name of ["RSA_SIGNING_KEY", "RSA_SEALING_KEY"]) {
  const vars = readFileSync(devVars, "utf8");
  if (new RegExp(`^${name}=[^\\r\\n]+`, "m").test(vars)) continue;
  // An empty line from the example is dropped; a .dev.vars from before the keys gets the line added.
  writeFileSync(devVars, `${vars.replace(new RegExp(`^${name}=\\r?\\n`, "m"), "").trimEnd()}\n${name}=${rsaKey()}\n`);
  console.log(`Added a new local ${name} to apps/edge/.dev.vars.`);
}

if (!process.argv.includes("--no-build")) {
  console.log("Building the web app for the edge backend…");
  await run("pnpm", ["--filter=web", "build"], {
    cwd: root,
    env: { ...process.env, VITE_BACKEND: "edge", VITE_API_BASE_URL: "" },
  });
}

console.log(`\nStarting the Worker. Open ${origin} once it says "Ready".\n`);
await run(
  "npx",
  // --local: no remote bindings. Workers AI only runs on Cloudflare and would otherwise make wrangler
  // ask for an API token; locally the AI assistant is simply unavailable.
  [
    "wrangler",
    "dev",
    "--local",
    "--env",
    "preview",
    "--var",
    `APP_ORIGIN:${origin}`,
    "--ip",
    "127.0.0.1",
    "--port",
    port,
  ],
  { cwd: edge }
);
