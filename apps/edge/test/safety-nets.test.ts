// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- steps run in order */

// Rule 4 safety nets: exports, restores, the restore test and alerts.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { AuthDO } from "../src/auth/auth-do";
import { createMailer, MailDeliveryError, MailNotConfiguredError, type TMail } from "../src/auth/mailer";
import { authStub } from "../src/auth/stub";
import type { Env } from "../src/env";
import {
  checkErrors,
  checkUsage,
  isErrorSpike,
  MAX_ALERTS_PER_DAY,
  sendAlert,
  USAGE_METRICS,
  type TOpsDeps,
} from "../src/ops/alerts";
import {
  authBackupKey,
  exportDatabase,
  loadBackup,
  restoreDatabase,
  storeBackup,
  utcDay,
  workspaceBackupKey,
} from "../src/ops/backup";
import { runRestoreTest } from "../src/ops/restore-test";
import { runScheduled } from "../src/ops/scheduled";
import type { WorkspaceDO } from "../src/workspace/workspace-do";
import { callJson, connect, type TTestUser } from "./helpers";
import { expectCommitted, setupProject, uuid } from "./sync-helpers";

const makeInstanceAdmin = (user: TTestUser) =>
  runInDurableObject(authStub(env), (_instance, state) => {
    state.storage.sql.exec("UPDATE users SET is_instance_admin = 1 WHERE id = ?", user.id);
  });

/** Alert deps for a fixed, unique day, with captured mail. */
let dayCounter = 0;
const testDeps = (overrides: Partial<TOpsDeps> = {}) => {
  const sent: TMail[] = [];
  // Each test gets its own day so the once-a-day markers in R2 do not collide.
  const now = new Date(Date.UTC(2031, 0, 1 + dayCounter++, 3, 7));
  const deps: TOpsDeps = {
    fetch: () => Promise.reject(new Error("no network in tests")),
    now: () => now,
    mailer: async (m) => void sent.push(m),
    ...overrides,
  };
  return { deps, sent, now };
};

const withAlerts = (extra: Partial<Env> = {}): Env => ({ ...env, ALERT_EMAIL_TO: "ops@example.com", ...extra });

const counts = (stub: DurableObjectStub<WorkspaceDO>) =>
  runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    const n = (table: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n;
    return { work_items: n("work_items"), states: n("states"), members: n("members"), oplog: n("oplog") };
  });

describe("workspace export and restore", () => {
  it("exports every table to R2 with row counts, and restores them in place", async () => {
    const p = await setupProject();
    await makeInstanceAdmin(p.admin);
    for (let i = 0; i < 3; i++) await p.createItem(p.member, { name: `Item ${i}` });
    const before = await counts(p.stub);

    const exported = await callJson<{ key: string; counts: Record<string, number> }>(
      `/api/admin/workspaces/${p.workspace.slug}/backup`,
      { token: p.admin.token, body: {} }
    );
    expect(exported.status).toBe(200);
    expect(exported.body.key).toBe(workspaceBackupKey(p.workspace.id, utcDay(new Date())));
    expect(exported.body.counts).toMatchObject({ work_items: 3, members: 5 });
    const listed = await callJson<{ backups: { date: string }[] }>(
      `/api/admin/workspaces/${p.workspace.slug}/backups`,
      {
        token: p.admin.token,
      }
    );
    expect(listed.body.backups.map((b) => b.date)).toContain(utcDay(new Date()));
    const stored = await loadBackup(env.FILES, exported.body.key);
    expect(stored).toMatchObject({ kind: "workspace", id: p.workspace.id });
    expect(Object.keys(stored!.tables)).not.toContain("_meta");

    // Work continues, then the workspace is restored to the export.
    await p.createItem(p.member, { name: "After the export" });
    const listener = await connect(p.workspace.slug, p.member);
    listener.client!.send({ type: "hello", clientId: "listener-0001" });
    await listener.client!.next((m) => m.type === "welcome");

    const restored = await callJson<{ expected: Record<string, number>; actual: Record<string, number> }>(
      `/api/admin/workspaces/${p.workspace.slug}/restore`,
      { token: p.admin.token, body: { date: utcDay(new Date()) } }
    );
    expect(restored.status).toBe(200);
    expect(restored.body.actual).toEqual(restored.body.expected);
    expect(await counts(p.stub)).toEqual(before);
    // Connected clients are told to reload.
    await listener.client!.next((m) => m.type === "resync");
  });

  it("makes clients that saw rolled-back operations reload, even after new ones", async () => {
    const p = await setupProject();
    await p.createItem(p.member);
    const exported = await runInDurableObject(p.stub, (instance: WorkspaceDO) => instance.writeBackup("2030-06-01"));
    if (!exported.ok) throw new Error(exported.code);
    const lost = await p.createItem(p.member);
    const lostSeq = expectCommitted(lost.result).ops.at(-1)!.op.seq;

    const restored = await runInDurableObject(p.stub, (instance: WorkspaceDO) =>
      instance.restoreBackup(workspaceBackupKey(p.workspace.id, "2030-06-01"), "replace")
    );
    expect(restored.ok).toBe(true);
    // New work after the restore gets numbers above the rolled-back ones.
    const next = expectCommitted((await p.createItem(p.member)).result).ops.at(-1)!.op;
    expect(next.seq).toBeGreaterThan(lostSeq);

    const { client } = await connect(p.workspace.slug, p.member);
    client!.send({ type: "hello", clientId: "stale-client-01", lastSeq: lostSeq });
    expect(await client!.next((m) => m.type === "welcome")).toMatchObject({ catchUp: "snapshot" });
    // A client from before the export still catches up from the log.
    const { client: older } = await connect(p.workspace.slug, p.member);
    older!.send({ type: "hello", clientId: "older-client-01", lastSeq: 1 });
    expect(await older!.next((m) => m.type === "welcome")).toMatchObject({ catchUp: "ops" });
  });

  it("refuses to restore another workspace's export, and only instance admins may restore", async () => {
    const a = await setupProject();
    const b = await setupProject();
    const written = await runInDurableObject(a.stub, (instance: WorkspaceDO) => instance.writeBackup("2030-06-02"));
    expect(written.ok).toBe(true);
    const wrong = await runInDurableObject(b.stub, (instance: WorkspaceDO) =>
      instance.restoreBackup(workspaceBackupKey(a.workspace.id, "2030-06-02"), "replace")
    );
    expect(wrong).toMatchObject({ ok: false, status: 409, code: "backup_is_for_another_workspace" });

    const notAdmin = await callJson(`/api/admin/workspaces/${a.workspace.slug}/restore`, {
      token: a.member.token,
      body: { date: "2030-06-02" },
    });
    expect(notAdmin.status).toBe(403);
    // A real workspace can never be wiped.
    expect(await runInDurableObject(a.stub, (instance: WorkspaceDO) => instance.wipe())).toMatchObject({
      ok: false,
      code: "refusing_to_wipe_a_workspace",
    });
  });

  it("restores an export taken before a column and a table were added", async () => {
    const p = await setupProject();
    await p.createItem(p.member, { name: "Old item" });
    const backup = await runInDurableObject(p.stub, (_instance, state) =>
      exportDatabase(state.storage.sql, { kind: "workspace", id: p.workspace.id, schemaVersion: 1 })
    );
    // Make it look older: no description_html column, no comments table.
    const items = backup.tables.work_items!;
    const dropped = items.columns.indexOf("description_html");
    items.columns.splice(dropped, 1);
    for (const row of items.rows) row.splice(dropped, 1);
    delete backup.tables.comments;
    await runInDurableObject(p.stub, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO comments (id, project_id, work_item_id, body_html, created_by, created_at, updated_at) SELECT ?, project_id, id, 'x', created_by, 1, 1 FROM work_items LIMIT 1",
        uuid()
      );
      restoreDatabase(state.storage, backup);
    });
    const rows = await p.sql("SELECT name, description_html FROM work_items");
    expect(rows).toEqual([{ name: "Old item", description_html: "" }]);
    expect(await p.sql("SELECT count(*) AS n FROM comments")).toEqual([{ n: 0 }]);
  });
});

describe("daily export on the alarm", () => {
  it("exports once a day, and a leftover scratch copy removes itself", async () => {
    const p = await setupProject();
    const key = workspaceBackupKey(p.workspace.id, utcDay(new Date()));
    await env.FILES.delete(key);
    expect(await runDurableObjectAlarm(p.stub)).toBe(true);
    const first = await env.FILES.head(key);
    expect(first).not.toBeNull();
    await runInDurableObject(p.stub, (_instance, state) => state.storage.setAlarm(Date.now() + 1000));
    await runDurableObjectAlarm(p.stub);
    expect((await env.FILES.head(key))?.uploaded.getTime()).toBe(first!.uploaded.getTime());

    // A scratch copy holding this workspace's data must never export into its folder.
    const scratch = env.WORKSPACE.get(env.WORKSPACE.idFromName(`restore-test-left-${uuid()}`));
    expect((await scratch.restoreBackup(key, "scratch")).ok).toBe(true);
    expect(await scratch.writeBackup("2030-01-01")).toMatchObject({ ok: false, code: "not_the_workspace_object" });
    await runInDurableObject(scratch, (_instance, state) => state.storage.setAlarm(Date.now() + 1000));
    await runDurableObjectAlarm(scratch);
    const left = await runInDurableObject(
      scratch,
      (_instance, state) =>
        state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sqlite_master WHERE name = 'work_items'").one()
          .n
    );
    expect(left).toBe(0);
  });
});

describe("account database export and restore", () => {
  it("restores users and the workspace list, and signs everyone out", async () => {
    // A separate AuthDO instance, so other tests' sessions are untouched.
    const auth = env.AUTH.get(env.AUTH.idFromName(`restore-test-auth-${uuid()}`)) as DurableObjectStub<AuthDO>;
    const signedUp = await auth.signup({
      email: "keep@example.com",
      password: "a-strong-password",
      allowSignup: true,
      clientIp: "t",
    });
    expect(signedUp.ok).toBe(true);
    const written = await auth.writeBackup("2030-07-01");
    expect(written.counts).toMatchObject({ users: 1, sessions: 1 });
    await auth.signup({ email: "later@example.com", password: "a-strong-password", allowSignup: true, clientIp: "t" });

    const restored = await auth.restoreBackup(authBackupKey("2030-07-01"));
    expect(restored.ok).toBe(true);
    expect(await auth.findUserByEmail("keep@example.com")).not.toBeNull();
    expect(await auth.findUserByEmail("later@example.com")).toBeNull();
    const sessions = await runInDurableObject(
      auth,
      (_instance, state) => state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM sessions").one().n
    );
    expect(sessions).toBe(0);
  });
});

describe("restore test", () => {
  const pick = async (workspaceId: string) => {
    const all = await authStub(env).listAllWorkspaces();
    const index = all.findIndex((w) => w.id === workspaceId);
    return () => (index + 0.5) / all.length;
  };

  it("restores a random workspace's newest export into a scratch object and compares row counts", async () => {
    const p = await setupProject();
    await p.createItem(p.member);
    await authStub(env).writeBackup();
    await runInDurableObject(p.stub, (instance: WorkspaceDO) => instance.writeBackup());
    const { deps, sent } = testDeps({ now: () => new Date() });
    const result = await runRestoreTest(withAlerts(), { ...deps, random: await pick(p.workspace.id) });
    expect(result).toMatchObject({ ok: true, problems: [], mismatches: [], workspace: { id: p.workspace.id } });
    expect(result.rows).toBeGreaterThan(0);
    expect(sent).toEqual([]);
    expect(await env.FILES.get(`backups/restore-tests/${result.day}.json`)).not.toBeNull();
  });

  it("alerts when a workspace has no recent export, or old exports were not cleared", async () => {
    const p = await setupProject();
    await runInDurableObject(p.stub, (instance: WorkspaceDO) => instance.writeBackup());
    // Twenty days later, the export is both stale and past the 14-day retention.
    const { deps, sent } = testDeps({ now: () => new Date(Date.now() + 20 * 24 * 60 * 60 * 1000) });
    const result = await runRestoreTest(withAlerts(), { ...deps, random: await pick(p.workspace.id) });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toMatch(/lifecycle rule/);
    expect(result.problems.join("\n")).toMatch(/No export of workspace/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("[Friday] Restore test failed");
  });

  it("runs from the hourly trigger only at 03:00 UTC", async () => {
    const { deps } = testDeps();
    const at3 = await runScheduled(env, { ...deps, now: () => new Date(Date.UTC(2031, 5, 1, 3, 7)) });
    expect(Object.keys(at3)).toEqual(["usage", "errors", "restore test", "storage recount"]);
    const at4 = await runScheduled(env, { ...deps, now: () => new Date(Date.UTC(2031, 5, 1, 4, 7)) });
    expect(Object.keys(at4)).toEqual(["usage", "errors"]);
    // Without the analytics token the checks are skipped, not failed.
    expect(at4.usage).toMatchObject({ skipped: expect.any(String) });
  });
});

describe("alerts", () => {
  it("sends each alert once a day, and at most ten a day", async () => {
    const { deps, sent } = testDeps();
    const target = withAlerts();
    expect(await sendAlert(target, "disk", "Disk", "text", deps)).toBe("sent");
    expect(await sendAlert(target, "disk", "Disk", "text", deps)).toBe("duplicate");
    for (let i = 1; i < MAX_ALERTS_PER_DAY; i++) await sendAlert(target, `other-${i}`, "Other", "text", deps);
    expect(await sendAlert(target, "one-too-many", "Late", "text", deps)).toBe("daily_cap");
    expect(sent).toHaveLength(MAX_ALERTS_PER_DAY);
    expect(sent[0]).toMatchObject({ to: "ops@example.com", subject: "[Friday] Disk" });
  });

  it("does not mark an alert as sent when sending fails, so the next check retries", async () => {
    const { deps } = testDeps({ mailer: () => Promise.reject(new Error("provider down")) });
    await expect(sendAlert(withAlerts(), "retry-me", "Retry", "text", deps)).rejects.toThrow("provider down");
    const sent: TMail[] = [];
    const retry = await sendAlert(withAlerts(), "retry-me", "Retry", "text", {
      ...deps,
      mailer: async (m) => void sent.push(m),
    });
    expect(retry).toBe("sent");
  });

  it("logs instead of sending when no recipient is set", async () => {
    const { deps, sent } = testDeps();
    expect(await sendAlert(env, "nobody", "Nobody", "text", deps)).toBe("not_configured");
    expect(sent).toEqual([]);
  });
});

type TReply = Record<string, unknown> | { errors: { message: string }[] };
const analytics = (reply: (query: string) => TReply) => {
  const queries: string[] = [];
  const fetcher = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string };
    queries.push(body.query);
    const answer = reply(body.query);
    const payload = "errors" in answer ? answer : { data: { viewer: { accounts: [answer] } } };
    return new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetcher, queries };
};

describe("usage and error checks", () => {
  const configured = withAlerts({ CF_ACCOUNT_ID: "acct", CF_ANALYTICS_TOKEN: "token" });

  it("alerts on each limit above 70% of the free plan, and only those", async () => {
    const { fetcher } = analytics((query) => {
      if (query.includes("workersInvocationsAdaptive"))
        return { workersInvocationsAdaptive: [{ sum: { requests: 75_000 } }] };
      if (query.includes("rowsWritten"))
        return { durableObjectsPeriodicGroups: [{ sum: { rowsWritten: 40_000 } }, { sum: { rowsWritten: 35_000 } }] };
      if (query.includes("r2OperationsAdaptiveGroups"))
        return {
          r2OperationsAdaptiveGroups: [
            { sum: { requests: 800_000 }, dimensions: { actionType: "PutObject" } },
            { sum: { requests: 9_000_000 }, dimensions: { actionType: "DeleteObject" } },
            { sum: { requests: 100 }, dimensions: { actionType: "GetObject" } },
          ],
        };
      const dataset = USAGE_METRICS.find((m) => query.includes(m.dataset))!.dataset;
      return { [dataset]: [] };
    });
    const { deps, sent } = testDeps({ fetch: fetcher });
    const result = await checkUsage(configured, deps);
    expect("failures" in result && result.failures).toEqual([]);
    expect(sent.map((m) => m.subject).toSorted()).toEqual([
      "[Friday] Durable Object SQL rows written at 75% of the free plan",
      "[Friday] R2 class A operations (writes, lists) at 80% of the free plan",
      "[Friday] Worker requests at 75% of the free plan",
    ]);
  });

  it("reports checks that cannot run, in one alert", async () => {
    const { fetcher } = analytics((query) =>
      query.includes("activeTime") ? { errors: [{ message: "unknown field activeTime" }] } : {}
    );
    const { deps, sent } = testDeps({ fetch: fetcher });
    const result = await checkUsage(configured, deps);
    expect("failures" in result && result.failures).toEqual(["do-duration: unknown field activeTime"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe("[Friday] Usage check is failing");
  });

  it("alerts on an error spike", async () => {
    expect(isErrorSpike({ requests: 1000, errors: 19 }, { requests: 1000, errors: 0 })).toBe(false);
    expect(isErrorSpike({ requests: 1000, errors: 60 }, { requests: 24_000, errors: 1200 })).toBe(true);
    expect(isErrorSpike({ requests: 10_000, errors: 30 }, { requests: 240_000, errors: 120 })).toBe(true);
    expect(isErrorSpike({ requests: 10_000, errors: 30 }, { requests: 240_000, errors: 720 })).toBe(false);

    const { fetcher } = analytics(() => ({
      lastHour: [{ sum: { requests: 400, errors: 50 } }],
      lastDay: [{ sum: { requests: 9_600, errors: 60 } }],
    }));
    const { deps, sent } = testDeps({ fetch: fetcher });
    expect(await checkErrors(configured, deps)).toMatchObject({ spike: true });
    expect(sent.map((m) => m.subject)).toEqual(["[Friday] Error spike"]);
  });
});

describe("email through Resend", () => {
  it("posts the message with the API key and sender", async () => {
    const requests: Request[] = [];
    const mailer = createMailer(
      { MAIL_MODE: "resend", RESEND_API_KEY: "re_test", MAIL_FROM: "Friday <noreply@example.com>" },
      () => undefined,
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new Request(input, init));
        return new Response("{}", { status: 200 });
      }) as typeof fetch
    );
    await mailer({ to: "a@example.com", subject: "Hi", text: "Body" });
    expect(requests[0]!.url).toBe("https://api.resend.com/emails");
    expect(requests[0]!.headers.get("authorization")).toBe("Bearer re_test");
    expect(await requests[0]!.json()).toEqual({
      from: "Friday <noreply@example.com>",
      to: ["a@example.com"],
      subject: "Hi",
      text: "Body",
    });
  });

  it("fails clearly when the provider refuses or is not configured", async () => {
    const refusing = createMailer(
      { MAIL_MODE: "resend", RESEND_API_KEY: "k", MAIL_FROM: "f@example.com" },
      () => undefined,
      (async () => new Response("{}", { status: 422 })) as typeof fetch
    );
    await expect(refusing({ to: "a@example.com", subject: "s", text: "t" })).rejects.toBeInstanceOf(MailDeliveryError);
    const missing = createMailer({ MAIL_MODE: "resend" }, () => undefined);
    await expect(missing({ to: "a@example.com", subject: "s", text: "t" })).rejects.toBeInstanceOf(
      MailNotConfiguredError
    );
  });
});

describe("export format", () => {
  it("round-trips through gzip, including blobs", async () => {
    const auth = env.AUTH.get(env.AUTH.idFromName(`format-${uuid()}`));
    const key = `backups/test/${uuid()}.json.gz`;
    await runInDurableObject(auth, async (_instance, state) => {
      state.storage.sql.exec("CREATE TABLE blobs (id INTEGER PRIMARY KEY, data BLOB)");
      // Runtime-internal tables (local dev adds __miniflare_do_name) stay out of exports.
      state.storage.sql.exec("CREATE TABLE __internal_test (x INTEGER)");
      state.storage.sql.exec("INSERT INTO blobs (data) VALUES (?)", new Uint8Array([0, 255, 7]).buffer);
      await storeBackup(
        env.FILES,
        key,
        exportDatabase(state.storage.sql, { kind: "auth", id: "global", schemaVersion: 2 }),
        () => true
      );
    });
    const backup = await loadBackup(env.FILES, key);
    expect(backup!.tables.blobs!.rows).toEqual([[1, { $b64: "AP8H" }]]);
    expect(Object.keys(backup!.tables).filter((name) => name.startsWith("_"))).toEqual([]);
  });
});
