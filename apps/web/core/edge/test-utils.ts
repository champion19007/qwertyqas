/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Test helpers: a SyncClient on in-memory SQLite talking to a scripted server that commits
// operations the way the edge Worker does (server fields, numbering, project defaults), so the
// routes run end to end without a browser or a Worker.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import {
  BOARD_TEMPLATES,
  fromSqliteWasm,
  SyncClient,
  type TCommittedOp,
  type TOo1Database,
  type TOperation,
  type TRow,
  type TSocketLike,
} from "@plane/edge-sync";
import { LocalCopy } from "./local-copy";
import type { TEdgeContext } from "./router";
import {
  createMemoryPrefs,
  EdgeHttpError,
  type IEdgeApi,
  type TEdgeInvitation,
  type TEdgeWebhook,
  type TEdgeMember,
  type TEdgeUser,
  type TEdgeWorkspace,
} from "./session";

let sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>> | undefined;

type TListener = (event: { data?: unknown }) => void;

class ScriptedSocket implements TSocketLike {
  private readonly listeners = new Map<string, TListener[]>();
  constructor(private readonly server: FakeServer) {}
  addEventListener(type: string, listener: TListener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string) {
    this.server.handle(this, JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.emit("close", {});
  }
  emit(type: string, event: { data?: unknown }) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  receive(message: unknown) {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

const storage = (fields: Record<string, unknown>) => {
  const out: TRow = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] =
      Array.isArray(value) || (value && typeof value === "object")
        ? JSON.stringify(value)
        : typeof value === "boolean"
          ? value
            ? 1
            : 0
          : value;
  }
  return out;
};

/** Commits operations like the edge Worker (no permission rules; tests script refusals). */
export class FakeServer {
  seq = 0;
  /** The next operation is refused with this status and code. */
  refuseNext: { status: number; code: string; field?: string } | undefined;
  private readonly sequences = new Map<string, number>();
  private readonly defaultState = new Map<string, string>();
  private readonly workItemProject = new Map<string, string>();
  private readonly goalProject = new Map<string, string>();
  private readonly boardProject = new Map<string, string>();
  private readonly estimateProject = new Map<string, string>();
  private readonly triageState = new Map<string, string>();

  constructor(private readonly actorId: string) {}

  private socket: ScriptedSocket | undefined;

  /** Sends an operation the server makes on its own (history, snapshots) to the client. */
  pushServerOp(op: Pick<TOperation, "type" | "entity" | "entityId" | "fields">, projectId: string) {
    this.socket?.receive({ type: "ops", ops: [this.committed({ id: crypto.randomUUID(), ...op }, projectId)] });
  }

  handle(socket: ScriptedSocket, message: Record<string, unknown>) {
    this.socket = socket;
    if (message.type === "hello") {
      queueMicrotask(() => socket.receive({ type: "welcome", seq: this.seq, catchUp: "none" }));
      return;
    }
    if (message.type !== "ops") return;
    for (const op of message.ops as TOperation[]) {
      const refusal = this.refuseNext;
      this.refuseNext = undefined;
      queueMicrotask(() =>
        socket.receive(
          refusal ? { type: "reject", opId: op.id, ...refusal } : { type: "ack", opId: op.id, ops: this.commit(op) }
        )
      );
    }
  }

  private committed(
    op: Pick<TOperation, "id" | "type" | "entity" | "entityId" | "fields">,
    projectId: string | null
  ): TCommittedOp {
    return {
      ...op,
      clientId: "client",
      ts: Date.now(),
      seq: ++this.seq,
      actorId: this.actorId,
      serverTs: Date.now(),
      projectId,
    };
  }

  private commit(op: TOperation): TCommittedOp[] {
    const now = Math.floor(Date.now() / 1000);
    const stamp =
      op.type === "create" ? { created_by: this.actorId, created_at: now, updated_at: now } : { updated_at: now };
    const fields: TRow = { ...storage(op.fields), ...stamp };
    // The server stores the next configuration version (it also checks the one sent).
    if (op.entity === "agile_config" && typeof fields.version === "number") fields.version += 1;
    // Agile items: a change other than reordering counts a version.
    if (op.entity === "agile_item") {
      const changes = Object.keys(op.fields).some((key) => key !== "version" && !key.endsWith("_order"));
      if (changes && typeof fields.version === "number") fields.version += 1;
      else if (op.type === "update") delete fields.version;
      else fields.version = 0;
    }
    if (op.type === "create" && op.entity === "project") {
      const stateId = crypto.randomUUID();
      this.defaultState.set(op.entityId, stateId);
      const projectFields = { description: "", network: 2, guest_view_all_features: 0, ...fields };
      const extraOps: TCommittedOp[] = [];
      if (fields.inbox_view === 1 || fields.inbox_view === true) {
        const triageId = crypto.randomUUID();
        this.triageState.set(op.entityId, triageId);
        extraOps.push(
          this.committed(
            {
              id: crypto.randomUUID(),
              type: "create",
              entity: "state",
              entityId: triageId,
              fields: {
                project_id: op.entityId,
                name: "Triage",
                color: "#4e5355",
                state_group: "backlog",
                is_triage: 1,
                sort_order: 65535,
                is_default: 0,
                ...stamp,
              },
            },
            op.entityId
          )
        );
      }
      return [
        this.committed({ ...op, fields: projectFields }, op.entityId),
        this.committed(
          {
            id: crypto.randomUUID(),
            type: "create",
            entity: "project_member",
            entityId: crypto.randomUUID(),
            fields: { project_id: op.entityId, user_id: this.actorId, role: 20, ...stamp },
          },
          op.entityId
        ),
        this.committed(
          {
            id: crypto.randomUUID(),
            type: "create",
            entity: "state",
            entityId: stateId,
            fields: {
              project_id: op.entityId,
              name: "Backlog",
              color: "#a3a3a3",
              state_group: "backlog",
              sort_order: 15000,
              is_default: 1,
              ...stamp,
            },
          },
          op.entityId
        ),
        ...extraOps,
      ];
    }
    if (op.type === "update" && op.entity === "project" && (fields.inbox_view === 1 || fields.inbox_view === true)) {
      if (!this.triageState.has(op.entityId)) {
        const triageId = crypto.randomUUID();
        this.triageState.set(op.entityId, triageId);
        return [
          this.committed({ ...op, fields }, op.entityId),
          this.committed(
            {
              id: crypto.randomUUID(),
              type: "create",
              entity: "state",
              entityId: triageId,
              fields: {
                project_id: op.entityId,
                name: "Triage",
                color: "#4e5355",
                state_group: "backlog",
                is_triage: 1,
                sort_order: 65535,
                is_default: 0,
                created_by: this.actorId,
                created_at: now,
                updated_at: now,
              },
            },
            op.entityId
          ),
        ];
      }
    }
    if (op.type === "create" && op.entity === "work_item") {
      const projectId = String(fields.project_id);
      const sequence = (this.sequences.get(projectId) ?? 0) + 1;
      this.sequences.set(projectId, sequence);
      this.workItemProject.set(op.entityId, projectId);
      const full = {
        description_html: "",
        priority: "none",
        assignee_ids: "[]",
        label_ids: "[]",
        parent_id: null,
        start_date: null,
        target_date: null,
        sort_order: 65535 * sequence,
        ...fields,
        state_id: fields.state_id ?? this.defaultState.get(projectId),
        sequence_id: sequence,
      };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (
      op.type === "create" &&
      (op.entity === "work_item_relation" || op.entity === "work_item_link" || op.entity === "work_item_attachment")
    ) {
      // The server files these under their work item's project.
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      return [this.committed({ ...op, fields: { ...fields, project_id: projectId } }, projectId)];
    }
    if (op.type === "create" && op.entity === "estimate") {
      this.estimateProject.set(op.entityId, String(fields.project_id));
      return [
        this.committed({ ...op, fields: { description: "", last_used: 0, ...fields } }, String(fields.project_id)),
      ];
    }
    if (op.type === "create" && op.entity === "estimate_point") {
      const projectId = this.estimateProject.get(String(fields.estimate_id)) ?? null;
      return [this.committed({ ...op, fields: { description: "", ...fields, project_id: projectId } }, projectId)];
    }
    if (op.type === "create" && op.entity === "intake_item") {
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      const full = {
        status: -2,
        source: "IN_APP",
        snoozed_till: null,
        duplicate_to: null,
        ...fields,
        project_id: projectId,
      };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (op.type === "create" && op.entity === "favorite") {
      const full = {
        name: "",
        entity_identifier: null,
        project_id: fields.entity_type === "project" ? fields.entity_identifier : null,
        parent_id: null,
        ...fields,
        user_id: this.actorId,
      };
      return [this.committed({ ...op, fields: full }, null)];
    }
    if (op.type === "create" && op.entity === "page") {
      const full = { description_html: "<p></p>", ...fields, owned_by: this.actorId };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "work_item_subscription") {
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      const full = { ...fields, project_id: projectId, user_id: this.actorId };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (op.type === "create" && op.entity === "reaction") {
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      const full = { comment_id: null, ...fields, project_id: projectId, user_id: this.actorId };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (op.type === "create" && op.entity === "comment") {
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      return [this.committed({ ...op, fields: { ...fields, project_id: projectId } }, projectId)];
    }
    if (op.type === "create" && (op.entity === "goal" || op.entity === "idea")) {
      if (op.entity === "goal") this.goalProject.set(op.entityId, String(fields.project_id));
      const full =
        op.entity === "goal"
          ? { description: "", status: "planned", target_date: null, work_item_ids: "[]", ...fields }
          : { description: "", status: "inbox", goal_id: null, work_item_id: null, ...fields };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "agile_item") {
      const projectId = this.workItemProject.get(op.entityId) ?? null;
      const full = {
        kind: "story",
        issue_type: "",
        severity: "normal",
        priority: "",
        blocked_note: "",
        client_requirement: 0,
        team_requirement: 0,
        is_iocaine: 0,
        lane: "",
        role_points: "{}",
        attributes: "{}",
        epic_ids: "[]",
        ...fields,
        project_id: projectId,
      };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (op.entity === "agile_snapshot") {
      // The server works out snapshots; tests check that here only the request goes through.
      const projectId = String(fields.project_id ?? op.entityId.split("_")[0]);
      const full = { totals: JSON.stringify({ total: 0 }), captured_at: Math.floor(Date.now() / 1000) };
      return [
        this.committed(
          {
            ...op,
            fields:
              op.type === "create"
                ? {
                    ...fields,
                    ...full,
                    project_id: projectId,
                    day: new Date().toISOString().slice(0, 10),
                    scope: "project",
                  }
                : { ...fields, ...full },
          },
          projectId
        ),
      ];
    }
    if (op.type === "create" && op.entity === "vote") {
      const projectId = this.workItemProject.get(String(fields.work_item_id)) ?? null;
      return [
        this.committed({ ...op, fields: { ...fields, project_id: projectId, user_id: this.actorId } }, projectId),
      ];
    }
    if (op.type === "create" && op.entity === "agile_config") {
      return [this.committed({ ...op, fields }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "board") {
      this.boardProject.set(op.entityId, String(fields.project_id));
      const template = String(fields.template ?? "kanban");
      const full = {
        description: "",
        is_archived: 0,
        fields: JSON.stringify(BOARD_TEMPLATES[template]?.fields ?? []),
        ...fields,
        template,
      };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "board_card") {
      const projectId = this.boardProject.get(String(fields.board_id)) ?? null;
      const full = { description: "", properties: "{}", work_item_id: null, is_archived: 0, ...fields };
      return [this.committed({ ...op, fields: { ...full, project_id: projectId } }, projectId)];
    }
    if (op.type === "create" && (op.entity === "budget" || op.entity === "cost_rate" || op.entity === "expense")) {
      const defaults: TRow =
        op.entity === "budget" ? { planned_amount: "0.00" } : op.entity === "expense" ? { category: "" } : {};
      const full = { ...defaults, ...fields };
      if (typeof full.currency === "string") full.currency = full.currency.toUpperCase();
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "goal_metric") {
      const projectId = this.goalProject.get(String(fields.goal_id)) ?? null;
      const full = { unit: "", start_value: "0.0000", current_value: "0.0000", ...fields, project_id: projectId };
      return [this.committed({ ...op, fields: full }, projectId)];
    }
    if (op.type === "create" && (op.entity === "state" || op.entity === "label")) {
      const full = { sort_order: 30000, ...(op.entity === "state" ? { is_default: 0 } : {}), ...fields };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "section") {
      const full = { sort_order: 30000, ...fields };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && (op.entity === "cycle" || op.entity === "module")) {
      const full = {
        sort_order: 30000,
        description: "",
        ...(op.entity === "module" ? { status: "backlog", member_ids: "[]" } : {}),
        ...fields,
      };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "view") {
      const full = {
        sort_order: 30000,
        description: "",
        access: 1,
        rich_filters: "{}",
        display_filters: "{}",
        display_properties: "{}",
        ...fields,
      };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    if (op.type === "create" && op.entity === "automation_rule") {
      const full = {
        enabled: 1,
        trigger: "{}",
        conditions: "[]",
        actions: "[]",
        ...fields,
      };
      return [this.committed({ ...op, fields: full }, String(fields.project_id))];
    }
    return [this.committed({ ...op, fields }, null)];
  }
}

export type TTestEdge = {
  context: TEdgeContext;
  copy: LocalCopy;
  client: SyncClient;
  server: FakeServer;
  me: TEdgeUser;
  workspace: TEdgeWorkspace;
  members: TEdgeMember[];
  path: { value: string };
  /** Slack webhook addresses handed to the server, by connection id. */
  slackWebhooks: Map<string, string>;
  /** Addresses a sign-in link was requested for. */
  signInLinks: string[];
};

/** A ready local copy for one workspace and a context for calling routes. */
export const createTestEdge = async (options: { writeWaitMs?: number } = {}): Promise<TTestEdge> => {
  sqlite3 ??= await sqlite3InitModule();
  const me: TEdgeUser = {
    id: "user-alice",
    email: "alice@example.com",
    displayName: "Alice",
    isInstanceAdmin: false,
    hasPassword: true,
  };
  const workspace: TEdgeWorkspace = { id: "ws-1", slug: "acme", name: "Acme", role: 20 };
  const members: TEdgeMember[] = [{ userId: me.id, displayName: "Alice", role: 20, email: me.email }];
  let deleted = false;
  const server = new FakeServer(me.id);
  const slackWebhooks = new Map<string, string>();
  /** A person's own stored values (the server's user_data), by key. */
  const userData = new Map<string, string>();
  const invitations: TEdgeInvitation[] = [];
  const signInLinks: string[] = [];
  const webhooks: TEdgeWebhook[] = [];
  const published = new Map<string, Record<string, unknown>>();
  const copy = new LocalCopy();
  const client = new SyncClient({
    sql: fromSqliteWasm(new sqlite3.oo1.DB(":memory:") as unknown as TOo1Database),
    userId: me.id,
    clientId: "client-test-0001",
    openSocket: () => {
      const socket = new ScriptedSocket(server);
      queueMicrotask(() => socket.emit("open", {}));
      return socket;
    },
    fetchSnapshot: () => Promise.reject(new Error("no snapshots in tests")),
    onChange: (entities) => copy.handle({ type: "change", entities: [...entities] }),
    onReject: (rejection) => copy.handle({ type: "reject", rejection }),
    onStatus: (status) => copy.handle({ type: "status", status }),
  });
  copy.attach(client);
  client.start();
  await copy.ready();

  const pageContents = new Map<string, Uint8Array>();
  const pageVersions = new Map<
    string,
    Array<{
      id: string;
      page: string;
      project_id: string;
      description_html: string;
      description_binary: string;
      owned_by: string;
      created_by: string;
      updated_by: string;
      created_at: string;
      updated_at: string;
      last_saved_at: string;
      deleted_at: null;
    }>
  >();
  const emailPreferences: Record<string, boolean> = {
    property_change: true,
    state_change: true,
    comment: true,
    mention: true,
    issue_completed: true,
  };
  const api: IEdgeApi = {
    me: () => Promise.resolve(me),
    workspaces: () => Promise.resolve(deleted ? [] : [workspace]),
    createWorkspace: (slug, name) => Promise.resolve({ id: "ws-new", slug, name, role: 20 }),
    members: () => Promise.resolve(members),
    addMember: (_slug, email, role) => {
      if (!email.endsWith("@example.com")) return Promise.reject(new EdgeHttpError(404, { error: "user_not_found" }));
      const member = { userId: `user-${email}`, displayName: email, role, email };
      members.push(member);
      return Promise.resolve(member);
    },
    webhookSecret: (_slug, integrationId) => Promise.resolve(`secret-for-${integrationId}`),
    authConfig: () => Promise.resolve({ allowSignup: true, googleEnabled: false, githubEnabled: false }),
    requestSignInLink: (email: string) => {
      signInLinks.push(email);
      return Promise.resolve();
    },
    userData: (key) => Promise.resolve(userData.get(key) ?? null),
    setUserData: (key, value) => {
      userData.set(key, value);
      return Promise.resolve();
    },
    setMyImages: (images) => {
      if (images.avatarUrl !== undefined) me.avatarUrl = images.avatarUrl;
      if (images.coverUrl !== undefined) me.coverUrl = images.coverUrl;
      for (const member of members) if (member.userId === me.id) member.avatarUrl = me.avatarUrl;
      return Promise.resolve(me);
    },
    deleteMe: () => {
      if (members.some((m) => m.userId === me.id && m.role === 20) && members.filter((m) => m.role === 20).length === 1)
        return Promise.reject(new EdgeHttpError(409, { error: "sole_admin", workspaces: [workspace.name] }));
      return Promise.resolve();
    },
    renameMe: (displayName) => {
      me.displayName = displayName;
      for (const member of members) if (member.userId === me.id) member.displayName = displayName;
      return Promise.resolve(me);
    },
    inviteByEmail: (_slug, email, role) => {
      invitations.push({ id: `invite-${invitations.length + 1}`, email, role, invitedBy: me.id, createdAt: 0 });
      // An address with "nomail" in it stands for an email that could not be sent.
      return Promise.resolve({ emailSent: !email.includes("nomail") });
    },
    invitations: () => Promise.resolve([...invitations]),
    updateInvitationRole: (_slug, invitationId, role) => {
      const invitation = invitations.find((i) => i.id === invitationId);
      if (!invitation) return Promise.reject(new EdgeHttpError(404, { error: "not_found" }));
      invitation.role = role;
      return Promise.resolve();
    },
    cancelInvitation: (_slug, invitationId) => {
      const index = invitations.findIndex((i) => i.id === invitationId);
      if (index >= 0) invitations.splice(index, 1);
      return Promise.resolve();
    },
    updateMemberRole: (_slug, userId, role) => {
      const member = members.find((m) => m.userId === userId);
      if (!member) return Promise.reject(new EdgeHttpError(404, { error: "not_a_member" }));
      member.role = role;
      return Promise.resolve(member);
    },
    removeMember: (_slug, userId) => {
      members.splice(
        members.findIndex((m) => m.userId === userId),
        1
      );
      return Promise.resolve();
    },
    leaveWorkspace: () => {
      members.splice(
        members.findIndex((m) => m.userId === me.id),
        1
      );
      return Promise.resolve();
    },
    updateWorkspace: (_slug, changes) => {
      if (changes.name !== undefined) workspace.name = changes.name.trim();
      if (changes.logoUrl !== undefined) workspace.logoUrl = changes.logoUrl;
      return Promise.resolve(workspace);
    },
    deleteWorkspace: () => {
      deleted = true;
      return Promise.resolve();
    },
    descriptionVersions: (_slug, itemId) =>
      Promise.resolve([
        { id: "v1", project: "p", owned_by: me.id, last_saved_at: "2026-01-01T00:00:00.000Z", item: itemId },
      ]),
    descriptionVersion: (_slug, _itemId, versionId) =>
      Promise.resolve({ id: versionId, description_html: "<p>Earlier</p>", owned_by: me.id }),
    askAi: (_slug, prompt, context) => Promise.resolve(`Answer to "${prompt}"${context ? ` about "${context}"` : ""}`),
    draftWorkItem: (_slug, _projectId, prompt) =>
      Promise.resolve({
        draft: {
          name: prompt.trim().slice(0, 80) || "Draft work item",
          description_html: `<p>${prompt.trim()}</p>`,
          priority: "medium",
          assignee_ids: [],
          label_ids: [],
          state_id: null,
          cycle_id: null,
          target_date: null,
        },
      }),
    autoTriageIntake: (_slug, _projectId, workItemId) =>
      Promise.resolve({
        suggestion: { priority: "medium", label_ids: [], duplicate_of_id: null, reason: "Mock triage" },
        applied: { workItemId, intakeId: "intake-1", priority: "medium", addedLabelIds: [], duplicateOfId: null },
      }),
    parseAiFilter: (_slug, _projectId, query) =>
      Promise.resolve({ rich_filters: { state_group__in: "backlog,unstarted,started" }, summary: query }),
    splitWorkItem: () =>
      Promise.resolve({
        tasks: [{ name: "Sub-task 1", description_html: "<p>Step 1</p>", priority: "medium" }],
      }),
    weeklyRecap: () =>
      Promise.resolve({
        markdown: "## Weekly Recap\n- 1 item completed",
        html: "<p>Weekly Recap</p>",
        stats: { openCount: 1, createdThisWeek: 1, completedThisWeek: 1, inProgressCount: 0, overdueCount: 0 },
        periodStart: "2026-11-23",
        periodEnd: "2026-11-30",
      }),
    cycleWrapUp: (_slug, _projectId, cycleId) =>
      Promise.resolve({
        markdown: "## Cycle Wrap-up\n- 100% done",
        html: "<p>Cycle Wrap-up</p>",
        stats: { totalItems: 1, completedCount: 1, carryOverCount: 0, cancelledCount: 0, completionRate: 100 },
        cycle: { id: cycleId, name: "Sprint", description: "", start_date: null, end_date: null },
      }),
    aiStatus: () =>
      Promise.resolve({ available: true, model: "@cf/meta/llama-4-scout-17b-16e-instruct", provider: "workers_ai" }),
    runAiAgent: () =>
      Promise.resolve({
        mode: "guide",
        summary: "How Friday works",
        reply: "Use Projects, Work Items, Relations, and Risk registers.",
        highlights: [],
        suggestedCommands: [],
      }),
    publishSettings: (_slug, projectId) => Promise.resolve(published.get(projectId) ?? null),
    publishProject: (_slug, projectId, input) => {
      const settings = {
        ...input,
        id: `pub-${projectId}`,
        anchor: "0123456789abcdef0123456789abcdef",
        project: projectId,
      };
      published.set(projectId, settings);
      return Promise.resolve(settings);
    },
    updatePublish: (_slug, projectId, input) => {
      const settings = { ...published.get(projectId), ...input };
      published.set(projectId, settings);
      return Promise.resolve(settings);
    },
    unpublishProject: (_slug, projectId) => {
      published.delete(projectId);
      return Promise.resolve();
    },
    webhooks: () => Promise.resolve(webhooks.map(({ secret_key: _secret, ...hook }) => hook)),
    createWebhook: (_slug, input) => {
      if (!String(input.url ?? "").startsWith("https://"))
        return Promise.reject(new EdgeHttpError(400, { error: "invalid_webhook_url" }));
      const hook = { ...input, id: `hook-${webhooks.length + 1}`, secret_key: "plane_wh_test" };
      webhooks.push(hook);
      return Promise.resolve(hook);
    },
    updateWebhook: (_slug, webhookId, input) => {
      const hook = webhooks.find((h) => h.id === webhookId);
      if (!hook) return Promise.reject(new EdgeHttpError(404, { error: "not_found" }));
      Object.assign(hook, input);
      return Promise.resolve(hook);
    },
    deleteWebhook: (_slug, webhookId) => {
      webhooks.splice(
        webhooks.findIndex((h) => h.id === webhookId),
        1
      );
      return Promise.resolve();
    },
    regenerateWebhookSecret: (_slug, webhookId) =>
      Promise.resolve({ ...webhooks.find((h) => h.id === webhookId)!, secret_key: "plane_wh_new" }),
    setSlackWebhook: (_slug, integrationId, url) => {
      slackWebhooks.set(integrationId, url);
      return Promise.resolve();
    },
    emailPreferences: () => Promise.resolve({ ...emailPreferences }),
    setEmailPreferences: (changes) => {
      for (const [kind, value] of Object.entries(changes)) {
        if (kind in emailPreferences && typeof value === "boolean") emailPreferences[kind] = value;
      }
      return Promise.resolve({ ...emailPreferences });
    },
    pageContent: (_slug, pageId) => Promise.resolve(pageContents.get(pageId)?.buffer ?? new ArrayBuffer(0)),
    savePageContent: (_slug, pageId, body) => {
      pageContents.set(
        pageId,
        Uint8Array.from(atob(body.description_binary), (c) => c.charCodeAt(0))
      );
      const list = pageVersions.get(pageId) ?? [];
      const nowIso = new Date().toISOString();
      const versionId = `version-${list.length + 1}`;
      list.unshift({
        id: versionId,
        page: pageId,
        project_id: "test-project",
        description_html: body.description_html,
        description_binary: body.description_binary,
        owned_by: me.id,
        created_by: me.id,
        updated_by: me.id,
        created_at: nowIso,
        updated_at: nowIso,
        last_saved_at: nowIso,
        deleted_at: null,
      });
      pageVersions.set(pageId, list);
      return Promise.resolve();
    },
    automationRuns: (_slug, _projectId) => Promise.resolve([]),
    digitalPmState: () =>
      Promise.resolve({
        config: {
          enabled: false,
          actorId: me.id,
          cadence: "daily",
          autoCreateSubtasks: true,
          autoAssignUnowned: true,
          autoCloseStaleDays: 14,
          autoCloseParentOnDone: true,
          escalateOverdue: true,
          autoTriageIntake: true,
          nextDueMs: null,
          lastRunAt: null,
        },
        runs: [],
      }),
    updateDigitalPm: (_slug, _projectId, patch) =>
      Promise.resolve({
        config: {
          enabled: false,
          actorId: me.id,
          cadence: "daily",
          autoCreateSubtasks: true,
          autoAssignUnowned: true,
          autoCloseStaleDays: 14,
          autoCloseParentOnDone: true,
          escalateOverdue: true,
          autoTriageIntake: true,
          nextDueMs: null,
          lastRunAt: null,
          ...patch,
        },
        runs: [],
      }),
    runDigitalPm: (_slug, projectId) =>
      Promise.resolve({
        config: {
          enabled: true,
          actorId: me.id,
          cadence: "daily",
          autoCreateSubtasks: true,
          autoAssignUnowned: true,
          autoCloseStaleDays: 14,
          autoCloseParentOnDone: true,
          escalateOverdue: true,
          autoTriageIntake: true,
          nextDueMs: null,
          lastRunAt: Date.now(),
        },
        report: {
          id: "pm-run-1",
          projectId,
          ranAt: Date.now(),
          triggeredBy: "manual",
          summary: "Everything looks healthy — no Digital PM changes needed.",
          counts: {
            createdTasks: 0,
            riskMitigations: 0,
            assignedItems: 0,
            escalatedItems: 0,
            closedParents: 0,
            closedStale: 0,
            triagedIntake: 0,
          },
          actions: [],
        },
        runs: [],
      }),
    aiCustomizeAutomation: (_slug, _projectId, input) =>
      Promise.resolve({
        mode: "rule",
        summary: input.command,
        reply: `Drafted rule for "${input.command}"`,
        draft: {
          name: input.command.slice(0, 48),
          enabled: true,
          trigger: { event: "work_item_created" },
          conditions: [{ type: "open" }],
          actions: [{ action: "add_comment", comment: "Updated by Agent." }],
        },
      }),
    pageVersions: (_slug, _projectId, pageId) => Promise.resolve(pageVersions.get(pageId) ?? []),
    pageVersion: (_slug, _projectId, pageId, versionId) => {
      const version = (pageVersions.get(pageId) ?? []).find((v) => v.id === versionId);
      if (!version) return Promise.reject(new EdgeHttpError(404, { error: "version_not_found" }));
      return Promise.resolve(version);
    },
    restorePageVersion: (_slug, _projectId, pageId, versionId) => {
      const version = (pageVersions.get(pageId) ?? []).find((v) => v.id === versionId);
      if (!version) return Promise.reject(new EdgeHttpError(404, { error: "version_not_found" }));
      pageContents.set(
        pageId,
        Uint8Array.from(atob(version.description_binary), (c) => c.charCodeAt(0))
      );
      return Promise.resolve();
    },
    invalidate: () => undefined,
  };
  const path = { value: "/" };
  let next = 0;
  const context: TEdgeContext = {
    api,
    prefs: createMemoryPrefs(),
    copy: () => Promise.resolve(copy),
    newId: () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`,
    writeWaitMs: options.writeWaitMs ?? 1000,
    currentPath: () => path.value,
  };
  return { context, copy, client, server, me, workspace, members, path, slackWebhooks, signInLinks };
};
