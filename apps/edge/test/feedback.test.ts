// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Help > Send feedback (index.ts /api/feedback, auth-do.ts submitFeedback), operator alerts sent
// through the auth object's mailer, and invitations that say whether their email went out.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { authStub } from "../src/auth/stub";
import { sendAlert } from "../src/ops/alerts";
import { call, callJson, createWorkspace, signup, uniqueEmail, type TTestUser } from "./helpers";

const makeInstanceAdmin = (user: TTestUser) =>
  runInDurableObject(authStub(env), (_instance, state) => {
    state.storage.sql.exec("UPDATE users SET is_instance_admin = 1 WHERE id = ?", user.id);
  });

describe("feedback", () => {
  it("keeps what people send, emails it to the instance admins, and lists it for them only", async () => {
    const admin = await signup("feedback-admin");
    await makeInstanceAdmin(admin);
    const member = await signup("feedback-member");

    const sent = await callJson<{ id: string }>("/api/feedback", {
      token: member.token,
      body: {
        kind: "bug",
        message: "=HYPERLINK(evil) The board will not load",
        page: "/acme/projects/",
        workspaceSlug: "acme",
      },
    });
    expect(sent.status).toBe(201);
    const mail = await authStub(env).capturedMail(admin.email);
    expect(mail.at(-1)).toMatchObject({ subject: `Friday feedback (bug) from ${member.email}` });
    expect(mail.at(-1)!.body).toContain("The board will not load");

    expect((await call("/api/admin/feedback", { token: member.token })).status).toBe(403);
    const listed = await callJson<{ feedback: { email: string; kind: string; workspace_slug: string }[] }>(
      "/api/admin/feedback",
      { token: admin.token }
    );
    expect(listed.body.feedback.find((f) => f.email === member.email)).toMatchObject({
      kind: "bug",
      workspace_slug: "acme",
    });
    // In a spreadsheet the message stays text, never a formula.
    const csv = await (await call("/api/admin/feedback?format=csv", { token: admin.token })).text();
    expect(csv).toContain(`"'=HYPERLINK(evil) The board will not load"`);
  });

  it("refuses an empty message, an unknown kind, and people who are not signed in", async () => {
    const member = await signup("feedback-checks");
    const send = (body: Record<string, unknown>) => call("/api/feedback", { token: member.token, body });
    expect((await send({ kind: "bug", message: "   " })).status).toBe(400);
    expect((await send({ kind: "rant", message: "Hello" })).status).toBe(400);
    expect((await call("/api/feedback", { body: { kind: "idea", message: "Hello" } })).status).toBe(401);
  });
});

describe("operator alerts", () => {
  it("go out through the auth object's mailer, which holds the production sender", async () => {
    const recipient = uniqueEmail("ops");
    const result = await sendAlert({ ...env, ALERT_EMAIL_TO: recipient }, `via-auth-${recipient}`, "Disk", "text", {
      fetch: () => Promise.reject(new Error("no network in tests")),
      now: () => new Date(Date.UTC(2032, 5, 1)),
    });
    expect(result).toBe("sent");
    expect((await authStub(env).capturedMail(recipient)).at(-1)).toMatchObject({ subject: "[Friday] Disk" });
  });
});

describe("invitations", () => {
  it("say whether their email went out, and the email links to sign-up with the address", async () => {
    const admin = await signup("inviter");
    const workspace = await createWorkspace(admin, "invites");
    const email = uniqueEmail("newcomer");
    const made = await callJson<{ invitation: { emailSent: boolean } }>(`/api/workspaces/${workspace.slug}/invites`, {
      token: admin.token,
      body: { email, role: 15 },
    });
    expect(made.body.invitation.emailSent).toBe(true);
    expect((await authStub(env).capturedMail(email)).at(-1)!.body).toContain(
      `/sign-up?email=${encodeURIComponent(email)}`
    );
  });
});
