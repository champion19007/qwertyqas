/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Instance, user and workspace endpoints, answered from the edge API and this browser's
// preferences. Profile settings Plane keeps on the server (theme, last workspace, onboarding)
// are per-browser on edge for now.

import { notFound, route, type TEdgeContext } from "./router";
import { EdgeHttpError, type TEdgeMember, type TEdgeUser, type TEdgeWorkspace } from "./session";
import { timezoneList } from "./timezones";

const bodyOf = (body: unknown): Record<string, unknown> =>
  body && typeof body === "object" ? (body as Record<string, unknown>) : {};
const NOW = () => new Date().toISOString();

/** A refused invitation in words rather than the server's code. */
const INVITE_REFUSALS: Record<string, string> = {
  email_quota_exhausted: "today's email limit is reached; try again tomorrow",
  too_many_invitations: "this workspace has 100 invitations waiting already",
  invalid_email: "not a valid email address",
  admin_required: "only workspace admins can invite",
  already_a_member: "already in this workspace",
  has_account: "already has an account; add them by email instead",
  invalid_role: "that role does not exist",
};
const inviteRefusal = (error: EdgeHttpError) => {
  const code = String(error.data.error ?? "");
  return INVITE_REFUSALS[code] ?? code;
};

route("GET", "/api/instances", async (_request, context) => {
  const auth = await context.api
    .authConfig()
    .catch(() => ({ allowSignup: false, googleEnabled: false, githubEnabled: false }));
  return {
    instance: {
      id: "edge",
      instance_name: "Qwertyqas",
      is_setup_done: true,
      is_activated: true,
      is_signup_screen_visited: true,
      is_telemetry_enabled: false,
      is_support_required: false,
      is_verified: true,
      workspaces_exist: true,
      current_version: "edge",
      latest_version: "edge",
    },
    config: {
      // The sign-in screen hides "Sign up" when the Worker takes no new accounts.
      enable_signup: auth.allowSignup,
      is_workspace_creation_disabled: false,
      is_google_enabled: auth.googleEnabled,
      is_github_enabled: auth.githubEnabled,
      is_gitlab_enabled: false,
      is_gitea_enabled: false,
      is_magic_login_enabled: false,
      is_email_password_enabled: true,
      // Email goes out from the Worker (Gmail or Resend); "Forgot password" sends a sign-in link.
      is_smtp_configured: true,
      has_unsplash_configured: false,
      // The AI assistant runs on Workers AI (apps/edge index.ts), within its free daily allowance.
      has_llm_configured: true,
      is_self_managed: true,
      github_app_name: undefined,
      slack_client_id: undefined,
      posthog_api_key: undefined,
      posthog_host: undefined,
      // The Worker takes uploads up to 25 MB (apps/edge r2.ts MAX_UPLOAD_BYTES).
      file_size_limit: 26_214_400,
      app_base_url: undefined,
      space_base_url: undefined,
      admin_base_url: undefined,
    },
  };
});

// Django's sign-in forms ask for a CSRF token; edge uses a same-origin check instead.
route("GET", "/auth/get-csrf-token", () => ({ csrf_token: "edge" }));

// Edge does not reveal whether an address has an account. The form follows the page it is on.
route("POST", "/auth/email-check", (_r, context) => ({
  existing: !context.currentPath().startsWith("/sign-up"),
  status: "CREDENTIAL",
}));

// User

const toUser = (me: TEdgeUser, context: TEdgeContext) => ({
  id: me.id,
  email: me.email,
  display_name: me.displayName,
  first_name: me.displayName,
  last_name: "",
  avatar: me.avatarUrl ?? "",
  avatar_url: me.avatarUrl ?? "",
  cover_image_url: me.coverUrl || null,
  date_joined: NOW(),
  is_active: true,
  is_bot: false,
  is_email_verified: true,
  is_password_autoset: !me.hasPassword,
  is_tour_completed: true,
  mobile_number: null,
  last_workspace_id: context.prefs.get<string>("last_workspace_id") ?? "",
  user_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  username: me.email,
  last_login_medium: "email",
  theme: { theme: context.prefs.get<{ theme?: { theme?: string } }>("profile")?.theme?.theme ?? "system" },
});

const profileOf = (me: TEdgeUser, context: TEdgeContext) => ({
  id: me.id,
  user: me.id,
  role: undefined,
  last_workspace_id: context.prefs.get<string>("last_workspace_id"),
  theme: { theme: "system" },
  onboarding_step: { workspace_join: true, profile_complete: true, workspace_create: true, workspace_invite: true },
  is_onboarded: true,
  is_tour_completed: true,
  use_case: undefined,
  billing_address_country: undefined,
  billing_address: undefined,
  has_billing_address: false,
  has_marketing_email_consent: false,
  language: "en",
  start_of_the_week: 0,
  created_at: NOW(),
  updated_at: NOW(),
  ...context.prefs.get<object>("profile"),
});

route("GET", "/api/users/me", async (_r, context) => toUser(await context.api.me(), context));
route("GET", "/api/users/me/instance-admin", async (_r, context) => ({
  is_instance_admin: (await context.api.me()).isInstanceAdmin,
}));

/**
 * "Forgot password": emails a one-time sign-in link. Signed in by it, the person sets a new
 * password in their profile without the old one (apps/edge auth-do.ts).
 */
route("POST", "/auth/forgot-password", async (request, context) => {
  const email = String(bodyOf(request.body).email ?? "").trim();
  if (!email) throw new EdgeHttpError(400, { error: "Enter your email address." });
  await context.api.requestSignInLink(email);
  return { message: "If that address has an account, a sign-in link is on its way." };
});
route("GET", "/api/users/me/profile", async (_r, context) => profileOf(await context.api.me(), context));
route("PATCH", "/api/users/me/profile", async (request, context) => {
  context.prefs.set("profile", { ...context.prefs.get<object>("profile"), ...bodyOf(request.body) });
  return profileOf(await context.api.me(), context);
});
// Settings > Deactivate account. The server refuses while you are a workspace's only admin; the
// dialog shows `error`, so it names those workspaces.
route("DELETE", "/api/users/me", async (_r, context) => {
  try {
    await context.api.deleteMe();
  } catch (error) {
    if (error instanceof EdgeHttpError && error.data.error === "sole_admin") {
      const names = (error.data.workspaces as string[] | undefined)?.join(", ") ?? "a workspace";
      throw new EdgeHttpError(409, {
        error: `You are the only admin of ${names}. Make someone else an admin there, or delete it, first.`,
      });
    }
    throw error;
  }
  return null;
});

// The profile form sends first, last and display names; edge keeps one name, so whichever of them
// the person changed becomes it.
route("PATCH", "/api/users/me", async (request, context) => {
  const me = await context.api.me();
  const input = bodyOf(request.body);
  const full = [input.first_name, input.last_name]
    .filter((v) => typeof v === "string")
    .join(" ")
    .trim();
  const display = typeof input.display_name === "string" ? input.display_name.trim() : "";
  const name = [display, full].find((candidate) => candidate && candidate !== me.displayName);
  let user = name ? await context.api.renameMe(name) : me;
  // Picture and cover: the form sends the uploaded image's address, or null/"" to remove it.
  const images: { avatarUrl?: string; coverUrl?: string } = {};
  if ("avatar_url" in input && (input.avatar_url ?? "") !== (me.avatarUrl ?? ""))
    images.avatarUrl = String(input.avatar_url ?? "");
  if ("cover_image_url" in input && (input.cover_image_url ?? "") !== (me.coverUrl ?? ""))
    images.coverUrl = String(input.cover_image_url ?? "");
  if (Object.keys(images).length > 0) user = await context.api.setMyImages(images);
  return toUser(user, context);
});

route("GET", "/api/users/me/settings", async (_r, context) => {
  const me = await context.api.me();
  const workspaces = await context.api.workspaces();
  const lastSlug = context.prefs.get<string>("last_workspace_slug");
  const last = workspaces.find((w) => w.slug === lastSlug) ?? workspaces[0];
  return {
    id: me.id,
    email: me.email,
    workspace: {
      last_workspace_id: last?.id,
      last_workspace_slug: last?.slug,
      last_workspace_name: last?.name,
      last_workspace_logo: undefined,
      fallback_workspace_id: workspaces[0]?.id,
      fallback_workspace_slug: workspaces[0]?.slug,
      invites: 0,
    },
  };
});

// Workspaces

const toWorkspace = (workspace: TEdgeWorkspace) => ({
  id: workspace.id,
  slug: workspace.slug,
  name: workspace.name,
  url: "",
  logo_url: workspace.logoUrl || null,
  owner: {},
  created_at: NOW(),
  updated_at: NOW(),
  created_by: "",
  updated_by: "",
  organization_size: "",
  timezone: "UTC",
  role: workspace.role,
  total_members: workspace.memberCount ?? 0,
  mode: workspace.mode ?? "combined",
});

route("GET", "/api/users/me/workspaces", async (_r, context) => (await context.api.workspaces()).map(toWorkspace));
route("GET", "/api/users/me/workspaces/invitations", () => []);

route("GET", "/api/workspaces/:slug", async (_r, context, { slug }) => {
  const workspace = (await context.api.workspaces()).find((w) => w.slug === slug) ?? notFound("workspace");
  context.prefs.set("last_workspace_slug", workspace.slug);
  context.prefs.set("last_workspace_id", workspace.id);
  return toWorkspace(workspace);
});

route("POST", "/api/workspaces", async (request, context) => {
  const body = bodyOf(request.body);
  // The answer to "does your team work in sprints?" (lib/workspace-mode.ts), when the form sent one.
  const mode = typeof body.mode === "string" ? body.mode : undefined;
  const workspace = await context.api.createWorkspace(String(body.slug ?? ""), String(body.name ?? ""), mode);
  return toWorkspace(workspace);
});

// Taken slugs can only be checked by trying; creation reports a clash.
route("GET", "/api/workspace-slug-check", () => ({ status: true }));

const toMember = (member: TEdgeMember) => ({
  id: member.userId,
  member: {
    id: member.userId,
    display_name: member.displayName,
    first_name: member.displayName,
    last_name: "",
    avatar: member.avatarUrl ?? "",
    avatar_url: member.avatarUrl ?? "",
    email: member.email,
    is_bot: false,
  },
  role: member.role,
  display_name: member.displayName,
  email: member.email,
  is_active: true,
});

route("GET", "/api/workspaces/:slug/members", async (_r, context, { slug }) =>
  (await context.api.members(slug!)).map(toMember)
);

// Removing a picture: the file goes when the profile stops pointing at it (PATCH /api/users/me).
route("DELETE", "/api/assets/v2/user-assets/:assetId", () => null);

// Settings > Members: change a role or remove someone (admins), or leave. The server checks who
// may do what, such as keeping at least one admin (apps/edge workspace/permissions.ts).
route("PATCH", "/api/workspaces/:slug/members/:userId", async (request, context, { slug, userId }) =>
  toMember(await context.api.updateMemberRole(slug!, userId!, Number(bodyOf(request.body).role)))
);
route("DELETE", "/api/workspaces/:slug/members/:userId", async (_r, context, { slug, userId }) => {
  await context.api.removeMember(slug!, userId!);
  return null;
});
route("POST", "/api/workspaces/:slug/members/leave", async (_r, context, { slug }) => {
  await context.api.leaveWorkspace(slug!);
  return null;
});

// Settings > General: rename the workspace, or delete it (admins).
route("PATCH", "/api/workspaces/:slug", async (request, context, { slug }) => {
  const input = bodyOf(request.body);
  const changes: { name?: string; logoUrl?: string; mode?: string } = {};
  if (typeof input.name === "string") changes.name = input.name;
  if (typeof input.mode === "string") changes.mode = input.mode;
  // The logo is the uploaded image's address; null or "" removes it.
  if ("logo_url" in input) changes.logoUrl = typeof input.logo_url === "string" ? input.logo_url : "";
  const workspace =
    Object.keys(changes).length > 0
      ? await context.api.updateWorkspace(slug!, changes)
      : ((await context.api.workspaces()).find((w) => w.slug === slug) ?? notFound("workspace"));
  return toWorkspace(workspace);
});
route("DELETE", "/api/workspaces/:slug", async (_r, context, { slug }) => {
  await context.api.deleteWorkspace(slug!);
  return null;
});

// The invite dialog: people with an account are added straight away; anyone else gets an email
// invitation and joins when they sign up (apps/edge/src/index.ts).
route("GET", "/api/workspaces/:slug/invitations", async (_r, context, { slug }) => {
  const workspace = (await context.api.workspaces()).find((w) => w.slug === slug);
  if (!workspace || workspace.role < 20) return [];
  return (await context.api.invitations(slug!)).map((invitation) => ({
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    accepted: false,
    responded_at: null,
    message: "",
    token: "",
    invite_link: "",
    created_at: new Date(invitation.createdAt * 1000).toISOString(),
    created_by: invitation.invitedBy,
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, logo_url: "" },
  }));
});
route("PATCH", "/api/workspaces/:slug/invitations/:invitationId", async (request, context, { slug, invitationId }) => {
  const role = Number(bodyOf(request.body).role);
  await context.api.updateInvitationRole(slug!, invitationId!, role);
  return { id: invitationId, role };
});
route("DELETE", "/api/workspaces/:slug/invitations/:invitationId", async (_r, context, { slug, invitationId }) => {
  await context.api.cancelInvitation(slug!, invitationId!);
  return null;
});
route("POST", "/api/workspaces/:slug/invitations", async (request, context, { slug }) => {
  const emails = bodyOf(request.body).emails;
  const failed: string[] = [];
  const notEmailed: string[] = [];
  for (const entry of Array.isArray(emails) ? (emails as { email?: string; role?: number }[]) : []) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time, each checked by the server
      await context.api.addMember(slug!, String(entry.email ?? ""), Number(entry.role ?? 15));
    } catch (error) {
      if (!(error instanceof EdgeHttpError)) throw error;
      if (error.status === 404) {
        // No account yet: invite by email instead.
        try {
          // oxlint-disable-next-line no-await-in-loop -- one person at a time
          const { emailSent } = await context.api.inviteByEmail(
            slug!,
            String(entry.email ?? ""),
            Number(entry.role ?? 15)
          );
          if (!emailSent) notEmailed.push(String(entry.email));
          continue;
        } catch (inviteError) {
          if (!(inviteError instanceof EdgeHttpError)) throw inviteError;
          failed.push(`${entry.email} (${inviteRefusal(inviteError)})`);
          continue;
        }
      }
      failed.push(`${entry.email} (${inviteRefusal(error)})`);
    }
  }
  if (failed.length > 0) {
    throw new EdgeHttpError(400, {
      error: `Could not add: ${failed.join(", ")}.`,
    });
  }
  // The invitation stands; they join as soon as they sign up with that address.
  if (notEmailed.length > 0) {
    return {
      email_not_sent: true,
      message: `No email could be sent to ${notEmailed.join(", ")}. Send them this link to sign up with that address: ${globalThis.location?.origin ?? ""}/sign-up`,
    };
  }
  return { message: "Members added or invited" };
});

route("GET", "/api/workspaces/:slug/workspace-members/me", async (_r, context, { slug }) => {
  const me = await context.api.me();
  const workspace = (await context.api.workspaces()).find((w) => w.slug === slug);
  if (!workspace) throw new EdgeHttpError(403, { error: "not_a_member" });
  return {
    id: me.id,
    member: me.id,
    workspace: workspace.id,
    role: workspace.role,
    company_role: null,
    view_props: {},
    default_props: {},
    draft_issue_count: 0,
    created_at: NOW(),
    updated_at: NOW(),
    created_by: me.id,
    updated_by: me.id,
  };
});

// Features not on edge yet
// Answered empty so the screens around them work; each gains real data in its phase.

// Stock cover images need an Unsplash key, which edge does not have; uploads still work.
route("GET", "/api/unsplash", () => []);
// Settings > Notifications: which kinds of email digest this person gets (stored on the server).
route("GET", "/api/users/me/notification-preferences", (_r, context) => context.api.emailPreferences());
route("PATCH", "/api/users/me/notification-preferences", (request, context) =>
  context.api.setEmailPreferences((request.body ?? {}) as Record<string, unknown>)
);
route("GET", "/api/timezones", () => timezoneList());

// AI assistant

const AI_ERRORS: Record<string, string> = {
  ai_resting: "The AI assistant has done enough for now. Try again in a while.",
  ai_unavailable: "The AI assistant is not available here.",
};

const askAi = async (context: TEdgeContext, slug: string, prompt: string, about?: string) => {
  try {
    return await context.api.askAi(slug, prompt, about);
  } catch (error) {
    if (error instanceof EdgeHttpError) {
      const code = String(error.data.error ?? "");
      throw new EdgeHttpError(error.status, { error: AI_ERRORS[code] ?? code });
    }
    throw error;
  }
};

/**
 * The editor inserts response_html as is: the AI's text is escaped first, then simple Markdown
 * (paragraphs, line breaks, "- " lists, **bold**) becomes HTML, so nothing it says can run.
 */
const boldOf = (line: string) => line.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

export const aiTextToHtml = (text: string) => {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  return escaped
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n").filter((line) => line.trim() !== "");
      if (lines.length > 0 && lines.every((line) => /^\s*[-*] /.test(line)))
        return `<ul>${lines.map((line) => `<li>${boldOf(line.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
      return lines.length > 0 ? `<p>${lines.map(boldOf).join("<br>")}</p>` : "";
    })
    .join("");
};

// Plane sends the instruction as `task` and the content it is about as `prompt`.
route("POST", "/api/workspaces/:slug/ai-assistant", async (request, context, { slug }) => {
  const input = bodyOf(request.body);
  const response = await askAi(context, slug!, String(input.task ?? ""), String(input.prompt ?? ""));
  return { response, response_html: aiTextToHtml(response) };
});

// The doc editor's "Ask AI": text_input is the request.
route("POST", "/api/workspaces/:slug/rephrase-grammar", async (request, context, { slug }) => ({
  response: await askAi(context, slug!, String(bodyOf(request.body).text_input ?? "")),
}));

// Publishing

// Project > Publish: kept and served by the server (apps/edge public-board.ts). One publish per
// project, so the publish id in the address is not needed.
const DEPLOY = "/api/workspaces/:slug/projects/:projectId/project-deploy-boards";
route("GET", DEPLOY, async (_r, context, { slug, projectId }) => {
  try {
    return (await context.api.publishSettings(slug!, projectId!)) ?? {};
  } catch (error) {
    // Only admins manage publishing; for everyone else the project simply is not published.
    if (error instanceof EdgeHttpError && error.status === 403) return {};
    throw error;
  }
});
route("POST", DEPLOY, (request, context, { slug, projectId }) =>
  context.api.publishProject(slug!, projectId!, bodyOf(request.body))
);
route("PATCH", `${DEPLOY}/:publishId`, (request, context, { slug, projectId }) =>
  context.api.updatePublish(slug!, projectId!, bodyOf(request.body))
);
route("DELETE", `${DEPLOY}/:publishId`, async (_r, context, { slug, projectId }) => {
  await context.api.unpublishProject(slug!, projectId!);
  return null;
});

// Webhooks

// Settings > Webhooks: kept and sent by the server (apps/edge workspace/webhooks.ts), admins only.
const WEBHOOK_ERRORS: Record<string, string> = {
  invalid_webhook_url: "Enter an https:// address with a host name, such as https://example.com/hooks.",
  too_many_webhooks: "A workspace can have up to 10 webhooks.",
  admin_required: "Only workspace admins can manage webhooks.",
};
/** The server's error codes as sentences the settings screen can show. */
const readable = async <T>(call: Promise<T>) => {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof EdgeHttpError)) throw error;
    const code = String(error.data.error ?? "");
    throw new EdgeHttpError(error.status, { error: WEBHOOK_ERRORS[code] ?? code });
  }
};
const HOOKS = "/api/workspaces/:slug/webhooks";
route("GET", HOOKS, (_r, context, { slug }) => readable(context.api.webhooks(slug!)));
route(
  "GET",
  `${HOOKS}/:id`,
  async (_r, context, { slug, id }) =>
    (await readable(context.api.webhooks(slug!))).find((hook) => hook.id === id) ?? notFound("webhook")
);
route("POST", HOOKS, (request, context, { slug }) => readable(context.api.createWebhook(slug!, bodyOf(request.body))));
route("PATCH", `${HOOKS}/:id`, (request, context, { slug, id }) =>
  readable(context.api.updateWebhook(slug!, id!, bodyOf(request.body)))
);
route("DELETE", `${HOOKS}/:id`, async (_r, context, { slug, id }) => {
  await readable(context.api.deleteWebhook(slug!, id!));
  return null;
});
route("POST", `${HOOKS}/:id/regenerate`, (_r, context, { slug, id }) =>
  readable(context.api.regenerateWebhookSecret(slug!, id!))
);

// Sidebar layout is a per-user preference: kept in this browser.
route(
  "GET",
  "/api/workspaces/:slug/sidebar-preferences",
  (_r, context, { slug }) => context.prefs.get(`sidebar:${slug}`) ?? {}
);
route("PATCH", "/api/workspaces/:slug/sidebar-preferences", (request, context, { slug }) => {
  const next = { ...context.prefs.get<object>(`sidebar:${slug}`), ...bodyOf(request.body) };
  context.prefs.set(`sidebar:${slug}`, next);
  return next;
});
route("PATCH", "/api/workspaces/:slug/sidebar-preferences/:key", (request, context, { slug, key }) => {
  const next = { ...context.prefs.get<Record<string, unknown>>(`sidebar:${slug}`), [key!]: bodyOf(request.body) };
  context.prefs.set(`sidebar:${slug}`, next);
  return next[key!];
});

const AI_FEATURE_ERRORS: Record<string, string> = {
  prompt_required: "Please describe what you want AI to create.",
  command_required: "Please enter a command or question for the AI Agent.",
  query_required: "Please enter a filter description.",
  tasks_required: "Select at least one sub-task to create.",
  invalid_agent_plan: "The agent plan is incomplete or invalid. Try generating the plan again.",
  ai_unavailable: "AI is not configured on this server (add Workers AI or AI_URL).",
  ai_resting: "AI limit reached for now. Please try again in a bit.",
  ai_invalid_response: "AI returned an invalid format. Please try rephrasing.",
  ai_provider_error: "Could not reach the configured AI model.",
};

const runAiRoute = async <T>(call: Promise<T>): Promise<T> => {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof EdgeHttpError)) {
      throw new EdgeHttpError(503, { error: "This needs an internet connection." });
    }
    const code = String(error.data.error ?? "");
    throw new EdgeHttpError(error.status, {
      error: code,
      detail: AI_FEATURE_ERRORS[code] ?? (typeof error.data.detail === "string" ? error.data.detail : code),
    });
  }
};

route("POST", "/api/workspaces/:slug/projects/:projectId/ai/draft-work-item", (request, context, { slug, projectId }) =>
  runAiRoute(context.api.draftWorkItem(slug!, projectId!, String(bodyOf(request.body).prompt ?? "")))
);

route(
  "POST",
  "/api/workspaces/:slug/projects/:projectId/intake/:workItemId/auto-triage",
  (_r, context, { slug, projectId, workItemId }) =>
    runAiRoute(context.api.autoTriageIntake(slug!, projectId!, workItemId!))
);

route("POST", "/api/workspaces/:slug/projects/:projectId/ai/parse-filter", (request, context, { slug, projectId }) =>
  runAiRoute(context.api.parseAiFilter(slug!, projectId!, String(bodyOf(request.body).query ?? "")))
);

route(
  "POST",
  "/api/workspaces/:slug/projects/:projectId/work-items/:itemId/ai/split",
  (request, context, { slug, projectId, itemId }) => {
    const body = bodyOf(request.body);
    return runAiRoute(
      context.api.splitWorkItem(slug!, projectId!, itemId!, {
        instruction: typeof body.instruction === "string" ? body.instruction : undefined,
        apply: body.apply === true,
        tasks: Array.isArray(body.tasks)
          ? (body.tasks as Parameters<typeof context.api.splitWorkItem>[3]["tasks"])
          : undefined,
      })
    );
  }
);

route("POST", "/api/workspaces/:slug/projects/:projectId/ai/weekly-recap", (_r, context, { slug, projectId }) =>
  runAiRoute(context.api.weeklyRecap(slug!, projectId!))
);

route(
  "POST",
  "/api/workspaces/:slug/projects/:projectId/cycles/:cycleId/ai/wrap-up",
  (_r, context, { slug, projectId, cycleId }) => runAiRoute(context.api.cycleWrapUp(slug!, projectId!, cycleId!))
);

route("GET", "/api/workspaces/:slug/ai/status", (_r, context, { slug }) => runAiRoute(context.api.aiStatus(slug!)));

route("POST", "/api/workspaces/:slug/ai/agent", (request, context, { slug }) => {
  const body = bodyOf(request.body);
  return runAiRoute(
    context.api.runAiAgent(slug!, {
      ...(typeof body.command === "string" ? { command: body.command } : {}),
      ...(typeof body.projectId === "string" ? { projectId: body.projectId } : {}),
      ...(body.apply === true ? { apply: true } : {}),
      ...(body.compact === true ? { compact: true } : {}),
      ...(body.autoCompact === true ? { autoCompact: true } : {}),
      ...(typeof body.compactedSummary === "string" ? { compactedSummary: body.compactedSummary } : {}),
      ...(Array.isArray(body.history)
        ? { history: body.history as Parameters<typeof context.api.runAiAgent>[1]["history"] }
        : {}),
      ...(body.plan && typeof body.plan === "object"
        ? { plan: body.plan as Parameters<typeof context.api.runAiAgent>[1]["plan"] }
        : {}),
    })
  );
});
