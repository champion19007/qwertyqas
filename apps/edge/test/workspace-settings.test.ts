// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Settings > General: renaming and deleting a workspace (workspace-do.ts, auth-do.ts).

import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { call, callJson, signup, uniqueEmail } from "./helpers";
import { expectCommitted, op, setupProject, uuid } from "./sync-helpers";

afterEach(() => vi.restoreAllMocks());

describe("renaming a workspace", () => {
  it("lets admins rename it everywhere, and refuses others and blank names", async () => {
    const p = await setupProject();
    const path = `/api/workspaces/${p.workspace.slug}`;
    expect((await call(path, { method: "PATCH", token: p.member.token, body: { name: "Mine now" } })).status).toBe(403);
    expect(await callJson(path, { method: "PATCH", token: p.admin.token, body: { name: "   " } })).toMatchObject({
      status: 400,
      body: { error: "invalid_name" },
    });

    const renamed = await callJson<{ workspace: { name: string; slug: string } }>(path, {
      method: "PATCH",
      token: p.admin.token,
      body: { name: "  Acme Labs " },
    });
    expect(renamed.body.workspace).toMatchObject({ name: "Acme Labs", slug: p.workspace.slug });
    // Every member's workspace list shows the new name.
    const listed = await callJson<{ workspaces: { slug: string; name: string }[] }>("/api/workspaces", {
      token: p.member.token,
    });
    expect(listed.body.workspaces.find((w) => w.slug === p.workspace.slug)?.name).toBe("Acme Labs");
  });

  it("lets admins switch the workspace mode for everyone, and refuses others and unknown modes", async () => {
    const p = await setupProject();
    const path = `/api/workspaces/${p.workspace.slug}`;
    const modeOf = async (token: string) =>
      (
        await callJson<{ workspaces: { slug: string; mode: string }[] }>("/api/workspaces", { token })
      ).body.workspaces.find((w) => w.slug === p.workspace.slug)?.mode;
    expect(await modeOf(p.member.token)).toBe("combined");
    expect((await call(path, { method: "PATCH", token: p.member.token, body: { mode: "startup" } })).status).toBe(403);
    expect(await callJson(path, { method: "PATCH", token: p.admin.token, body: { mode: "huge" } })).toMatchObject({
      status: 400,
      body: { error: "invalid_mode" },
    });
    const switched = await callJson<{ workspace: { mode: string } }>(path, {
      method: "PATCH",
      token: p.admin.token,
      body: { mode: "enterprise" },
    });
    expect(switched.body.workspace.mode).toBe("enterprise");
    // Every member's list shows the new mode.
    expect(await modeOf(p.member.token)).toBe("enterprise");
  });

  it("takes the mode chosen when a workspace is created, and refuses an unknown one", async () => {
    const owner = await signup("mode-owner");
    const slug = `mode-${uuid().slice(0, 8)}`;
    const created = await callJson<{ workspace: { mode: string } }>("/api/workspaces", {
      token: owner.token,
      body: { slug, name: "Simple team", mode: "startup" },
    });
    expect(created.status).toBe(201);
    expect(created.body.workspace.mode).toBe("startup");
    const listed = await callJson<{ workspaces: { slug: string; mode: string }[] }>("/api/workspaces", {
      token: owner.token,
    });
    expect(listed.body.workspaces.find((w) => w.slug === slug)?.mode).toBe("startup");
    expect(
      await callJson("/api/workspaces", {
        token: owner.token,
        body: { slug: `mode-${uuid().slice(0, 8)}`, name: "Bad", mode: "huge" },
      })
    ).toMatchObject({ status: 400, body: { error: "invalid_mode" } });
  });

  it("counts each workspace's members in the list (the switcher shows it)", async () => {
    const p = await setupProject();
    const members = await callJson<{ members: unknown[] }>(`/api/workspaces/${p.workspace.slug}/members`, {
      token: p.admin.token,
    });
    const listed = await callJson<{ workspaces: { slug: string; memberCount: number }[] }>("/api/workspaces", {
      token: p.member.token,
    });
    expect(members.body.members.length).toBeGreaterThan(1);
    expect(listed.body.workspaces.find((w) => w.slug === p.workspace.slug)?.memberCount).toBe(
      members.body.members.length
    );
  });
});

describe("deleting a workspace", () => {
  it("lets only admins delete, then removes it, its files, invites and people's data for it, keeping a backup", async () => {
    const p = await setupProject();
    const path = `/api/workspaces/${p.workspace.slug}`;
    const id = p.workspace.id;
    await env.FILES.put(`ws/${id}/upload/a.txt`, "attachment");
    await call(`${path}/invites`, { token: p.admin.token, body: { email: uniqueEmail("later"), role: 15 } });
    const put = (key: string) =>
      call(`/api/users/me/data/${encodeURIComponent(key)}`, {
        method: "PUT",
        token: p.admin.token,
        body: { value: "[]" },
      });
    await put(`quick-links:${id}`);
    await put("quick-links:some-other-workspace");

    expect((await call(path, { method: "DELETE", token: p.member.token })).status).toBe(403);
    expect((await call(path, { method: "DELETE", token: p.admin.token })).status).toBe(204);

    // Gone for everyone, and the name can be used again.
    expect((await call(path, { token: p.admin.token })).status).toBe(404);
    expect((await call(`${path}/members`, { token: p.member.token })).status).toBe(404);
    const listed = await callJson<{ workspaces: { id: string }[] }>("/api/workspaces", { token: p.member.token });
    expect(listed.body.workspaces.map((w) => w.id)).not.toContain(id);
    // Files are removed; the final export stays with the backups.
    expect((await env.FILES.list({ prefix: `ws/${id}/` })).objects).toEqual([]);
    expect((await env.FILES.list({ prefix: `backups/workspaces/${id}/` })).objects.length).toBe(1);
    // Data for this workspace is forgotten; data for others is kept.
    const read = (key: string) =>
      callJson<{ value: string | null }>(`/api/users/me/data/${encodeURIComponent(key)}`, { token: p.admin.token });
    expect((await read(`quick-links:${id}`)).body.value).toBeNull();
    expect((await read("quick-links:some-other-workspace")).body.value).toBe("[]");

    const again = await callJson<{ workspace: { slug: string } }>("/api/workspaces", {
      token: (await signup("again")).token,
      body: { slug: p.workspace.slug, name: "Fresh start" },
    });
    expect(again.status).toBe(201);
  });

  it("deletes nothing if the final backup cannot be written", async () => {
    const p = await setupProject();
    const path = `/api/workspaces/${p.workspace.slug}`;
    vi.spyOn(env.FILES, "put").mockRejectedValue(new Error("R2 is down"));
    expect(await callJson(path, { method: "DELETE", token: p.admin.token })).toMatchObject({
      status: 503,
      body: { error: "backup_failed" },
    });
    vi.restoreAllMocks();
    expect((await call(path, { token: p.admin.token })).status).toBe(200);
    expect((await p.sql("SELECT count(*) AS n FROM projects"))[0]!.n).toBe(1);
  });
});

/** A change the server turned down with this status, whatever the reason given. */
const refused = (result: unknown, status: number) => expect(result).toMatchObject({ kind: "rejected", status });

describe("project archive, module links, logo and reserved names", () => {
  it("lets project admins archive a project, with the server's time, but not members", async () => {
    const p = await setupProject();
    refused(await p.run(p.member2, op("project", "update", p.projectId, { archived_at: 5 })), 403);
    expectCommitted(await p.run(p.member, op("project", "update", p.projectId, { archived_at: 5 })));
    const [row] = await p.sql("SELECT archived_at FROM projects WHERE id = ?", p.projectId);
    expect(Number(row!.archived_at)).toBeGreaterThan(1_000_000_000);
    expectCommitted(await p.run(p.member, op("project", "update", p.projectId, { archived_at: null })));
    expect((await p.sql("SELECT archived_at FROM projects WHERE id = ?", p.projectId))[0]!.archived_at).toBeNull();
  });

  it("keeps only well-formed module links", async () => {
    const p = await setupProject();
    const moduleId = uuid();
    expectCommitted(
      await p.run(p.member, op("module", "create", moduleId, { project_id: p.projectId, name: "Launch" }))
    );
    const link = (url: string) => ({ id: uuid(), title: "Spec", url, created_by: p.member.id, created_at: 1 });
    expectCommitted(
      await p.run(p.member, op("module", "update", moduleId, { links: [link("https://example.com/spec")] }))
    );
    expect(
      JSON.parse(String((await p.sql("SELECT links FROM modules WHERE id = ?", moduleId))[0]!.links))
    ).toHaveLength(1);
    refused(await p.run(p.member, op("module", "update", moduleId, { links: [link("javascript:alert(1)")] })), 400);
    const tooMany = Array.from({ length: 51 }, () => link("https://example.com/x"));
    refused(await p.run(p.member, op("module", "update", moduleId, { links: tooMany })), 400);
  });

  it("sets the workspace logo to its own upload only, for admins", async () => {
    const p = await setupProject();
    const path = `/api/workspaces/${p.workspace.slug}`;
    const own = `/api/assets/v2/workspaces/${p.workspace.slug}/abc/`;
    expect((await call(path, { method: "PATCH", token: p.member.token, body: { logoUrl: own } })).status).toBe(403);
    expect(
      await callJson(path, {
        method: "PATCH",
        token: p.admin.token,
        body: { logoUrl: "https://evil.example/logo.png" },
      })
    ).toMatchObject({ status: 400, body: { error: "invalid_logo" } });
    const saved = await callJson<{ workspace: { logoUrl: string; name: string } }>(path, {
      method: "PATCH",
      token: p.admin.token,
      body: { logoUrl: own },
    });
    expect(saved.body.workspace).toMatchObject({ logoUrl: own, name: p.workspace.name });
    const listed = await callJson<{ workspaces: { slug: string; logoUrl: string }[] }>("/api/workspaces", {
      token: p.member.token,
    });
    expect(listed.body.workspaces.find((w) => w.slug === p.workspace.slug)?.logoUrl).toBe(own);
  });

  it("never lets a workspace take an address the server answers itself", async () => {
    const ana = await signup("ana");
    for (const slug of ["spaces", "api"])
      // oxlint-disable-next-line no-await-in-loop -- each refusal checked on its own
      expect(await callJson("/api/workspaces", { token: ana.token, body: { slug, name: "Taken" } })).toMatchObject({
        status: 400,
        body: { error: "slug_reserved" },
      });
  });
});
