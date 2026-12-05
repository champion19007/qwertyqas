/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Account-level data that is not part of a workspace's synced copy: the signed-in user, their
// workspaces and the workspace members, from the edge API; and per-user UI preferences
// (theme, last workspace, display filters), which edge does not store, kept in this browser.

export type TEdgeUser = {
  id: string;
  email: string;
  displayName: string;
  isInstanceAdmin: boolean;
  hasPassword: boolean;
  /** The person's own uploaded images, or "" (older servers send nothing). */
  avatarUrl?: string;
  coverUrl?: string;
};
export type TEdgeWorkspace = {
  id: string;
  slug: string;
  name: string;
  role: number;
  logoUrl?: string;
  memberCount?: number;
  mode?: "startup" | "combined" | "enterprise";
};
export type TEdgeMember = { userId: string; displayName: string; role: number; email?: string; avatarUrl?: string };
export type TEdgeInvitation = { id: string; email: string; role: number; invitedBy: string; createdAt: number };
export type TEdgeWebhook = Record<string, unknown> & { id: string };

/** An error with an HTTP status and the body the UI should see. */
export class EdgeHttpError extends Error {
  constructor(
    readonly status: number,
    readonly data: Record<string, unknown>
  ) {
    super(String(data.error ?? data.detail ?? status));
  }
}

export type TAiPriority = "urgent" | "high" | "medium" | "low" | "none";

export type TAiDraftWorkItem = {
  name: string;
  description_html: string;
  priority: TAiPriority;
  assignee_ids: string[];
  label_ids: string[];
  state_id: string | null;
  cycle_id: string | null;
  target_date: string | null;
};

export type TAiAutoTriageResult = {
  suggestion: {
    priority: TAiPriority;
    label_ids: string[];
    duplicate_of_id: string | null;
    reason: string;
  };
  applied: {
    workItemId: string;
    intakeId: string;
    priority: string | null;
    addedLabelIds: string[];
    duplicateOfId: string | null;
  };
};

export type TAiNlFilterResult = {
  rich_filters: Record<string, unknown>;
  summary: string;
};

export type TAiSplitTask = {
  name: string;
  description_html: string;
  priority: TAiPriority;
};

export type TAiSplitCreatedItem = { id: string; key: string; name: string; priority: string };

export type TAiWeeklyRecapResult = {
  markdown: string;
  html: string;
  stats: {
    openCount: number;
    createdThisWeek: number;
    completedThisWeek: number;
    inProgressCount: number;
    overdueCount: number;
  };
  periodStart: string;
  periodEnd: string;
};

export type TAiCycleWrapUpResult = {
  markdown: string;
  html: string;
  stats: {
    totalItems: number;
    completedCount: number;
    carryOverCount: number;
    cancelledCount: number;
    completionRate: number;
  };
  cycle: {
    id: string;
    name: string;
    description: string;
    start_date: string | null;
    end_date: string | null;
  };
};

export type TAiStatusResult = {
  available: boolean;
  model: string;
  provider: "custom_url" | "workers_ai" | "none";
};

export type TAiChatMessage = {
  role: "user" | "assistant";
  content: string;
};

export type TAiAgentClarifyQuestion = {
  id: string;
  question: string;
  allowMultiple?: boolean;
  options: { label: string; value: string; description?: string }[];
};

export type TAiAgentContextUsage = {
  tokensUsed: number;
  tokenLimit: number;
  warnRatio: number;
};

export type TAiAgentCompactResult = {
  compactedSummary: string;
  keptHistory: TAiChatMessage[];
  summarizedCount: number;
};

export type TAiAgentAutomationDraft = {
  name: string;
  enabled: boolean;
  trigger: Record<string, unknown>;
  conditions: Record<string, unknown>[];
  actions: Record<string, unknown>[];
};

export type TDigitalPmConfig = {
  enabled: boolean;
  actorId: string;
  cadence: "daily" | "weekly";
  autoCreateSubtasks: boolean;
  autoAssignUnowned: boolean;
  autoCloseStaleDays: number;
  autoCloseParentOnDone: boolean;
  escalateOverdue: boolean;
  autoTriageIntake: boolean;
  nextDueMs: number | null;
  lastRunAt: number | null;
};

export type TDigitalPmActionLog = {
  kind:
    | "created_task"
    | "risk_mitigation"
    | "assigned"
    | "escalated"
    | "closed_parent"
    | "closed_stale"
    | "triaged_intake";
  itemId: string;
  key: string;
  title: string;
  detail: string;
};

export type TDigitalPmRunReport = {
  id: string;
  projectId: string;
  ranAt: number;
  triggeredBy: "schedule" | "manual";
  summary: string;
  counts: {
    createdTasks: number;
    riskMitigations: number;
    assignedItems: number;
    escalatedItems: number;
    closedParents: number;
    closedStale: number;
    triagedIntake: number;
  };
  actions: TDigitalPmActionLog[];
};

export type TAiAutomationCustomizeResult =
  | { mode: "rule"; summary: string; reply: string; draft: TAiAgentAutomationDraft }
  | { mode: "refusal"; summary: string; reply: string };

export type TAiAgentPlan = {
  project:
    | {
        mode: "create";
        name: string;
        identifier: string;
        description: string;
        network?: 0 | 2;
      }
    | {
        mode: "existing";
        id: string;
        name: string;
        identifier: string;
      };
  cycle?: {
    name: string;
    start_date: string | null;
    end_date: string | null;
  } | null;
  labels: { name: string; color: string }[];
  items: {
    ref: string;
    name: string;
    description: string;
    description_html: string;
    priority: TAiPriority;
    labels: string[];
    target_date: string | null;
  }[];
  relations: {
    itemRef: string;
    relatedRef: string;
    type: "blocked_by" | "relates_to";
    note: string;
  }[];
  risks: {
    title: string;
    description: string;
    likelihood: "Low" | "Medium" | "High";
    impact: "Low" | "Medium" | "High";
    status: "Identified" | "Mitigating" | "Closed";
    linkedItemRef: string | null;
  }[];
  automations?: TAiAgentAutomationDraft[];
  digitalPm?: Partial<TDigitalPmConfig>;
};

export type TAiAgentExecutionResult = {
  project: { id: string; name: string; identifier: string; created: boolean };
  createdCycle?: { id: string; name: string } | null;
  createdItems: { ref: string; id: string; key: string; name: string; priority: string }[];
  createdRelations: { id: string; itemKey: string; relatedKey: string; type: string }[];
  createdRisks: { id: string; title: string; likelihood: string; impact: string; status: string }[];
  createdAutomations?: { id: string; name: string }[];
  digitalPmEnabled?: boolean | null;
  riskBoardId: string | null;
};

export type TAiAgentPayload = {
  command?: string;
  projectId?: string;
  apply?: boolean;
  plan?: TAiAgentPlan;
  history?: TAiChatMessage[];
  compactedSummary?: string;
  compact?: boolean;
  autoCompact?: boolean;
};

export type TAiAgentResponse =
  | {
      mode: "plan";
      summary: string;
      stepsExplained?: string[];
      plan: TAiAgentPlan;
      execution?: TAiAgentExecutionResult;
      contextUsage?: TAiAgentContextUsage;
      compacted?: TAiAgentCompactResult;
    }
  | {
      mode: "clarify";
      summary: string;
      reply: string;
      questions: TAiAgentClarifyQuestion[];
      contextUsage?: TAiAgentContextUsage;
      compacted?: TAiAgentCompactResult;
    }
  | {
      mode: "guide";
      summary: string;
      reply: string;
      highlights: { title: string; detail: string; path?: string }[];
      suggestedCommands: string[];
      contextUsage?: TAiAgentContextUsage;
      compacted?: TAiAgentCompactResult;
    }
  | {
      mode: "refusal";
      summary: string;
      reply: string;
      contextUsage?: TAiAgentContextUsage;
    }
  | {
      mode: "compact_required";
      summary: string;
      reply: string;
      tokensUsed: number;
      tokenLimit: number;
    }
  | {
      compacted: TAiAgentCompactResult;
      contextUsage: TAiAgentContextUsage;
    };

export interface IEdgeApi {
  me(): Promise<TEdgeUser>;
  workspaces(): Promise<TEdgeWorkspace[]>;
  createWorkspace(slug: string, name: string, mode?: string): Promise<TEdgeWorkspace>;
  members(slug: string): Promise<TEdgeMember[]>;
  /** Adds someone who already has an account. Email invitations come with phase 6. */
  addMember(slug: string, email: string, role: number): Promise<TEdgeMember>;
  /** A provider connection's signing secret. The server gives it only to the person who made the connection. */
  webhookSecret(slug: string, integrationId: string): Promise<string>;
  setSlackWebhook(slug: string, integrationId: string, url: string): Promise<void>;
  /** One person's own stored value (quick links, stickies, drafts), JSON text or null. */
  userData(key: string): Promise<string | null>;
  setUserData(key: string, value: string): Promise<void>;
  /** Sets or clears ("") the signed-in person's profile picture and cover (their own uploads). */
  setMyImages(images: { avatarUrl?: string; coverUrl?: string }): Promise<TEdgeUser>;
  /** Deletes the signed-in person's account; refused (409 sole_admin) while they are a workspace's only admin. */
  deleteMe(): Promise<void>;
  /** Changes the signed-in person's name, in every workspace they belong to. */
  renameMe(displayName: string): Promise<TEdgeUser>;
  /** Email invitations for addresses with no account yet (workspace admins). */
  /** Whether the invitation email went out: when not, the inviter shares the sign-up link. */
  inviteByEmail(slug: string, email: string, role: number): Promise<{ emailSent: boolean }>;
  invitations(slug: string): Promise<TEdgeInvitation[]>;
  cancelInvitation(slug: string, invitationId: string): Promise<void>;
  updateInvitationRole(slug: string, invitationId: string, role: number): Promise<void>;
  /** Workspace admin: change a member's role or remove them; anyone: leave. */
  updateMemberRole(slug: string, userId: string, role: number): Promise<TEdgeMember>;
  removeMember(slug: string, userId: string): Promise<void>;
  leaveWorkspace(slug: string): Promise<void>;
  /** Workspace admin: rename it or change its logo ("" removes it), or delete it with everything in it. */
  updateWorkspace(slug: string, changes: { name?: string; logoUrl?: string; mode?: string }): Promise<TEdgeWorkspace>;
  deleteWorkspace(slug: string): Promise<void>;
  /** Publish (project or workspace admins): settings in Plane's shape, null when not published. */
  publishSettings(slug: string, projectId: string): Promise<Record<string, unknown> | null>;
  publishProject(slug: string, projectId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  updatePublish(slug: string, projectId: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  unpublishProject(slug: string, projectId: string): Promise<void>;
  /** A work item's earlier descriptions, newest first (without their text), and one version with it. */
  descriptionVersions(slug: string, itemId: string): Promise<Record<string, unknown>[]>;
  descriptionVersion(slug: string, itemId: string, versionId: string): Promise<Record<string, unknown>>;
  /** The AI assistant (Workers AI on the server): an instruction, and optionally the content it is about. */
  askAi(slug: string, prompt: string, context?: string): Promise<string>;
  draftWorkItem(slug: string, projectId: string, prompt: string): Promise<{ draft: TAiDraftWorkItem }>;
  autoTriageIntake(slug: string, projectId: string, workItemId: string): Promise<TAiAutoTriageResult>;
  parseAiFilter(slug: string, projectId: string, query: string): Promise<TAiNlFilterResult>;
  splitWorkItem(
    slug: string,
    projectId: string,
    itemId: string,
    input: { instruction?: string; apply?: boolean; tasks?: TAiSplitTask[] }
  ): Promise<{ tasks?: TAiSplitTask[]; created?: { items: TAiSplitCreatedItem[] } }>;
  weeklyRecap(slug: string, projectId: string): Promise<TAiWeeklyRecapResult>;
  cycleWrapUp(slug: string, projectId: string, cycleId: string): Promise<TAiCycleWrapUpResult>;
  aiStatus(slug: string): Promise<TAiStatusResult>;
  runAiAgent(slug: string, payload: TAiAgentPayload): Promise<TAiAgentResponse>;
  /** Webhooks in Plane's shape (workspace admins); the secret comes back only on create and regenerate. */
  webhooks(slug: string): Promise<TEdgeWebhook[]>;
  createWebhook(slug: string, input: Record<string, unknown>): Promise<TEdgeWebhook>;
  updateWebhook(slug: string, webhookId: string, input: Record<string, unknown>): Promise<TEdgeWebhook>;
  deleteWebhook(slug: string, webhookId: string): Promise<void>;
  regenerateWebhookSecret(slug: string, webhookId: string): Promise<TEdgeWebhook>;
  /** What the sign-in screen offers: new sign-ups (ALLOW_SIGNUP) and Google sign-in. */
  authConfig(): Promise<{ allowSignup: boolean; googleEnabled: boolean; githubEnabled: boolean }>;
  /** Emails a one-time sign-in link (also the way back in after a forgotten password). */
  requestSignInLink(email: string): Promise<void>;
  /** Which kinds of email notification this person gets (Plane's field names). */
  emailPreferences(): Promise<Record<string, boolean>>;
  setEmailPreferences(changes: Record<string, unknown>): Promise<Record<string, boolean>>;
  /** A doc's stored document: Yjs bytes, empty when it was never saved. */
  pageContent(slug: string, pageId: string): Promise<ArrayBuffer>;
  /** Saves a doc: a Yjs update (base64) the server merges, and the editor's html as the preview. */
  savePageContent(slug: string, pageId: string, body: TPageSave): Promise<void>;
  /** Run log for automation rules in a project. */
  automationRuns(slug: string, projectId: string): Promise<Record<string, unknown>[]>;
  /** Digital PM autopilot settings & activity runs for a project. */
  digitalPmState(slug: string, projectId: string): Promise<{ config: TDigitalPmConfig; runs: TDigitalPmRunReport[] }>;
  updateDigitalPm(
    slug: string,
    projectId: string,
    patch: Partial<TDigitalPmConfig>
  ): Promise<{ config: TDigitalPmConfig; runs: TDigitalPmRunReport[] }>;
  runDigitalPm(
    slug: string,
    projectId: string
  ): Promise<{ config: TDigitalPmConfig; report: TDigitalPmRunReport; runs: TDigitalPmRunReport[] }>;
  aiCustomizeAutomation(
    slug: string,
    projectId: string,
    input: { command: string; existingRule?: TAiAgentAutomationDraft | null }
  ): Promise<TAiAutomationCustomizeResult>;
  /** Versions of a doc's document. */
  pageVersions(slug: string, projectId: string, pageId: string): Promise<Record<string, unknown>[]>;
  pageVersion(slug: string, projectId: string, pageId: string, versionId: string): Promise<Record<string, unknown>>;
  restorePageVersion(slug: string, projectId: string, pageId: string, versionId: string): Promise<void>;
  /** Forget cached account data (after sign-in, sign-out or a membership change). */
  invalidate(): void;
}

export type TPageSave = { description_binary: string; description_html: string };

export interface IPrefs {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

// Offline: account reads (who you are, your workspaces, members, your stored values) answer from
// their last good reply in this browser, so the app opens and reads with no network. The work
// itself comes from the local copy. Cleared whenever the account cache is (sign-in, sign-out).
const OFFLINE_PREFIX = "qwertyqas:offline:";
const OFFLINE_MAX_CHARS = 100_000;

const saveOffline = (path: string, data: unknown) => {
  try {
    const text = JSON.stringify(data);
    if (text.length <= OFFLINE_MAX_CHARS) localStorage.setItem(OFFLINE_PREFIX + path, text);
  } catch {
    // Storage full or blocked: this reply just is not available offline.
  }
};

const readOffline = (path: string): unknown => {
  try {
    const text = localStorage.getItem(OFFLINE_PREFIX + path);
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const forgetOfflineReplies = () => {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(OFFLINE_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing was saved.
  }
};

const request = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (error) {
    // No network (fetch only throws then): a read answers from its last good reply.
    const saved = method === "GET" ? readOffline(path) : undefined;
    if (saved !== undefined) return saved as T;
    throw error;
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new EdgeHttpError(response.status, data);
  if (method === "GET") saveOffline(path, data);
  return data as T;
};

// A failed call must not be cached, or one network blip would stick until reload.
const uncacheOnError = <T>(promise: Promise<T>, clear: () => void) => {
  promise.catch(clear);
  return promise;
};

/** The edge API over fetch (same origin, session cookie), with short-lived caching. */
export const createEdgeApi = (): IEdgeApi => {
  let me: Promise<TEdgeUser> | undefined;
  let workspaces: Promise<TEdgeWorkspace[]> | undefined;
  const members = new Map<string, { at: number; value: Promise<TEdgeMember[]> }>();
  const MEMBERS_TTL_MS = 30_000;

  return {
    me: () =>
      (me ??= uncacheOnError(
        request<{ user: TEdgeUser }>("/api/auth/me").then((data) => data.user),
        () => (me = undefined)
      )),
    workspaces: () =>
      (workspaces ??= uncacheOnError(
        request<{ workspaces: TEdgeWorkspace[] }>("/api/workspaces").then((data) => data.workspaces),
        () => (workspaces = undefined)
      )),
    createWorkspace: async (slug, name, mode) => {
      const data = await request<{ workspace: TEdgeWorkspace }>("/api/workspaces", { body: { slug, name, mode } });
      workspaces = undefined;
      return data.workspace;
    },
    members: (slug) => {
      const cached = members.get(slug);
      if (cached && Date.now() - cached.at < MEMBERS_TTL_MS) return cached.value;
      const value = uncacheOnError(
        request<{ members: TEdgeMember[] }>(`/api/workspaces/${encodeURIComponent(slug)}/members`).then(
          (data) => data.members
        ),
        () => members.delete(slug)
      );
      members.set(slug, { at: Date.now(), value });
      return value;
    },
    addMember: async (slug, email, role) => {
      const data = await request<{ member: TEdgeMember }>(`/api/workspaces/${encodeURIComponent(slug)}/members`, {
        body: { email, role },
      });
      members.delete(slug);
      return data.member;
    },
    updateMemberRole: async (slug, userId, role) => {
      const data = await request<{ member: TEdgeMember }>(
        `/api/workspaces/${encodeURIComponent(slug)}/members/${encodeURIComponent(userId)}`,
        { method: "PATCH", body: { role } }
      );
      members.delete(slug);
      return data.member;
    },
    removeMember: async (slug, userId) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/members/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      members.delete(slug);
    },
    leaveWorkspace: async (slug) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/leave`, { method: "POST" });
      members.delete(slug);
      workspaces = undefined;
    },
    updateWorkspace: async (slug, changes) => {
      const data = await request<{ workspace: TEdgeWorkspace }>(`/api/workspaces/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        body: changes,
      });
      workspaces = undefined;
      return data.workspace;
    },
    deleteWorkspace: async (slug) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}`, { method: "DELETE" });
      members.delete(slug);
      workspaces = undefined;
    },
    // Never cached: it is shown once and then forgotten.
    emailPreferences: () => request<Record<string, boolean>>("/api/auth/email-preferences"),
    setEmailPreferences: (changes) =>
      request<Record<string, boolean>>("/api/auth/email-preferences", { method: "PATCH", body: changes }),
    webhookSecret: async (slug, integrationId) =>
      (
        await request<{ secret: string }>(
          `/api/workspaces/${encodeURIComponent(slug)}/agile-hooks/${encodeURIComponent(integrationId)}/secret`
        )
      ).secret,
    userData: async (key) =>
      (await request<{ value: string | null }>(`/api/users/me/data/${encodeURIComponent(key)}`)).value,
    setUserData: async (key, value) => {
      await request(`/api/users/me/data/${encodeURIComponent(key)}`, { method: "PUT", body: { value } });
    },
    setMyImages: async (images) => {
      const data = await request<{ user: TEdgeUser }>("/api/users/me/images", { method: "PATCH", body: images });
      me = Promise.resolve(data.user);
      members.clear();
      return data.user;
    },
    deleteMe: async () => {
      await request("/api/users/me", { method: "DELETE" });
      me = undefined;
      workspaces = undefined;
      members.clear();
    },
    renameMe: async (displayName) => {
      const data = await request<{ user: TEdgeUser }>("/api/users/me/name", { method: "PATCH", body: { displayName } });
      me = Promise.resolve(data.user);
      // Member lists show names; read them fresh.
      members.clear();
      return data.user;
    },
    inviteByEmail: async (slug, email, role) => {
      const data = await request<{ invitation?: { emailSent?: boolean } }>(
        `/api/workspaces/${encodeURIComponent(slug)}/invites`,
        { method: "POST", body: { email, role } }
      );
      return { emailSent: data.invitation?.emailSent !== false };
    },
    invitations: async (slug) =>
      (await request<{ invitations: TEdgeInvitation[] }>(`/api/workspaces/${encodeURIComponent(slug)}/invites`))
        .invitations,
    updateInvitationRole: async (slug, invitationId, role) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/invites/${encodeURIComponent(invitationId)}`, {
        method: "PATCH",
        body: { role },
      });
    },
    cancelInvitation: async (slug, invitationId) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/invites/${encodeURIComponent(invitationId)}`, {
        method: "DELETE",
      });
    },
    publishSettings: async (slug, projectId) =>
      (
        await request<{ publish: Record<string, unknown> | null }>(
          `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/publish`
        )
      ).publish,
    publishProject: async (slug, projectId, input) =>
      (
        await request<{ publish: Record<string, unknown> }>(
          `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/publish`,
          { body: input }
        )
      ).publish,
    updatePublish: async (slug, projectId, input) =>
      (
        await request<{ publish: Record<string, unknown> }>(
          `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/publish`,
          { method: "PATCH", body: input }
        )
      ).publish,
    unpublishProject: async (slug, projectId) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/publish`, {
        method: "DELETE",
      });
    },
    descriptionVersions: async (slug, itemId) =>
      (
        await request<{ versions: Record<string, unknown>[] }>(
          `/api/workspaces/${encodeURIComponent(slug)}/work-items/${encodeURIComponent(itemId)}/description-versions`
        )
      ).versions,
    descriptionVersion: async (slug, itemId, versionId) =>
      (
        await request<{ version: Record<string, unknown> }>(
          `/api/workspaces/${encodeURIComponent(slug)}/work-items/${encodeURIComponent(itemId)}/description-versions/${encodeURIComponent(versionId)}`
        )
      ).version,
    askAi: async (slug, prompt, context) =>
      (
        await request<{ response: string }>(`/api/workspaces/${encodeURIComponent(slug)}/ai`, {
          body: { prompt, context },
        })
      ).response,
    draftWorkItem: (slug, projectId, prompt) =>
      request(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/ai/draft-work-item`,
        { body: { prompt } }
      ),
    autoTriageIntake: (slug, projectId, workItemId) =>
      request(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/intake/${encodeURIComponent(workItemId)}/auto-triage`,
        { method: "POST", body: {} }
      ),
    parseAiFilter: (slug, projectId, query) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/ai/parse-filter`, {
        body: { query },
      }),
    splitWorkItem: (slug, projectId, itemId, input) =>
      request(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(itemId)}/ai/split`,
        { body: input }
      ),
    weeklyRecap: (slug, projectId) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/ai/weekly-recap`, {
        method: "POST",
        body: {},
      }),
    cycleWrapUp: (slug, projectId, cycleId) =>
      request(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/cycles/${encodeURIComponent(cycleId)}/ai/wrap-up`,
        { method: "POST", body: {} }
      ),
    aiStatus: (slug) => request(`/api/workspaces/${encodeURIComponent(slug)}/ai/status`),
    runAiAgent: (slug, payload) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/ai/agent`, {
        method: "POST",
        body: payload,
      }),
    webhooks: async (slug) =>
      (await request<{ webhooks: TEdgeWebhook[] }>(`/api/workspaces/${encodeURIComponent(slug)}/webhooks`)).webhooks,
    createWebhook: async (slug, input) =>
      (
        await request<{ webhook: TEdgeWebhook }>(`/api/workspaces/${encodeURIComponent(slug)}/webhooks`, {
          body: input,
        })
      ).webhook,
    updateWebhook: async (slug, webhookId, input) =>
      (
        await request<{ webhook: TEdgeWebhook }>(
          `/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}`,
          { method: "PATCH", body: input }
        )
      ).webhook,
    deleteWebhook: async (slug, webhookId) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}`, {
        method: "DELETE",
      });
    },
    regenerateWebhookSecret: async (slug, webhookId) =>
      (
        await request<{ webhook: TEdgeWebhook }>(
          `/api/workspaces/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}/regenerate`,
          { method: "POST" }
        )
      ).webhook,
    authConfig: async () => {
      const data = await request<{ allowSignup?: boolean; googleEnabled?: boolean; githubEnabled?: boolean }>(
        "/api/auth/config"
      );
      return {
        allowSignup: data.allowSignup === true,
        googleEnabled: data.googleEnabled === true,
        githubEnabled: data.githubEnabled === true,
      };
    },
    requestSignInLink: async (email) => {
      await request("/api/auth/magic-link", { method: "POST", body: { email } });
    },
    setSlackWebhook: async (slug, integrationId, url) => {
      await request(
        `/api/workspaces/${encodeURIComponent(slug)}/agile-hooks/${encodeURIComponent(integrationId)}/slack-url`,
        { method: "PUT", body: { url } }
      );
    },
    pageContent: async (slug, pageId) => {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(slug)}/pages/${encodeURIComponent(pageId)}/content`,
        { credentials: "same-origin" }
      );
      if (!response.ok) throw new EdgeHttpError(response.status, await response.json().catch(() => ({})));
      return response.arrayBuffer();
    },
    savePageContent: async (slug, pageId, body) => {
      await request(`/api/workspaces/${encodeURIComponent(slug)}/pages/${encodeURIComponent(pageId)}/content`, {
        method: "PUT",
        body,
      });
    },
    automationRuns: (slug, projectId) =>
      request<Record<string, unknown>[]>(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/automation-runs`
      ),
    digitalPmState: (slug, projectId) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/digital-pm`),
    updateDigitalPm: (slug, projectId, patch) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/digital-pm`, {
        method: "PATCH",
        body: patch,
      }),
    runDigitalPm: (slug, projectId) =>
      request(`/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/digital-pm/run`, {
        method: "POST",
        body: {},
      }),
    aiCustomizeAutomation: (slug, projectId, input) =>
      request(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/automations/ai-customize`,
        { method: "POST", body: input }
      ),
    pageVersions: (slug, projectId, pageId) =>
      request<Record<string, unknown>[]>(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/pages/${encodeURIComponent(pageId)}/versions`
      ),
    pageVersion: (slug, projectId, pageId, versionId) =>
      request<Record<string, unknown>>(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}`
      ),
    restorePageVersion: (slug, projectId, pageId, versionId) =>
      request<void>(
        `/api/workspaces/${encodeURIComponent(slug)}/projects/${encodeURIComponent(projectId)}/pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}/restore`,
        { method: "POST" }
      ),
    invalidate: () => {
      forgetOfflineReplies();
      me = undefined;
      workspaces = undefined;
      members.clear();
    },
  };
};

/** Preferences in localStorage, namespaced by user. Failures (private mode) are ignored. */
export const createLocalPrefs = (userId: () => string | undefined, storage?: Storage): IPrefs => {
  const store = () => {
    try {
      return storage ?? window.localStorage;
    } catch {
      return undefined;
    }
  };
  const fullKey = (key: string) => `qwertyqas:edge:${userId() ?? "anonymous"}:${key}`;
  return {
    get: <T>(key: string) => {
      try {
        const raw = store()?.getItem(fullKey(key));
        return raw ? (JSON.parse(raw) as T) : undefined;
      } catch {
        return undefined;
      }
    },
    set: (key, value) => {
      try {
        store()?.setItem(fullKey(key), JSON.stringify(value));
      } catch {
        // Preferences are a convenience; losing one is harmless.
      }
    },
  };
};

/** In-memory preferences, for tests. */
export const createMemoryPrefs = (): IPrefs => {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string) => values.get(key) as T | undefined,
    set: (key, value) => values.set(key, value),
  };
};
