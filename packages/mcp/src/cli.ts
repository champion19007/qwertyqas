#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import * as readline from "node:readline";
import { FridayMcpClient } from "./client";

const baseUrl = process.env.QWERTYQAS_URL || process.env.PLANE_URL || "http://127.0.0.1:8787";
const apiToken = process.env.QWERTYQAS_API_TOKEN || process.env.PLANE_API_KEY || "";

if (!apiToken) {
  process.stderr.write(
    "Error: QWERTYQAS_API_TOKEN environment variable is required.\n" +
      "Example: QWERTYQAS_API_TOKEN=qq_... qwertyqas-mcp\n"
  );
  process.exit(1);
}

const client = new FridayMcpClient({ baseUrl, apiToken });

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  try {
    const rpc = JSON.parse(trimmed);
    const result = await client.forwardRpc(rpc);
    if (result !== null && result !== undefined) {
      process.stdout.write(JSON.stringify(result) + "\n");
    }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Parse error: ${msg}` },
      }) + "\n"
    );
  }
});
