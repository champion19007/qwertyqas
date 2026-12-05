// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { DurableObject } from "cloudflare:workers";
import { authStub } from "../auth/stub";
import type { TWorkspaceRef } from "../auth/auth-do";
import type { Env } from "../env";
import { sendAlert, defaultDeps } from "../ops/alerts";
import {
  exportDatabase,
  EXPORT_DAYS,
  exportKey,
  loadBackup,
  readMeta,
  restoreDatabase,
  storeBackup,
  utcDay,
  workspaceBackupKey,
  writeMeta,
} from "../ops/backup";
import { fail, migrate, ok, type TResult } from "../sql";
import {
  canAddMember,
  canChangeRole,
  canLeave,
  canRemoveMember,
  canSeeMemberEmails,
  canUploadFile,
  canViewWorkspace,
  isRole,
  canSeeWorkItem,
  ROLE,
  type TDenied,
  type TRole,
} from "./permissions";
import { parseClientMessage, PING, PONG, PROTOCOL_VERSION, type TPresence, type TServerMessage } from "./protocol";
import * as Y from "yjs";
import { AUTH, encode, MSG, Reader, SYNC } from "./collab";
import { EDITOR_FOLDER, workspacePrefix } from "../r2";
import {
  dropOrphanContents,
  listPageVersions,
  maybeRecordPageVersion,
  mergePageState,
  pageAccess,
  readPageState,
  readPageVersion,
  restorePageVersion,
  yDocToPreviewHtml,
} from "./pages";
import { WORKSPACE_MIGRATIONS } from "./schema";
import { cumulativeFlow, timeInState, type TStateChange } from "./insights-flow";
import { SyncEngine, type TCommitted } from "./sync/engine";
import { nextSortOrder, projectRole, snapshotFor, type TRow } from "./sync/model";
import { snapshotWrites } from "./sync/snapshots";
import { digestsFor, DIGEST_DELAY_MS } from "./email-digest";
import { chatRequest, isChatUrl, isSlackWorthy, openSlackUrl, sealSlackUrl, slackLines } from "./slack";
import {
  checkWebhookUrl,
  eventsOf,
  MAX_WEBHOOKS,
  newWebhookSecret,
  openWebhook,
  sealWebhook,
  signWebhook,
  webhookEvents,
  type TWebhookEvents,
} from "./webhooks";
import { applyDelivery, hookAnswer, hookRowId, normalize, sha256Hex, type THookRequest, type TProvider } from "./hooks";
import { aiTextToSafeHtml, isAiAvailable, runAiJson } from "../ai";
import {
  buildAutoTriagePrompt,
  validateAutoTriage,
  type TAutoTriageSuggestion,
  type TSplitSubTask,
} from "../ai-features";
import { buildSafeIdentifier, type TAiAgentPlan } from "../ai-agent";
import {
  readAiCycleWrapUpContext,
  readAiIntakeContext,
  readAiProjectContext,
  readAiSplitContext,
  readAiWeeklyRecapContext,
  readAiWorkspaceAgentContext,
  type TAiCycleWrapUpContext,
  type TAiIntakeContext,
  type TAiProjectContext,
  type TAiRecapContext,
  type TAiSplitContext,
  type TAiWorkspaceAgentContext,
} from "./ai-context";
import { CATCH_UP_CHUNK, type TCommittedOp, type TEntity, type TOperation } from "./sync/types";
import { nextLoopDueMs } from "./sync/automation";
import { computeNextRunAt, dueRecurringRules, nextRecurringDueMs, resolveRecurringStateId } from "./sync/recurrence";
import {
  dueDigitalPmProjects,
  executeDigitalPmSweep,
  nextDigitalPmDueMs,
  readDigitalPmConfig,
  readDigitalPmRuns,
  writeDigitalPmConfig,
  type TDigitalPmConfig,
  type TDigitalPmRunReport,
} from "./digital-pm";
import { TABLE, type TOpType } from "@plane/edge-sync";
import {
  formatRestRow,
  restGetProject,
  restGetWorkItem,
  restListComments,
  restListCycles,
  restListLabels,
  restListModules,
  restListProjectMembers,
  restListProjects,
  restListStates,
  restListWorkItems,
} from "./rest";

/** Header the routing Worker sets after authenticating the user. Clients cannot reach the DO directly. */
export const USER_HEADER = "x-qq-user-id";
export const MAX_SOCKETS_PER_USER = 20;
const INDEX_RETRY_MS = 30_000;
const DAILY_MS = 24 * 60 * 60 * 1000;
/** One emailed export per project every ten minutes. */
const EXPORT_GAP_MS = 10 * 60 * 1000;
const EXPORT_SKIPPED = new Set([
  "oplog",
  "notifications",
  "favorites",
  "integration_secrets",
  "agile_integrations",
  "agile_deliveries",
]);
/** The synced preview of a doc; the document itself may be larger. */
const MAX_PAGE_HTML_CHARS = 200_000;
/** Keep each outgoing ops message well under the 1 MiB WebSocket frame limit. */
export const MAX_OPS_MESSAGE_CHARS = 512 * 1024;

/** "ops" messages for already-serialised operations, each under the WebSocket frame budget. */
export const opsMessages = (parts: string[]): string[] => {
  const out: string[] = [];
  let batch: string[] = [];
  let size = 0;
  for (const part of parts) {
    if (batch.length > 0 && size + part.length > MAX_OPS_MESSAGE_CHARS) {
      out.push(`{"type":"ops","ops":[${batch.join(",")}]}`);
      batch = [];
      size = 0;
    }
    batch.push(part);
    size += part.length + 1;
  }
  if (batch.length > 0) out.push(`{"type":"ops","ops":[${batch.join(",")}]}`);
  return out;
};

export type TSnapshot = { schemaVersion: number; seq: number; entities: Record<TEntity, TRow[]> };

export type TMemberUser = { id: string; email: string; displayName: string; avatarUrl?: string };
/** Insights: the value at a share (0.5 median, 0.85) of the sorted values, to one decimal. */
const percentile = (values: number[], share: number) => {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]! * 10) / 10;
};

/** Insights: how often each key occurs, most first. */
const count = (keys: string[]) => {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts].map(([key, n]) => ({ key, count: n })).toSorted((a, b) => b.count - a.count);
};

/** Text for HTML: the three characters that matter. */
const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export type TAuditEntry = {
  seq: number;
  actor: string;
  action: string;
  entity: string;
  entity_id: string;
  project: string | null;
  fields: string[];
  at: number;
};
export type TRoadmapModule = {
  id: string;
  name: string;
  project_id: string;
  identifier: string;
  status: string;
  start_date: string | null;
  target_date: string | null;
  done: number;
  total: number;
};
export type TInitiativeView = {
  id: string;
  name: string;
  description: string;
  owner_id: string | null;
  status: string;
  target_date: string | null;
  created_by: string;
  module_ids: string[];
  done: number;
  total: number;
  latest_update?: { health: string; body: string; created_at: number; author: string | null } | null;
  milestones?: { id: string; name: string; target_date: string | null; done: number }[];
};
export type TMemberView = { userId: string; displayName: string; email?: string; role: TRole; avatarUrl: string };

type TSocketAttachment = { userId: string; clientId: string | null };
/** A live docs socket (collab.ts). pageId is set once the doc is authorised. */
type TDocAttachment = { kind: "doc"; userId: string; pageId: string | null };
/** An empty Yjs update (no structs, no deletes). Not built with new Y.Doc(): that draws a random
 * client id, which the runtime forbids at module load. */
const EMPTY_DOC = new Uint8Array([0, 0]);

export type TBackupWritten = { key: string; bytes: number; counts: Record<string, number> };
export type TRestored = { expected: Record<string, number>; actual: Record<string, number>; schemaVersion: number };

const LAST_BACKUP_DAY = "last_backup_day";
const LAST_SNAPSHOT_DAY = "last_snapshot_day";
/** Operation numbers that a restore rolled back: [after, upTo] pairs, as JSON. */
const RESTORED_RANGES = "restored_seq_ranges";
/** When the next email digest goes out (ms), or "" when none is waiting. */
const DIGEST_DUE = "digest_due_at";
/** Notifications created up to this time (s) have been emailed. */
const DIGEST_SENT_THROUGH = "digest_sent_through";
/** When daily housekeeping next runs (ms). */
const NEXT_DAILY = "next_daily_at";

const now = () => Math.floor(Date.now() / 1000);
const isoTime = (seconds: SqlStorageValue) => new Date(Number(seconds) * 1000).toISOString();
const denied = (d: TDenied) => fail(d.status, d.code);

export class WorkspaceDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private readonly schemaVersion: number;
  private readonly sync: SyncEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.schemaVersion = migrate(ctx.storage, WORKSPACE_MIGRATIONS);
    this.sync = new SyncEngine(ctx.storage);
    // Heartbeats are answered by the runtime and do not wake (or bill) the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // Daily housekeeping (operation-log compaction, member-index refresh).
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + DAILY_MS);
    });
  }

  // Reads

  private workspace(): TWorkspaceRef | undefined {
    return this.sql.exec<TWorkspaceRef>("SELECT id, slug, name FROM workspace WHERE singleton = 1").toArray()[0];
  }

  private roleOf(userId: string): TRole | null {
    const row = this.sql.exec<{ role: number }>("SELECT role FROM members WHERE user_id = ?", userId).toArray()[0];
    return row && isRole(row.role) ? row.role : null;
  }

  private adminCount() {
    return this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM members WHERE role = ?", ROLE.ADMIN).one().n;
  }

  private memberView(userId: string, withEmail: boolean): TMemberView | undefined {
    const row = this.sql
      .exec<{ user_id: string; email: string; display_name: string; role: number; avatar_url: string }>(
        "SELECT user_id, email, display_name, role, avatar_url FROM members WHERE user_id = ?",
        userId
      )
      .toArray()[0];
    if (!row || !isRole(row.role)) return undefined;
    const view: TMemberView = {
      userId: row.user_id,
      displayName: row.display_name,
      role: row.role,
      avatarUrl: row.avatar_url,
    };
    if (withEmail) view.email = row.email;
    return view;
  }

  // RPC

  /** Creates the workspace with its owner as admin. Idempotent for the same workspace id. */
  async init(input: { workspace: TWorkspaceRef; owner: TMemberUser }): Promise<TResult<null>> {
    const existing = this.workspace();
    if (existing) return existing.id === input.workspace.id ? ok(null) : fail(409, "already_initialised");
    const t = now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT INTO workspace (singleton, id, slug, name, owner_id, created_at) VALUES (1, ?, ?, ?, ?, ?)",
        input.workspace.id,
        input.workspace.slug,
        input.workspace.name,
        input.owner.id,
        t
      );
      this.sql.exec(
        "INSERT INTO members (user_id, email, display_name, role, joined_at, updated_at, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
        input.owner.id,
        input.owner.email,
        input.owner.displayName,
        ROLE.ADMIN,
        t,
        t,
        input.owner.avatarUrl ?? ""
      );
    });
    await this.pushMemberIndex();
    return ok(null);
  }

  async roleFor(userId: string): Promise<TRole | null> {
    return this.roleOf(userId);
  }

  /** Records a new owner after an accepted ownership transfer (auth-do.ts acceptOwnershipTransfer). */
  async setOwner(userId: string): Promise<void> {
    this.sql.exec("UPDATE workspace SET owner_id = ? WHERE singleton = 1", userId);
  }

  /** Whether this person is the workspace's only admin (so they cannot leave or delete their account). */
  async isSoleAdmin(userId: string): Promise<boolean> {
    return this.roleOf(userId) === ROLE.ADMIN && this.adminCount() === 1;
  }

  async info(actorId: string): Promise<TResult<{ workspace: TWorkspaceRef; role: TRole; schemaVersion: number }>> {
    const role = this.roleOf(actorId);
    const check = canViewWorkspace(role);
    const workspace = this.workspace();
    if (check || role === null) return denied(check ?? { status: 403, code: "not_a_member" });
    if (!workspace) return fail(404, "workspace_not_found");
    return ok({ workspace, role, schemaVersion: this.schemaVersion });
  }

  async listMembers(actorId: string): Promise<TResult<TMemberView[]>> {
    const role = this.roleOf(actorId);
    const check = canViewWorkspace(role);
    if (check || role === null) return denied(check ?? { status: 403, code: "not_a_member" });
    const withEmail = canSeeMemberEmails(role);
    const ids = this.sql.exec<{ user_id: string }>("SELECT user_id FROM members ORDER BY display_name").toArray();
    return ok(ids.map(({ user_id }) => this.memberView(user_id, withEmail)).filter((m) => m !== undefined));
  }

  async addMember(actorId: string, user: TMemberUser, role: unknown): Promise<TResult<TMemberView>> {
    const check = canAddMember(this.roleOf(actorId), role);
    if (check) return denied(check);
    if (!isRole(role)) return fail(400, "invalid_role");
    return this.insertMember(user, role);
  }

  /**
   * Joining by an approved email domain, as a member. The auth object has checked the domain and
   * that the person proved the address, so no admin acts here.
   */
  async joinByDomain(user: TMemberUser): Promise<TResult<TMemberView>> {
    return this.insertMember(user, ROLE.MEMBER);
  }

  private async insertMember(user: TMemberUser, role: TRole): Promise<TResult<TMemberView>> {
    if (this.roleOf(user.id) !== null) return fail(409, "already_a_member");
    const t = now();
    this.sql.exec(
      "INSERT INTO members (user_id, email, display_name, role, joined_at, updated_at, avatar_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
      user.id,
      user.email,
      user.displayName,
      role,
      t,
      t,
      user.avatarUrl ?? ""
    );
    await this.pushMemberIndex();
    return ok(this.memberView(user.id, true)!);
  }

  /** Keeps a member's name in step with their account (the account changed it). */
  async renameMember(userId: string, displayName: string): Promise<void> {
    if (this.roleOf(userId) === null) return;
    this.sql.exec("UPDATE members SET display_name = ?, updated_at = ? WHERE user_id = ?", displayName, now(), userId);
    await this.pushMemberIndex();
  }

  /** Keeps a member's profile picture in step with their account (the account changed it). */
  async setMemberAvatar(userId: string, avatarUrl: string): Promise<void> {
    this.sql.exec("UPDATE members SET avatar_url = ?, updated_at = ? WHERE user_id = ?", avatarUrl, now(), userId);
  }

  async updateMemberRole(actorId: string, targetId: string, role: unknown): Promise<TResult<TMemberView>> {
    const check = canChangeRole(actorId, this.roleOf(actorId), targetId, this.roleOf(targetId), role);
    if (check) return denied(check);
    if (!isRole(role)) return fail(400, "invalid_role");
    this.sql.exec("UPDATE members SET role = ?, updated_at = ? WHERE user_id = ?", role, now(), targetId);
    if (role === ROLE.GUEST) {
      const higherProjectRoles = this.sql
        .exec<{ id: string; project_id: string }>(
          "SELECT id, project_id FROM project_members WHERE user_id = ? AND role > ?",
          targetId,
          ROLE.GUEST
        )
        .toArray();
      for (const pm of higherProjectRoles) {
        this.deliver([
          this.sync.commitSystem(
            actorId,
            "project_member",
            "update",
            String(pm.id),
            { role: ROLE.GUEST, updated_at: now() },
            String(pm.project_id)
          ),
        ]);
      }
    }
    this.sendToUser(targetId, { type: "role", role });
    await this.pushMemberIndex();
    return ok(this.memberView(targetId, true)!);
  }

  async removeMember(actorId: string, targetId: string): Promise<TResult<null>> {
    const check = canRemoveMember(actorId, this.roleOf(actorId), targetId, this.roleOf(targetId));
    if (check) return denied(check);
    this.removeFromProjects(actorId, targetId);
    this.sql.exec("DELETE FROM members WHERE user_id = ?", targetId);
    this.disconnectUser(targetId, "removed");
    await this.pushMemberIndex();
    return ok(null);
  }

  /**
   * A directory (SCIM) deactivated or removed someone: they leave the workspace. The last admin
   * stays, so the workspace always has someone who can manage it.
   */
  async removeMemberBySystem(userId: string): Promise<TResult<null>> {
    const role = this.roleOf(userId);
    if (role === null) return ok(null);
    if (role === ROLE.ADMIN && this.adminCount() <= 1) return fail(409, "last_admin");
    this.removeFromProjects("system", userId);
    this.sql.exec("DELETE FROM members WHERE user_id = ?", userId);
    this.disconnectUser(userId, "removed");
    await this.pushMemberIndex();
    return ok(null);
  }

  /** Members as a directory sees them (SCIM). */
  scimMembers() {
    return this.sql
      .exec<{ user_id: string; email: string; display_name: string; role: number }>(
        "SELECT user_id, email, display_name, role FROM members ORDER BY joined_at"
      )
      .toArray();
  }

  async leave(actorId: string): Promise<TResult<null>> {
    const check = canLeave(this.roleOf(actorId), this.adminCount());
    if (check) return denied(check);
    this.removeFromProjects(actorId, actorId);
    this.sql.exec("DELETE FROM members WHERE user_id = ?", actorId);
    this.disconnectUser(actorId, "left");
    await this.pushMemberIndex();
    return ok(null);
  }

  /** Renames the workspace here and in the account registry (admins). */
  async renameWorkspace(actorId: string, name: string): Promise<TResult<TWorkspaceRef>> {
    const workspace = this.workspace();
    if (!workspace) return fail(404, "workspace_not_found");
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 80) return fail(400, "invalid_name");
    this.sql.exec("UPDATE workspace SET name = ? WHERE singleton = 1", trimmed);
    await authStub(this.env).renameWorkspace(workspace.id, trimmed);
    return ok({ ...workspace, name: trimmed });
  }

  /**
   * Deletes the workspace and everything in it (admins). A final export is written first and
   * kept with the daily backups (cleared by the R2 lifecycle rule after 14 days); if it cannot be
   * written, nothing is deleted. Then the account registry forgets it, its files are removed,
   * everyone connected is sent away, and this object's storage is wiped.
   */
  async deleteWorkspace(actorId: string): Promise<TResult<null>> {
    const workspace = this.workspace();
    if (!workspace || !this.isWorkspaceObject(workspace.id)) return fail(404, "workspace_not_found");
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    try {
      const backup = await this.writeBackup();
      if (!backup.ok) return fail(503, "backup_failed");
    } catch {
      return fail(503, "backup_failed");
    }
    await authStub(this.env).forgetWorkspace(workspace.id);
    const prefix = workspacePrefix(workspace.id);
    let cursor: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- pagination needs the cursor from the previous page
      const page = await this.env.FILES.list(cursor ? { prefix, cursor } : { prefix });
      // oxlint-disable-next-line no-await-in-loop
      if (page.objects.length > 0) await this.env.FILES.delete(page.objects.map((o) => o.key));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.close(4004, "workspace_deleted");
      } catch {
        // already closed
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return ok(null);
  }

  /** Every row the user may see and the seq it reflects, for a full (re)load. */
  async snapshot(actorId: string): Promise<TResult<TSnapshot>> {
    const check = canViewWorkspace(this.roleOf(actorId));
    if (check) return denied(check);
    // No await between these reads: the seq matches the rows exactly.
    return ok({
      schemaVersion: this.schemaVersion,
      seq: this.sync.currentSeq(),
      entities: snapshotFor(this.sql, actorId),
    });
  }

  /** Commits operations from a user (WebSocket path; also called directly by tests). */
  submit(actorId: string, op: TOperation, sender?: WebSocket) {
    const result = this.sync.commit(actorId, op);
    if (result.kind === "committed") {
      this.deliver(result.ops, sender);
      for (const userId of result.resync) this.sendToUser(userId, { type: "resync", seq: this.sync.currentSeq() });
      if (op.entity === "intake_item" && "snoozed_till" in op.fields) void this.setNextAlarm();
      if (op.entity === "recurring_work_item") void this.wakeForRecurring();
      if (op.entity === "intake_item" && op.type === "create") {
        const committedIntake = result.ops.find(
          (c) => c.op.entity === "intake_item" && c.op.entityId === op.entityId
        )?.op;
        const pid = committedIntake?.projectId;
        const itemId = String(op.fields.work_item_id ?? committedIntake?.fields.work_item_id ?? "");
        if (pid && itemId) this.scheduleAutoTriage(actorId, pid, itemId);
      }
    }
    return result;
  }

  private removeFromProjects(actorId: string, userId: string) {
    const memberships = this.sql
      .exec<{ id: string; project_id: string }>("SELECT id, project_id FROM project_members WHERE user_id = ?", userId)
      .toArray();
    const committed = memberships.map((m) =>
      this.sync.commitSystem(actorId, "project_member", "delete", m.id, {}, m.project_id)
    );
    this.deliver(committed);
  }

  async checkUpload(actorId: string): Promise<TResult<TWorkspaceRef>> {
    const check = canUploadFile(this.roleOf(actorId));
    const workspace = this.workspace();
    if (check) return denied(check);
    return workspace ? ok(workspace) : fail(404, "workspace_not_found");
  }

  // Doc content

  /** A page's document (one Yjs update, or null when never saved) and whether the caller may edit it. */
  async pageContent(actorId: string, pageId: string): Promise<TResult<{ state: Uint8Array | null; canEdit: boolean }>> {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return fail(404, "page_not_found");
    return ok({ state: readPageState(this.sql, pageId), canEdit: access.canEdit });
  }

  /**
   * Merges a Yjs update into a page's document and keeps the synced preview (description_html)
   * current. The html comes from the editor; it is a preview only, the document is the truth.
   */
  async savePageContent(actorId: string, pageId: string, update: Uint8Array, html: string): Promise<TResult<null>> {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return fail(404, "page_not_found");
    if (!access.canEdit) return fail(403, "page_read_only");
    if (html.length > MAX_PAGE_HTML_CHARS) return fail(413, "page_too_large");
    try {
      mergePageState(this.sql, pageId, update, now());
    } catch (error) {
      return error instanceof Error && error.message === "page_too_large"
        ? fail(413, "page_too_large")
        : fail(400, "invalid_document");
    }
    const state = readPageState(this.sql, pageId);
    if (state) {
      maybeRecordPageVersion(this.sql, pageId, String(access.page.project_id), actorId, state, html, now());
    }
    if (html !== access.page.description_html) {
      const page = access.page;
      this.deliver([
        this.sync.commitSystem(
          actorId,
          "page",
          "update",
          pageId,
          { description_html: html },
          String(page.project_id),
          String(page.owned_by)
        ),
      ]);
    }
    return ok(null);
  }

  async pageVersions(actorId: string, pageId: string): Promise<TResult<TRow[]>> {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return fail(404, "page_not_found");
    return ok(listPageVersions(this.sql, pageId));
  }

  async pageVersion(actorId: string, pageId: string, versionId: string): Promise<TResult<TRow>> {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return fail(404, "page_not_found");
    const version = readPageVersion(this.sql, pageId, versionId);
    if (!version) return fail(404, "version_not_found");
    return ok(version);
  }

  async restorePageVersion(actorId: string, pageId: string, versionId: string): Promise<TResult<null>> {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return fail(404, "page_not_found");
    if (!access.canEdit) return fail(403, "page_read_only");
    const restored = restorePageVersion(this.sql, pageId, versionId, actorId, now());
    if (!restored) return fail(404, "version_not_found");
    this.deliver([
      this.sync.commitSystem(
        actorId,
        "page",
        "update",
        pageId,
        { description_html: restored.description_html },
        String(access.page.project_id),
        String(access.page.owned_by)
      ),
    ]);
    // Close existing doc sockets for this page so clients re-fetch from the clean restored state,
    // rather than merging old bytes with their in-memory state vector
    for (const socket of this.ctx.getWebSockets("doc")) {
      const attachment = this.attachmentOf(socket) as TDocAttachment;
      if (attachment.pageId === pageId) {
        this.awareness.delete(socket);
        try {
          socket.close(4000, "version_restored");
        } catch {
          // ignore
        }
      }
    }
    return ok(null);
  }

  // Membership index

  async automationRuns(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    const pr = projectRole(this.sql, actorId, projectId);
    if (pr === null || pr < ROLE.MEMBER) return fail(403, "not_a_project_member");
    const rows = this.sql
      .exec("SELECT * FROM automation_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 100", projectId)
      .toArray();
    return ok(rows);
  }

  // REST API

  async resolveProjectId(projectIdOrIdentifier: string): Promise<string | null> {
    const project = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM projects WHERE id = ? OR identifier = ? LIMIT 1",
        projectIdOrIdentifier,
        projectIdOrIdentifier
      )
      .toArray()[0];
    return project ? String(project.id) : null;
  }

  async resolveWorkItemId(projectId: string, itemIdOrSequence: string): Promise<string | null> {
    if (/^\d+$/.test(itemIdOrSequence)) {
      const bySeq = this.sql
        .exec<{ id: string }>(
          "SELECT id FROM work_items WHERE project_id = ? AND sequence_id = ? LIMIT 1",
          projectId,
          Number(itemIdOrSequence)
        )
        .toArray()[0];
      if (bySeq) return String(bySeq.id);
    }
    const byId = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM work_items WHERE project_id = ? AND id = ? LIMIT 1",
        projectId,
        itemIdOrSequence
      )
      .toArray()[0];
    return byId ? String(byId.id) : null;
  }

  async restListProjects(actorId: string): Promise<TResult<TRow[]>> {
    return restListProjects(this.sql, actorId, this.roleOf(actorId));
  }

  async restGetProject(actorId: string, projectId: string): Promise<TResult<TRow>> {
    return restGetProject(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restListWorkItems(
    actorId: string,
    projectId: string,
    filters: Record<string, string>
  ): Promise<TResult<TRow[]>> {
    return restListWorkItems(this.sql, actorId, this.roleOf(actorId), projectId, filters);
  }

  async restGetWorkItem(actorId: string, projectId: string, itemId: string): Promise<TResult<TRow>> {
    return restGetWorkItem(this.sql, actorId, this.roleOf(actorId), projectId, itemId);
  }

  async restListStates(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    return restListStates(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restListLabels(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    return restListLabels(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restListCycles(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    return restListCycles(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restListModules(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    return restListModules(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restListComments(actorId: string, projectId: string, itemId: string): Promise<TResult<TRow[]>> {
    return restListComments(this.sql, actorId, this.roleOf(actorId), projectId, itemId);
  }

  async restListProjectMembers(actorId: string, projectId: string): Promise<TResult<TRow[]>> {
    return restListProjectMembers(this.sql, actorId, this.roleOf(actorId), projectId);
  }

  async restSubmitOp(
    actorId: string,
    entity: TEntity,
    type: TOpType,
    entityId: string,
    fields: Record<string, unknown>
  ): Promise<TResult<TRow | { id: string }>> {
    const op: TOperation = {
      id: crypto.randomUUID(),
      clientId: "rest-api",
      type,
      entity,
      entityId,
      fields,
      ts: Date.now(),
    };
    const result = this.submit(actorId, op);
    if (result.kind === "committed") {
      if (type === "delete") {
        return ok({ id: entityId });
      }
      const table = TABLE[entity];
      const row = this.sql.exec(`SELECT * FROM ${table} WHERE id = ?`, entityId).toArray()[0] as TRow | undefined;
      return ok(row ? formatRestRow(row) : { id: entityId, ...fields });
    }
    if (result.kind === "duplicate") {
      return ok({ id: entityId });
    }
    return fail(result.status, result.code);
  }

  /** Pushes the full member list to the AuthDO index; retried by alarm on failure. */
  private async pushMemberIndex() {
    try {
      await this.syncIndexNow();
    } catch (error) {
      console.error("member index sync failed; retrying", error);
      await this.ctx.storage.setAlarm(Date.now() + INDEX_RETRY_MS);
    }
  }

  private async syncIndexNow() {
    const workspace = this.workspace();
    if (!workspace) return;
    const members = this.sql
      .exec<{ userId: string; role: number }>("SELECT user_id AS userId, role FROM members")
      .toArray();
    await authStub(this.env).replaceWorkspaceMembers(workspace.id, members);
  }

  /**
   * Email digests when one is due, and daily housekeeping. Throws if the index sync fails, so the
   * runtime retries with backoff.
   */
  override async alarm() {
    const workspace = this.workspace();
    // A restore-test copy that was not wiped (the test stopped half-way): remove it.
    if (workspace && !this.isWorkspaceObject(workspace.id)) {
      await this.wipe();
      return;
    }
    const nowMs = Date.now();
    const digestDue = Number(readMeta(this.sql, DIGEST_DUE) || 0);
    const dailyDue = Number(readMeta(this.sql, NEXT_DAILY) || 0) <= nowMs;
    this.wakeupSnoozedIntake();
    this.runLoops(nowMs);
    this.runRecurring(nowMs);
    await this.runDueDigitalPms(nowMs);
    if (dailyDue) {
      this.sync.compact();
      dropOrphanContents(this.sql);
      await this.cleanupOrphanAttachments();
      writeMeta(this.sql, NEXT_DAILY, String(nowMs + DAILY_MS));
    }
    await this.setNextAlarm();
    if (digestDue && digestDue <= nowMs) await this.sendDigests();
    if (dailyDue) {
      this.dailySnapshots();
      await this.dailyBackup();
      await this.refreshDiscover();
      await this.deleteOldExports();
      this.rollOverCycles();
    }
    await this.syncIndexNow();
  }

  /** The alarm wakes for whichever comes first: the next digest, the next daily housekeeping, or expired snoozed intake. */
  private async setNextAlarm() {
    const daily = Number(readMeta(this.sql, NEXT_DAILY) || Date.now() + DAILY_MS);
    const digest = Number(readMeta(this.sql, DIGEST_DUE) || Number.POSITIVE_INFINITY);
    const earliestSnooze = Number(
      this.sql
        .exec<{ m: number | null }>(
          "SELECT min(snoozed_till) AS m FROM intake_items WHERE status = 0 AND snoozed_till IS NOT NULL"
        )
        .toArray()[0]?.m ?? 0
    );
    const snoozeDue = earliestSnooze > 0 ? earliestSnooze * 1000 : Number.POSITIVE_INFINITY;
    const loopDue = nextLoopDueMs(this.sql) ?? Number.POSITIVE_INFINITY;
    const recurringDue = nextRecurringDueMs(this.sql) ?? Number.POSITIVE_INFINITY;
    const digitalPmDue = nextDigitalPmDueMs(this.sql) ?? Number.POSITIVE_INFINITY;
    await this.ctx.storage.setAlarm(Math.min(daily, digest, snoozeDue, loopDue, recurringDue, digitalPmDue));
  }

  /** Runs the scheduled automation rules (loops) that are due. */
  runLoops(nowMs = Date.now()) {
    this.deliver(this.sync.runScheduledAutomations(nowMs));
  }

  /** A loop created or rescheduled may be due before the alarm: wake for it. */
  private async wakeForLoops() {
    const due = nextLoopDueMs(this.sql);
    if (due === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  private async wakeForDigitalPm() {
    const due = nextDigitalPmDueMs(this.sql);
    if (due === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  async runDueDigitalPms(nowMs = Date.now()) {
    for (const { projectId, config } of dueDigitalPmProjects(this.sql, nowMs)) {
      const pr = projectRole(this.sql, config.actorId, projectId);
      if (pr === null || pr < ROLE.ADMIN) continue;
      try {
        // oxlint-disable-next-line no-await-in-loop -- serial execution avoids overlapping DO writes
        await executeDigitalPmSweep({
          sql: this.sql,
          env: this.env,
          actorId: config.actorId,
          projectId,
          config,
          triggeredBy: "schedule",
          nowMs,
          submit: (uid, op) => {
            const res = this.submit(uid, { id: crypto.randomUUID(), clientId: "digital-pm", ts: Date.now(), ...op });
            return { ok: res.kind === "committed" };
          },
        });
      } catch (error) {
        console.error("digital pm scheduled sweep failed", projectId, error);
      }
    }
  }

  digitalPmState(
    actorId: string,
    projectId: string
  ): TResult<{ config: TDigitalPmConfig; runs: TDigitalPmRunReport[] }> {
    const pr = projectRole(this.sql, actorId, projectId);
    if (pr === null || pr < ROLE.MEMBER) return fail(403, "not_a_project_member");
    return ok({
      config: readDigitalPmConfig(this.sql, projectId),
      runs: readDigitalPmRuns(this.sql, projectId),
    });
  }

  updateDigitalPm(
    actorId: string,
    projectId: string,
    patch: Partial<TDigitalPmConfig>
  ): TResult<{ config: TDigitalPmConfig; runs: TDigitalPmRunReport[] }> {
    const pr = projectRole(this.sql, actorId, projectId);
    if (pr === null || pr < ROLE.ADMIN) return fail(403, "admin_required");
    const config = writeDigitalPmConfig(this.sql, projectId, patch, actorId);
    void this.wakeForDigitalPm();
    return ok({
      config,
      runs: readDigitalPmRuns(this.sql, projectId),
    });
  }

  async runDigitalPmNow(
    actorId: string,
    projectId: string
  ): Promise<TResult<{ config: TDigitalPmConfig; report: TDigitalPmRunReport; runs: TDigitalPmRunReport[] }>> {
    const pr = projectRole(this.sql, actorId, projectId);
    if (pr === null || pr < ROLE.ADMIN) return fail(403, "admin_required");
    const current = readDigitalPmConfig(this.sql, projectId);
    const activeConfig = { ...current, actorId };
    const report = await executeDigitalPmSweep({
      sql: this.sql,
      env: this.env,
      actorId,
      projectId,
      config: activeConfig,
      triggeredBy: "manual",
      nowMs: Date.now(),
      submit: (uid, op) => {
        const res = this.submit(uid, { id: crypto.randomUUID(), clientId: "digital-pm", ts: Date.now(), ...op });
        return { ok: res.kind === "committed" };
      },
    });
    void this.wakeForDigitalPm();
    return ok({
      config: readDigitalPmConfig(this.sql, projectId),
      report,
      runs: readDigitalPmRuns(this.sql, projectId),
    });
  }

  /** Runs recurring work item schedules that are due, generating items and advancing next_run_at. */
  runRecurring(nowMs = Date.now()) {
    const nowSeconds = Math.floor(nowMs / 1000);
    for (const rule of dueRecurringRules(this.sql, nowSeconds)) {
      const stateId = resolveRecurringStateId(this.sql, rule);
      const nextRunAt = computeNextRunAt(rule, Math.max(nowSeconds, rule.next_run_at));
      if (!stateId) {
        this.deliver([
          this.sync.commitSystem(
            "system",
            "recurring_work_item",
            "update",
            rule.id,
            { enabled: 0, updated_at: nowSeconds },
            rule.project_id
          ),
        ]);
        continue;
      }

      const assigneeIds = JSON.parse(rule.assignee_ids || "[]") as string[];
      const labelIds = JSON.parse(rule.label_ids || "[]") as string[];
      const res = this.submit(rule.created_by, {
        id: crypto.randomUUID(),
        clientId: "recurring",
        type: "create",
        entity: "work_item",
        entityId: crypto.randomUUID(),
        fields: {
          project_id: rule.project_id,
          name: rule.name,
          description_html: rule.description_html,
          priority: rule.priority,
          state_id: stateId,
          assignee_ids: assigneeIds,
          label_ids: labelIds,
        },
        ts: nowMs,
      });

      if (res.kind === "rejected" && (res.status === 403 || res.status === 404)) {
        this.deliver([
          this.sync.commitSystem(
            "system",
            "recurring_work_item",
            "update",
            rule.id,
            { enabled: 0, updated_at: nowSeconds },
            rule.project_id
          ),
        ]);
        continue;
      }

      this.deliver([
        this.sync.commitSystem(
          "system",
          "recurring_work_item",
          "update",
          rule.id,
          { last_run_at: nowSeconds, next_run_at: nextRunAt, updated_at: nowSeconds },
          rule.project_id
        ),
      ]);
    }
  }

  private async wakeForRecurring() {
    const due = nextRecurringDueMs(this.sql);
    if (due === null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  private wakeupSnoozedIntake() {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const expired = this.sql
      .exec<{ id: string; project_id: string }>(
        "SELECT id, project_id FROM intake_items WHERE status = 0 AND snoozed_till IS NOT NULL AND snoozed_till <= ?",
        nowSeconds
      )
      .toArray();
    for (const row of expired) {
      const committed = this.sync.commitSystem(
        "system",
        "intake_item",
        "update",
        String(row.id),
        { status: -2, snoozed_till: null, updated_at: nowSeconds },
        String(row.project_id)
      );
      this.deliver([committed]);
    }
  }

  // Email digests

  /** A digest goes out DIGEST_DELAY_MS after the first notification not yet emailed. */
  private async scheduleDigest() {
    if (readMeta(this.sql, DIGEST_DUE)) return;
    // The first digest ever covers notifications from now on, not the workspace's history.
    if (readMeta(this.sql, DIGEST_SENT_THROUGH) === undefined) {
      writeMeta(this.sql, DIGEST_SENT_THROUGH, String(now() - 1));
    }
    const due = Date.now() + DIGEST_DELAY_MS;
    writeMeta(this.sql, DIGEST_DUE, String(due));
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  /** Emails unread notifications created since the last digest. At most once: a failed send is not retried. */
  async sendDigests() {
    const workspace = this.workspace();
    // A notification made later in this second has a later created_at than upTo, so the next digest has it.
    const upTo = now() - 1;
    const after = Number(readMeta(this.sql, DIGEST_SENT_THROUGH) ?? upTo);
    const digests = digestsFor(this.sql, after, upTo);
    writeMeta(this.sql, DIGEST_SENT_THROUGH, String(upTo));
    writeMeta(this.sql, DIGEST_DUE, "");
    if (!workspace || digests.length === 0) return 0;
    try {
      return await authStub(this.env).sendNotificationDigests({
        workspaceName: workspace.name,
        link: `${new URL(this.env.APP_ORIGIN).origin}/${workspace.slug}/notifications/`,
        digests,
      });
    } catch (error) {
      console.error("notification digest failed", error);
      return 0;
    }
  }

  // Provider connections

  /** Who made a connection (the Worker reveals its signing secret to that person only). */
  hookOwner(integrationId: string): string | null {
    const row = this.sql.exec("SELECT created_by FROM agile_integrations WHERE id = ?", integrationId).toArray()[0];
    return row ? String(row.created_by) : null;
  }

  /** Applies a webhook the Worker has verified. The answer's body is JSON text. */
  async receiveHook(request: THookRequest): Promise<{ status: number; body: string }> {
    const { integrationId, body, ...rest } = request;
    const row = this.workspace()
      ? this.sql.exec("SELECT provider FROM agile_integrations WHERE id = ?", integrationId).toArray()[0]
      : undefined;
    if (!row) return hookAnswer({ status: 404, body: { error: "not_found" } });
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      payload = parsed as Record<string, unknown>;
    } catch {
      return hookAnswer({ status: 400, body: { error: "invalid_payload" } });
    }
    // Hashing is asynchronous, so the ids are worked out first. Everything after this runs
    // without an await: applyDelivery reads the connection again and the delivery is one turn.
    const delivery = normalize(row.provider as TProvider, payload, request.event);
    const ids = {
      issue: await hookRowId(integrationId, "issue", delivery.issue?.key ?? ""),
      comment: await hookRowId(integrationId, "comment", delivery.comment?.key ?? ""),
      delivery: await hookRowId(integrationId, "delivery", request.eventKey),
    };
    return hookAnswer(
      applyDelivery(
        {
          sql: this.sql,
          nowSeconds: Math.floor(Date.now() / 1000),
          submit: (actorId, entity, type, entityId, fields) =>
            this.submit(actorId, {
              id: crypto.randomUUID(),
              clientId: "provider-webhook",
              type,
              entity,
              entityId,
              fields,
              ts: Date.now(),
            }).kind === "committed",
          record: (entityId, fields, projectId) =>
            this.deliver([this.sync.commitSystem("system", "agile_delivery", "create", entityId, fields, projectId)]),
        },
        { ...rest, integrationId, payload, ids }
      )
    );
  }

  // Slack connections

  /** Stores a Slack connection's webhook address; only whoever made the connection may set it. */
  async setSlackWebhook(actorId: string, integrationId: string, url: string): Promise<TResult<null>> {
    const row = this.sql
      .exec("SELECT created_by, provider FROM agile_integrations WHERE id = ?", integrationId)
      .toArray()[0];
    if (!row || row.created_by !== actorId || row.provider !== "slack") return fail(404, "not_found");
    if (!isChatUrl(url)) return fail(400, "invalid_slack_url");
    this.sql.exec(
      "INSERT INTO integration_secrets (integration_id, value) VALUES (?, ?) ON CONFLICT(integration_id) DO UPDATE SET value = excluded.value",
      integrationId,
      await sealSlackUrl(this.env.SESSION_SECRET, integrationId, url)
    );
    return ok(null);
  }

  /** Posts what changed to each Slack connection of the projects involved: one message per connection. */
  private notifySlack(ops: TCommittedOp[]) {
    const hooks = this.sql
      .exec<{ id: string; project_id: string; value: string }>(
        `SELECT i.id, i.project_id, s.value FROM agile_integrations i JOIN integration_secrets s ON s.integration_id = i.id
         WHERE i.provider = 'slack' AND i.is_active = 1`
      )
      .toArray();
    const workspace = this.workspace();
    if (hooks.length === 0 || !workspace) return;
    const lines = slackLines(this.sql, ops, new URL(this.env.APP_ORIGIN).origin, workspace.slug);
    for (const hook of hooks) {
      const text = lines.get(hook.project_id)?.join("\n");
      // ponytail: one post per change batch; Slack allows about one a second per webhook, so a
      // burst of separate changes may be throttled. Queue and merge if that shows up.
      if (text) this.ctx.waitUntil(this.postToSlack(hook.id, hook.project_id, hook.value, text));
    }
  }

  private async postToSlack(integrationId: string, projectId: string, sealed: string, text: string) {
    let result: Record<string, unknown>;
    try {
      const target = chatRequest(await openSlackUrl(this.env.SESSION_SECRET, integrationId, sealed), text);
      if (!target) throw new Error("invalid_slack_url");
      const response = await fetch(target.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: target.body,
      });
      if (response.ok) return;
      result = { sent: false, status: response.status };
    } catch {
      result = { sent: false, error: "unreachable" };
    }
    // Failures only, so the connection screen shows why messages stopped.
    const t = Math.floor(Date.now() / 1000);
    this.deliver([
      this.sync.commitSystem(
        "system",
        "agile_delivery",
        "create",
        crypto.randomUUID(),
        {
          project_id: projectId,
          integration_id: integrationId,
          event_key: crypto.randomUUID(),
          event: "slack",
          result: JSON.stringify(result),
          created_by: "system",
          created_at: t,
          updated_at: t,
        },
        projectId
      ),
    ]);
  }

  // Description history

  /**
   * Keeps the new description of each work item a change touched. The same person's edits within
   * ten minutes update one version, so autosaving while typing does not fill the history.
   */
  private recordDescriptionVersions(ops: TCommittedOp[]) {
    const MERGE_SECONDS = 10 * 60;
    const KEEP = 50;
    for (const op of ops) {
      if (op.entity !== "work_item" || op.type === "delete" || typeof op.fields.description_html !== "string") continue;
      if (!op.projectId) continue;
      const t = now();
      const latest = this.sql
        .exec<{ id: string; owned_by: string; last_saved_at: number; description_html: string }>(
          "SELECT id, owned_by, last_saved_at, description_html FROM description_versions WHERE work_item_id = ? ORDER BY last_saved_at DESC LIMIT 1",
          op.entityId
        )
        .toArray()[0];
      // The same text again (a work item moved to another project is created anew) adds nothing.
      if (latest?.description_html === op.fields.description_html) continue;
      if (latest && latest.owned_by === op.actorId && t - latest.last_saved_at < MERGE_SECONDS) {
        this.sql.exec(
          "UPDATE description_versions SET description_html = ?, last_saved_at = ? WHERE id = ?",
          op.fields.description_html,
          t,
          latest.id
        );
        continue;
      }
      this.sql.exec(
        "INSERT INTO description_versions (id, work_item_id, project_id, description_html, owned_by, created_at, last_saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        crypto.randomUUID(),
        op.entityId,
        op.projectId,
        op.fields.description_html,
        op.actorId,
        t,
        t
      );
      this.sql.exec(
        `DELETE FROM description_versions WHERE work_item_id = ? AND id NOT IN (
           SELECT id FROM description_versions WHERE work_item_id = ? ORDER BY last_saved_at DESC LIMIT ?)`,
        op.entityId,
        op.entityId,
        KEEP
      );
    }
  }

  /** Whether this person may see the work item (and so its history). */
  private canSeeItem(actorId: string, itemId: string) {
    const item = this.sql
      .exec<{ project_id: string; created_by: string }>(
        "SELECT project_id, created_by FROM work_items WHERE id = ?",
        itemId
      )
      .toArray()[0];
    if (!item) return false;
    const project = this.sql
      .exec<{ guest_view_all_features: number }>(
        "SELECT guest_view_all_features FROM projects WHERE id = ?",
        item.project_id
      )
      .toArray()[0];
    return canSeeWorkItem(
      projectRole(this.sql, actorId, item.project_id),
      project?.guest_view_all_features === 1,
      item.created_by === actorId
    );
  }

  private versionView(row: Record<string, SqlStorageValue>, withHtml: boolean) {
    return {
      id: String(row.id),
      project: String(row.project_id),
      owned_by: String(row.owned_by),
      created_by: String(row.owned_by),
      updated_by: String(row.owned_by),
      created_at: isoTime(row.created_at),
      updated_at: isoTime(row.last_saved_at),
      last_saved_at: isoTime(row.last_saved_at),
      ...(withHtml
        ? {
            description_html: String(row.description_html),
            description_binary: null,
            description_json: null,
            description_stripped: null,
          }
        : {}),
    };
  }

  /** A work item's earlier descriptions, newest first, for anyone who may see the item. */
  async descriptionVersions(actorId: string, itemId: string) {
    if (!this.canSeeItem(actorId, itemId)) return fail(404, "not_found");
    const rows = this.sql
      .exec("SELECT * FROM description_versions WHERE work_item_id = ? ORDER BY last_saved_at DESC", itemId)
      .toArray();
    return ok(rows.map((row) => this.versionView(row, false)));
  }

  async descriptionVersion(actorId: string, itemId: string, versionId: string) {
    if (!this.canSeeItem(actorId, itemId)) return fail(404, "not_found");
    const row = this.sql
      .exec("SELECT * FROM description_versions WHERE work_item_id = ? AND id = ?", itemId, versionId)
      .toArray()[0];
    return row ? ok(this.versionView(row, true)) : fail(404, "not_found");
  }

  // Published projects

  /** Workspace admins and the project's admins may publish it (Plane: project admins). */
  private canPublish(actorId: string, projectId: string) {
    if (!this.sql.exec("SELECT 1 FROM projects WHERE id = ?", projectId).toArray().length) return false;
    return this.roleOf(actorId) === ROLE.ADMIN || projectRole(this.sql, actorId, projectId) === ROLE.ADMIN;
  }

  /** The publish settings in Plane's shape (TProjectPublishSettings). */
  private publishView(row: Record<string, SqlStorageValue>) {
    const settings = JSON.parse(String(row.settings)) as Record<string, unknown>;
    return {
      id: String(row.id),
      anchor: String(row.anchor),
      project: String(row.project_id),
      entity_identifier: String(row.project_id),
      entity_name: "project",
      workspace: this.workspace()?.id,
      inbox: null,
      is_comments_enabled: settings.is_comments_enabled === true,
      is_reactions_enabled: settings.is_reactions_enabled === true,
      is_votes_enabled: settings.is_votes_enabled === true,
      is_discoverable: settings.is_discoverable === true,
      is_contact_enabled: settings.is_contact_enabled === true,
      looking_for_people: settings.looking_for_people === true,
      looking_note: typeof settings.looking_note === "string" ? settings.looking_note : "",
      view_props: settings.view_props ?? { list: true, kanban: true },
      created_by: String(row.created_by),
      updated_by: String(row.created_by),
      created_at: new Date(Number(row.created_at) * 1000).toISOString(),
      updated_at: new Date(Number(row.updated_at) * 1000).toISOString(),
    };
  }

  private publishSettingsOf(input: Record<string, unknown>, current: Record<string, unknown> = {}) {
    const flag = (key: string) => (typeof input[key] === "boolean" ? input[key] : current[key] === true);
    const layouts = (input.view_props ?? current.view_props ?? { list: true, kanban: true }) as Record<string, unknown>;
    return JSON.stringify({
      is_comments_enabled: flag("is_comments_enabled"),
      is_reactions_enabled: flag("is_reactions_enabled"),
      is_votes_enabled: flag("is_votes_enabled"),
      // Listed on Discover, a contact form on the page, and Taiga's "looking for people".
      is_discoverable: flag("is_discoverable"),
      is_contact_enabled: flag("is_contact_enabled"),
      looking_for_people: flag("looking_for_people"),
      looking_note: (typeof input.looking_note === "string"
        ? input.looking_note
        : typeof current.looking_note === "string"
          ? current.looking_note
          : ""
      )
        .trim()
        .slice(0, 280),
      view_props: Object.fromEntries(
        ["list", "kanban", "calendar", "gantt", "spreadsheet"].map((key) => [key, layouts[key] === true])
      ),
    });
  }

  private publishedRow(projectId: string) {
    return this.sql.exec("SELECT * FROM published_projects WHERE project_id = ?", projectId).toArray()[0];
  }

  /** The project's publish settings, or null when it is not published. */
  async publishSettings(actorId: string, projectId: string) {
    if (!this.canPublish(actorId, projectId)) return fail(403, "admin_required");
    const row = this.publishedRow(projectId);
    return ok(row ? this.publishView(row) : null);
  }

  /** Publishes the project at a new unguessable address, or updates its settings if already published. */
  async publishProject(actorId: string, projectId: string, input: Record<string, unknown>) {
    const workspace = this.workspace();
    if (!workspace) return fail(404, "workspace_not_found");
    if (!this.canPublish(actorId, projectId)) return fail(403, "admin_required");
    const existing = this.publishedRow(projectId);
    if (existing) return this.updatePublish(actorId, projectId, input);
    const anchor = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(
      ""
    );
    const t = now();
    this.sql.exec(
      "INSERT INTO published_projects (project_id, id, anchor, settings, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      projectId,
      crypto.randomUUID(),
      anchor,
      this.publishSettingsOf(input),
      actorId,
      t,
      t
    );
    await authStub(this.env).registerAnchor(anchor, workspace.id, projectId);
    await this.reportToDiscover(projectId);
    return ok(this.publishView(this.publishedRow(projectId)!));
  }

  async updatePublish(actorId: string, projectId: string, input: Record<string, unknown>) {
    if (!this.canPublish(actorId, projectId)) return fail(403, "admin_required");
    const row = this.publishedRow(projectId);
    if (!row) return fail(404, "not_published");
    this.sql.exec(
      "UPDATE published_projects SET settings = ?, updated_at = ? WHERE project_id = ?",
      this.publishSettingsOf(input, JSON.parse(String(row.settings)) as Record<string, unknown>),
      now(),
      projectId
    );
    await this.reportToDiscover(projectId);
    return ok(this.publishView(this.publishedRow(projectId)!));
  }

  /**
   * Keeps Discover's entry for a published project current: listed when its admins chose so
   * (with its name, description, "looking for people" note and last-30-days activity), gone
   * otherwise. Also run by the daily housekeeping, so renames and activity follow.
   */
  private async reportToDiscover(projectId: string) {
    const workspace = this.workspace();
    const row = this.publishedRow(projectId);
    if (!workspace || !row) return;
    const settings = JSON.parse(String(row.settings)) as Record<string, unknown>;
    const project = this.sql
      .exec<{ name: string; description: string; archived_at: number | null }>(
        "SELECT name, description, archived_at FROM projects WHERE id = ?",
        projectId
      )
      .toArray()[0];
    const auth = authStub(this.env);
    if (!project || project.archived_at !== null || settings.is_discoverable !== true) {
      await auth.removeDirectory(String(row.anchor));
      return;
    }
    const activity = this.sql
      .exec<{ n: number }>(
        "SELECT count(*) AS n FROM work_items WHERE project_id = ? AND updated_at > ?",
        projectId,
        now() - 30 * 24 * 60 * 60
      )
      .one().n;
    await auth.upsertDirectory({
      anchor: String(row.anchor),
      workspaceId: workspace.id,
      name: project.name,
      description: project.description,
      lookingForPeople: settings.looking_for_people === true,
      lookingNote: typeof settings.looking_note === "string" ? settings.looking_note : "",
      activity,
    });
  }

  /**
   * Project settings > Email me a full export: every row of the project (work items, comments,
   * pages, cycles, history...) in the backup format, stored in R2 for 7 days and emailed as a
   * link. Uploaded files are listed, not copied, so R2 stays inside its free amounts.
   */
  async exportProject(actorId: string, projectId: string): Promise<TResult<{ emailed: true }>> {
    const workspace = this.workspace();
    if (!workspace) return fail(404, "workspace_not_found");
    if (!this.canPublish(actorId, projectId)) return fail(403, "admin_required");
    const metaKey = `last_export:${projectId}`;
    if (Date.now() - Number(readMeta(this.sql, metaKey) || 0) < EXPORT_GAP_MS) return fail(429, "export_too_soon");
    const actor = this.sql.exec<{ email: string }>("SELECT email FROM members WHERE user_id = ?", actorId).toArray()[0];
    const project = this.sql.exec<{ name: string }>("SELECT name FROM projects WHERE id = ?", projectId).one();
    const backup = exportDatabase(
      this.sql,
      { kind: "project", id: projectId, schemaVersion: this.schemaVersion },
      (table, columns) => {
        // Sync internals, other people's own rows (notifications, favourites) and integration secrets stay home.
        if (EXPORT_SKIPPED.has(table)) return null;
        if (table === "projects") return { where: "id = ?", args: [projectId] };
        if (table === "page_contents") {
          return { where: "page_id IN (SELECT id FROM pages WHERE project_id = ?)", args: [projectId] };
        }
        if (table === "members") {
          return { where: "user_id IN (SELECT user_id FROM project_members WHERE project_id = ?)", args: [projectId] };
        }
        return columns.includes("project_id") ? { where: "project_id = ?", args: [projectId] } : null;
      }
    );
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(
      ""
    );
    try {
      await storeBackup(this.env.FILES, exportKey(workspace.id, token), backup, (bytes) =>
        authStub(this.env).reserveR2Write(bytes, "backup")
      );
    } catch {
      return fail(507, "storage_full");
    }
    writeMeta(this.sql, metaKey, String(Date.now()));
    const link = `${new URL(this.env.APP_ORIGIN).origin}/api/exports/${workspace.id}/${token}`;
    const sent = await authStub(this.env).sendExportMail({ to: actor?.email ?? "", projectName: project.name, link });
    return sent.ok ? ok({ emailed: true }) : sent;
  }

  /** Exports older than 7 days: their links stopped working; the files go too. */
  private async deleteOldExports() {
    const workspace = this.workspace();
    if (!workspace) return;
    const cutoff = Date.now() - EXPORT_DAYS * 24 * 60 * 60 * 1000;
    const page = await this.env.FILES.list({ prefix: `exports/${workspace.id}/` });
    const old = page.objects.filter((object) => object.uploaded.getTime() < cutoff).map((object) => object.key);
    if (old.length > 0) await this.env.FILES.delete(old);
  }

  /**
   * Cycle rollover (as in Linear): once a cycle has ended, its work that is not completed or
   * cancelled moves to the project's next cycle, as system changes every open copy receives.
   * With no next cycle yet, it waits and tries again the next day. Returns how many items moved.
   */
  rollOverCycles(today = new Date().toISOString().slice(0, 10)): number {
    const ended = this.sql
      .exec<{ id: string; project_id: string; end_date: string }>(
        `SELECT id, project_id, end_date FROM cycles
         WHERE archived_at IS NULL AND rolled_over_at IS NULL AND end_date IS NOT NULL AND substr(end_date, 1, 10) < ?`,
        today
      )
      .toArray();
    const moved = [];
    for (const cycle of ended) {
      const next = this.sql
        .exec<{ id: string }>(
          `SELECT id FROM cycles WHERE project_id = ? AND id != ? AND archived_at IS NULL AND start_date IS NOT NULL
             AND substr(start_date, 1, 10) >= substr(?, 1, 10)
           ORDER BY start_date LIMIT 1`,
          cycle.project_id,
          cycle.id,
          cycle.end_date
        )
        .toArray()[0];
      if (!next) continue;
      const open = this.sql
        .exec<{ id: string }>(
          `SELECT w.id FROM work_items w JOIN states s ON s.id = w.state_id
           WHERE w.cycle_id = ? AND w.archived_at IS NULL AND s.state_group NOT IN ('completed', 'cancelled')`,
          cycle.id
        )
        .toArray();
      for (const item of open) {
        moved.push(
          this.sync.commitSystem("system", "work_item", "update", item.id, { cycle_id: next.id }, cycle.project_id)
        );
      }
      this.sql.exec("UPDATE cycles SET rolled_over_at = ? WHERE id = ?", now(), cycle.id);
    }
    if (moved.length > 0) this.deliver(moved);
    return moved.length;
  }

  // Initiatives and roadmap

  /** Projects whose work this person can see (project members only, as in the snapshot). */
  private contentProjects(actorId: string): Set<string> {
    return new Set(
      this.sql
        .exec<{ project_id: string }>("SELECT project_id FROM project_members WHERE user_id = ?", actorId)
        .toArray()
        .map((row) => row.project_id)
    );
  }

  /** Modules this person can see, with dates, status and progress (completed of not-cancelled work). */
  private visibleModules(actorId: string) {
    const projects = this.contentProjects(actorId);
    return this.sql
      .exec<{
        id: string;
        name: string;
        project_id: string;
        identifier: string;
        status: string;
        start_date: string | null;
        target_date: string | null;
        done: number;
        total: number;
      }>(
        `SELECT m.id, m.name, m.project_id, p.identifier, m.status, m.start_date, m.target_date,
           (SELECT count(*) FROM work_items w JOIN states s ON s.id = w.state_id
              WHERE w.archived_at IS NULL AND s.state_group = 'completed'
                AND EXISTS (SELECT 1 FROM json_each(w.module_ids) WHERE value = m.id)) AS done,
           (SELECT count(*) FROM work_items w JOIN states s ON s.id = w.state_id
              WHERE w.archived_at IS NULL AND s.state_group != 'cancelled'
                AND EXISTS (SELECT 1 FROM json_each(w.module_ids) WHERE value = m.id)) AS total
         FROM modules m JOIN projects p ON p.id = m.project_id
         WHERE m.archived_at IS NULL AND p.archived_at IS NULL
         ORDER BY coalesce(m.start_date, m.target_date, '9999'), m.name`
      )
      .toArray()
      .filter((module) => projects.has(module.project_id));
  }

  /** Initiatives with the modules this person can see in each, and their combined progress. */
  listInitiatives(actorId: string): TResult<{ initiatives: TInitiativeView[]; modules: TRoadmapModule[] }> {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    const modules = this.visibleModules(actorId);
    const byId = new Map(modules.map((module) => [module.id, module]));
    const links = this.sql
      .exec<{ initiative_id: string; module_id: string }>("SELECT initiative_id, module_id FROM initiative_modules")
      .toArray();
    const initiatives = this.sql
      .exec<{
        id: string;
        name: string;
        description: string;
        owner_id: string | null;
        status: string;
        target_date: string | null;
        created_by: string;
      }>("SELECT id, name, description, owner_id, status, target_date, created_by FROM initiatives ORDER BY created_at")
      .toArray()
      .map((initiative) => {
        const mine = links
          .filter((link) => link.initiative_id === initiative.id)
          .map((link) => byId.get(link.module_id))
          .filter((module) => module !== undefined);
        const latest = this.sql
          .exec<{ health: string; body: string; created_at: number; author: string | null }>(
            `SELECT u.health, u.body, u.created_at, m.display_name AS author FROM initiative_updates u
             LEFT JOIN members m ON m.user_id = u.created_by
             WHERE u.initiative_id = ? ORDER BY u.created_at DESC, u.rowid DESC LIMIT 1`,
            initiative.id
          )
          .toArray()[0];
        const milestones = this.sql
          .exec<{ id: string; name: string; target_date: string | null; done: number }>(
            `SELECT id, name, target_date, done FROM initiative_milestones
             WHERE initiative_id = ? ORDER BY coalesce(target_date, '9999'), created_at`,
            initiative.id
          )
          .toArray();
        // The row is this query's own object, so the totals go straight onto it.
        return Object.assign(initiative, {
          module_ids: mine.map((module) => module.id),
          done: mine.reduce((sum, module) => sum + module.done, 0),
          total: mine.reduce((sum, module) => sum + module.total, 0),
          latest_update: latest ?? null,
          milestones,
        });
      });
    return ok({ initiatives, modules });
  }

  /** Creates (no id) or updates an initiative. Members and admins; guests cannot. */
  saveInitiative(actorId: string, id: string | null, input: Record<string, unknown>): TResult<{ id: string }> {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    const existing = id ? this.sql.exec("SELECT id FROM initiatives WHERE id = ?", id).toArray()[0] : undefined;
    if (id && !existing) return fail(404, "initiative_not_found");
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 255) : undefined;
    if (!id && !name) return fail(400, "name_required");
    if ("status" in input && !["planned", "active", "completed"].includes(String(input.status)))
      return fail(400, "invalid_status");
    const targetDate = input.target_date;
    if (targetDate !== undefined && targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate)))
      return fail(400, "invalid_target_date");
    const ownerId = input.owner_id;
    if (ownerId !== undefined && ownerId !== null && this.roleOf(String(ownerId)) === null)
      return fail(400, "owner_not_a_member");
    // Linking needs to see the module; links to modules the person cannot see are kept as they are.
    const visible = new Set(this.visibleModules(actorId).map((module) => module.id));
    const moduleIds = Array.isArray(input.module_ids) ? [...new Set(input.module_ids.map(String))] : undefined;
    if (moduleIds?.some((moduleId) => !visible.has(moduleId))) return fail(400, "module_not_found");

    const initiativeId = id ?? crypto.randomUUID();
    const t = now();
    this.ctx.storage.transactionSync(() => {
      if (!id) {
        this.sql.exec(
          "INSERT INTO initiatives (id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          initiativeId,
          name,
          actorId,
          t,
          t
        );
      }
      const set = (column: string, value: unknown) =>
        this.sql.exec(`UPDATE initiatives SET ${column} = ?, updated_at = ? WHERE id = ?`, value, t, initiativeId);
      if (name) set("name", name);
      if (typeof input.description === "string") set("description", input.description.slice(0, 5000));
      if ("status" in input) set("status", String(input.status));
      if (targetDate !== undefined) set("target_date", targetDate);
      if (ownerId !== undefined) set("owner_id", ownerId);
      if (moduleIds) {
        for (const moduleId of visible) {
          this.sql.exec(
            "DELETE FROM initiative_modules WHERE initiative_id = ? AND module_id = ?",
            initiativeId,
            moduleId
          );
        }
        for (const moduleId of moduleIds) {
          this.sql.exec(
            "INSERT INTO initiative_modules (initiative_id, module_id) VALUES (?, ?)",
            initiativeId,
            moduleId
          );
        }
      }
    });
    return ok({ id: initiativeId });
  }

  private initiativeExists(id: string) {
    return this.sql.exec("SELECT 1 FROM initiatives WHERE id = ?", id).toArray().length > 0;
  }

  /** Members post how an initiative is going: on track, at risk or off track, with a note. */
  postInitiativeUpdate(actorId: string, initiativeId: string, input: Record<string, unknown>): TResult<{ id: string }> {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    if (!this.initiativeExists(initiativeId)) return fail(404, "initiative_not_found");
    if (!["on_track", "at_risk", "off_track"].includes(String(input.health))) return fail(400, "invalid_health");
    const id = crypto.randomUUID();
    this.sql.exec(
      "INSERT INTO initiative_updates (id, initiative_id, health, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      initiativeId,
      String(input.health),
      typeof input.body === "string" ? input.body.slice(0, 5000) : "",
      actorId,
      now()
    );
    return ok({ id });
  }

  /** An initiative's updates, newest first. */
  initiativeUpdates(actorId: string, initiativeId: string) {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    if (!this.initiativeExists(initiativeId)) return fail(404, "initiative_not_found");
    return ok(
      this.sql
        .exec<{ id: string; health: string; body: string; created_at: number; author: string | null }>(
          `SELECT u.id, u.health, u.body, u.created_at, m.display_name AS author FROM initiative_updates u
           LEFT JOIN members m ON m.user_id = u.created_by
           WHERE u.initiative_id = ? ORDER BY u.created_at DESC, u.rowid DESC LIMIT 100`,
          initiativeId
        )
        .toArray()
    );
  }

  /** Adds (no id), changes or ticks off a milestone. Members and admins. */
  saveMilestone(
    actorId: string,
    initiativeId: string,
    milestoneId: string | null,
    input: Record<string, unknown>
  ): TResult<{ id: string }> {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    if (!this.initiativeExists(initiativeId)) return fail(404, "initiative_not_found");
    if (
      milestoneId &&
      this.sql
        .exec("SELECT 1 FROM initiative_milestones WHERE id = ? AND initiative_id = ?", milestoneId, initiativeId)
        .toArray().length === 0
    )
      return fail(404, "milestone_not_found");
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 255) : undefined;
    if (!milestoneId && !name) return fail(400, "name_required");
    const targetDate = input.target_date;
    if (targetDate !== undefined && targetDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate)))
      return fail(400, "invalid_target_date");
    const id = milestoneId ?? crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      if (!milestoneId) {
        this.sql.exec(
          "INSERT INTO initiative_milestones (id, initiative_id, name, created_at) VALUES (?, ?, ?, ?)",
          id,
          initiativeId,
          name,
          now()
        );
      }
      if (name) this.sql.exec("UPDATE initiative_milestones SET name = ? WHERE id = ?", name, id);
      if (targetDate !== undefined)
        this.sql.exec("UPDATE initiative_milestones SET target_date = ? WHERE id = ?", targetDate, id);
      if (typeof input.done === "boolean")
        this.sql.exec("UPDATE initiative_milestones SET done = ? WHERE id = ?", input.done ? 1 : 0, id);
    });
    return ok({ id });
  }

  deleteMilestone(actorId: string, initiativeId: string, milestoneId: string): TResult<null> {
    const role = this.roleOf(actorId);
    if (role === null || role < ROLE.MEMBER) return fail(403, "member_required");
    this.sql.exec("DELETE FROM initiative_milestones WHERE id = ? AND initiative_id = ?", milestoneId, initiativeId);
    return ok(null);
  }

  // Workspace labels

  /** Workspace settings > Labels (admins): every label name in use, with its colour and how many projects have it. */
  workspaceLabels(actorId: string) {
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    const projects = this.sql
      .exec<{ n: number }>("SELECT count(*) AS n FROM projects WHERE archived_at IS NULL")
      .one().n;
    const labels = this.sql
      .exec<{ name: string; color: string; projects: number }>(
        `SELECT min(l.name) AS name, min(l.color) AS color, count(DISTINCT l.project_id) AS projects
         FROM labels l JOIN projects p ON p.id = l.project_id WHERE p.archived_at IS NULL
         GROUP BY lower(l.name) ORDER BY lower(l.name)`
      )
      .toArray();
    return ok({ labels, projects });
  }

  /** Adds a label to every project that lacks one of that name (any case), as system changes everyone receives. */
  addLabelEverywhere(actorId: string, input: Record<string, unknown>): TResult<{ added: number }> {
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 255) : "";
    if (!name) return fail(400, "name_required");
    const color = typeof input.color === "string" && /^#[0-9a-fA-F]{6}$/.test(input.color) ? input.color : "#858e96";
    const missing = this.sql
      .exec<{ id: string }>(
        `SELECT id FROM projects WHERE archived_at IS NULL
         AND id NOT IN (SELECT project_id FROM labels WHERE lower(name) = lower(?))`,
        name
      )
      .toArray();
    const t = now();
    const added = missing.map((project) =>
      this.sync.commitSystem(
        actorId,
        "label",
        "create",
        crypto.randomUUID(),
        {
          project_id: project.id,
          name,
          color,
          sort_order: nextSortOrder(this.sql, "labels", project.id),
          created_by: actorId,
          created_at: t,
          updated_at: t,
        },
        project.id
      )
    );
    if (added.length > 0) this.deliver(added);
    return ok({ added: added.length });
  }

  // Insights

  /**
   * Insights (as in Linear, and a little more): weekly created and completed work, cycle and lead
   * times (median and 85th percentile, last 90 days), open work by state, priority and assignee,
   * cycle velocity, stale work, cumulative flow and time in state. Projects the person is in;
   * optionally one project.
   */
  insights(actorId: string, projectId: string | null, nowSeconds = now()) {
    if (this.roleOf(actorId) === null) return fail(403, "not_a_member");
    const mine = this.contentProjects(actorId);
    if (projectId && !mine.has(projectId)) return fail(404, "project_not_found");
    const projects = projectId ? [projectId] : [...mine];
    const marks = projects.map(() => "?").join(", ") || "''";
    const DAY = 24 * 60 * 60;
    const items = this.sql
      .exec<{
        id: string;
        name: string;
        project_id: string;
        identifier: string;
        sequence_id: number;
        created_at: number;
        updated_at: number;
        priority: string;
        assignee_ids: string;
        cycle_id: string | null;
        state_group: string;
      }>(
        `SELECT w.id, w.name, w.project_id, p.identifier, w.sequence_id, w.created_at, w.updated_at, w.priority,
           w.assignee_ids, w.cycle_id, s.state_group
         FROM work_items w JOIN states s ON s.id = w.state_id JOIN projects p ON p.id = w.project_id
         WHERE w.project_id IN (${marks})`,
        ...projects
      )
      .toArray();
    // When each item entered a started and a completed state (from its history).
    // The same single pass also keeps every change for cumulative flow and time in state.
    const entered = new Map<string, { started?: number; completed?: number }>();
    const changes: TStateChange[] = [];
    for (const row of this.sql
      .exec<{
        work_item_id: string;
        created_at: number;
        state_group: string | null;
        old_group: string | null;
        old_name: string | null;
      }>(
        `SELECT a.work_item_id, a.created_at, s.state_group, o.state_group AS old_group, o.name AS old_name
         FROM work_item_activities a
         LEFT JOIN states s ON s.id = a.new_identifier LEFT JOIN states o ON o.id = a.old_identifier
         WHERE a.field = 'state' AND a.project_id IN (${marks}) ORDER BY a.created_at`,
        ...projects
      )
      .toArray()) {
      changes.push(row);
      const times = entered.get(row.work_item_id) ?? {};
      if (row.state_group === "started" && times.started === undefined) times.started = row.created_at;
      if (row.state_group === "completed") times.completed = row.created_at;
      entered.set(row.work_item_id, times);
    }
    const completedAt = (item: (typeof items)[number]) =>
      item.state_group === "completed" ? (entered.get(item.id)?.completed ?? item.updated_at) : undefined;

    // Twelve weeks, Monday to Sunday (UTC), oldest first.
    const today = new Date(nowSeconds * 1000);
    const monday =
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - ((today.getUTCDay() + 6) % 7)) / 1000;
    const weeks = Array.from({ length: 12 }, (_, index) => monday - (11 - index) * 7 * DAY);
    const weekOf = (at: number) => weeks.findLastIndex((start) => at >= start);
    const created = weeks.map(() => 0);
    const completed = weeks.map(() => 0);
    for (const item of items) {
      const c = weekOf(item.created_at);
      if (c >= 0) created[c]! += 1;
      const done = completedAt(item);
      const d = done === undefined ? -1 : weekOf(done);
      if (d >= 0) completed[d]! += 1;
    }

    const recent = items
      .map((item) => ({ item, done: completedAt(item) }))
      .filter(
        (entry): entry is { item: (typeof items)[number]; done: number } =>
          entry.done !== undefined && entry.done >= nowSeconds - 90 * DAY
      );
    const leadDays = recent.map(({ item, done }) => (done - item.created_at) / DAY);
    const cycleDays = recent
      .map(({ item, done }) => {
        const started = entered.get(item.id)?.started;
        return started === undefined || started > done ? undefined : (done - started) / DAY;
      })
      .filter((days): days is number => days !== undefined);

    const open = items.filter((item) => item.state_group !== "completed" && item.state_group !== "cancelled");
    const names = new Map(
      this.sql
        .exec<{ user_id: string; display_name: string }>("SELECT user_id, display_name FROM members")
        .toArray()
        .map((member) => [member.user_id, member.display_name])
    );
    const assignees = open.flatMap((item) => {
      const ids = JSON.parse(item.assignee_ids || "[]") as string[];
      return ids.length === 0 ? ["Unassigned"] : ids.map((id) => names.get(id) ?? "Former member");
    });

    const cycles = this.sql
      .exec<{ id: string; name: string; start_date: string | null; end_date: string | null }>(
        `SELECT id, name, start_date, end_date FROM cycles
         WHERE project_id IN (${marks}) AND archived_at IS NULL AND start_date IS NOT NULL
           AND substr(start_date, 1, 10) <= ? ORDER BY start_date DESC LIMIT 6`,
        ...projects,
        today.toISOString().slice(0, 10)
      )
      .toArray()
      .toReversed()
      .map((cycle) => {
        const inCycle = items.filter((item) => item.cycle_id === cycle.id && item.state_group !== "cancelled");
        return {
          name: cycle.name,
          start_date: cycle.start_date,
          end_date: cycle.end_date,
          scope: inCycle.length,
          completed: inCycle.filter((item) => item.state_group === "completed").length,
        };
      });

    return ok({
      weeks: weeks.map((start, index) => ({
        start: new Date(start * 1000).toISOString().slice(0, 10),
        created: created[index]!,
        completed: completed[index]!,
      })),
      cycle_time: { median: percentile(cycleDays, 0.5), p85: percentile(cycleDays, 0.85), items: cycleDays.length },
      lead_time: { median: percentile(leadDays, 0.5), p85: percentile(leadDays, 0.85), items: leadDays.length },
      open: {
        total: open.length,
        by_state: count(open.map((item) => item.state_group)),
        by_priority: count(open.map((item) => item.priority)),
        by_assignee: count(assignees),
        stale: open.filter((item) => item.updated_at < nowSeconds - 30 * DAY).length,
      },
      cycles,
      // Daily over the same twelve weeks; time in state for stays that ended in them.
      flow: cumulativeFlow(
        items,
        changes.filter((change) => change.created_at >= weeks[0]!),
        weeks[0]!,
        nowSeconds
      ),
      time_in_state: timeInState(items, changes, weeks[0]!),
      completed_items: recent.map(({ item, done }) => ({
        key: `${item.identifier}-${item.sequence_id}`,
        name: item.name,
        created_at: item.created_at,
        completed_at: done,
        lead_days: Math.round(((done - item.created_at) / DAY) * 10) / 10,
      })),
    });
  }

  // Inbound webhooks

  /** Whether a project has an inbound address (its token is never shown again). */
  inboundHook(actorId: string, projectId: string): TResult<{ enabled: boolean }> {
    if (projectRole(this.sql, actorId, projectId) !== ROLE.ADMIN && this.roleOf(actorId) !== ROLE.ADMIN)
      return fail(403, "admin_required");
    return ok({
      enabled: this.sql.exec("SELECT 1 FROM inbound_hooks WHERE project_id = ?", projectId).toArray().length > 0,
    });
  }

  /** Makes (or replaces) a project's inbound token and returns it once. Project or workspace admins. */
  async createInboundHook(actorId: string, projectId: string): Promise<TResult<{ token: string }>> {
    if (projectRole(this.sql, actorId, projectId) !== ROLE.ADMIN && this.roleOf(actorId) !== ROLE.ADMIN)
      return fail(403, "admin_required");
    const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join(
      ""
    );
    this.sql.exec(
      `INSERT INTO inbound_hooks (project_id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET token_hash = excluded.token_hash, created_by = excluded.created_by,
         created_at = excluded.created_at, window_start = 0, window_count = 0`,
      projectId,
      await sha256Hex(token),
      actorId,
      now()
    );
    return ok({ token });
  }

  deleteInboundHook(actorId: string, projectId: string): TResult<null> {
    if (projectRole(this.sql, actorId, projectId) !== ROLE.ADMIN && this.roleOf(actorId) !== ROLE.ADMIN)
      return fail(403, "admin_required");
    this.sql.exec("DELETE FROM inbound_hooks WHERE project_id = ?", projectId);
    return ok(null);
  }

  /**
   * A POST to the inbound address: a work item made as the address's creator, into intake when the
   * project uses it (its admins are told). At most 60 an hour per project.
   */
  async receiveInbound(
    projectId: string,
    token: string,
    input: Record<string, unknown>
  ): Promise<TResult<{ id: string; key: string }>> {
    const hook = this.sql
      .exec<{ token_hash: string; created_by: string; window_start: number; window_count: number }>(
        "SELECT token_hash, created_by, window_start, window_count FROM inbound_hooks WHERE project_id = ?",
        projectId
      )
      .toArray()[0];
    if (!hook || hook.token_hash !== (await sha256Hex(token))) return fail(404, "not_found");
    const t = now();
    const fresh = t - hook.window_start >= 3600;
    if (!fresh && hook.window_count >= 60) return fail(429, "too_many_requests");
    const title = String(input.title ?? input.name ?? "")
      .trim()
      .slice(0, 255);
    if (!title) return fail(400, "title_required");
    const text = String(input.description ?? input.body ?? "").slice(0, 20_000);
    const descriptionHtml = text.trim()
      ? text
          .split("\n")
          .map((line) => `<p>${escapeText(line)}</p>`)
          .join("")
      : "";
    const priority = ["urgent", "high", "medium", "low", "none"].includes(String(input.priority))
      ? String(input.priority)
      : "none";
    const project = this.sql
      .exec<{ inbox_view: number; identifier: string }>(
        "SELECT inbox_view, identifier FROM projects WHERE id = ? AND archived_at IS NULL",
        projectId
      )
      .toArray()[0];
    if (!project) return fail(404, "not_found");
    const itemId = crypto.randomUUID();
    const make = (entity: TOperation["entity"], entityId: string, fields: Record<string, unknown>) =>
      this.submit(hook.created_by, {
        id: crypto.randomUUID(),
        clientId: "inbound-webhook",
        type: "create",
        entity,
        entityId,
        fields,
        ts: Date.now(),
      });
    const created = make("work_item", itemId, {
      project_id: projectId,
      name: title,
      description_html: descriptionHtml,
      priority,
    });
    if (created.kind !== "committed") return fail(400, "work_item_refused");
    if (project.inbox_view === 1) make("intake_item", crypto.randomUUID(), { work_item_id: itemId, source: "FORMS" });
    this.sql.exec(
      "UPDATE inbound_hooks SET window_start = ?, window_count = ? WHERE project_id = ?",
      fresh ? t : hook.window_start,
      fresh ? 1 : hook.window_count + 1,
      projectId
    );
    const sequence = this.sql
      .exec<{ sequence_id: number }>("SELECT sequence_id FROM work_items WHERE id = ?", itemId)
      .one().sequence_id;
    return ok({ id: itemId, key: `${project.identifier}-${sequence}` });
  }

  // Work item templates

  /** A project's templates, for its members. */
  listTemplates(actorId: string, projectId: string) {
    if (projectRole(this.sql, actorId, projectId) === null) return fail(404, "project_not_found");
    return ok(
      this.sql
        .exec<{
          id: string;
          name: string;
          title: string;
          description_html: string;
          priority: string;
          label_ids: string;
        }>(
          "SELECT id, name, title, description_html, priority, label_ids FROM work_item_templates WHERE project_id = ? ORDER BY name",
          projectId
        )
        .toArray()
        .map((row) => Object.assign(row, { label_ids: JSON.parse(row.label_ids) as string[] }))
    );
  }

  /** Creates (no id) or updates a template. Project members and admins; guests cannot. */
  saveTemplate(
    actorId: string,
    projectId: string,
    templateId: string | null,
    input: Record<string, unknown>
  ): TResult<{ id: string }> {
    const role = projectRole(this.sql, actorId, projectId);
    if (role === null) return fail(404, "project_not_found");
    if (role < ROLE.MEMBER) return fail(403, "member_required");
    if (
      templateId &&
      this.sql
        .exec("SELECT 1 FROM work_item_templates WHERE id = ? AND project_id = ?", templateId, projectId)
        .toArray().length === 0
    )
      return fail(404, "template_not_found");
    const name = typeof input.name === "string" ? input.name.trim().slice(0, 255) : undefined;
    if (!templateId && !name) return fail(400, "name_required");
    if ("priority" in input && !["urgent", "high", "medium", "low", "none"].includes(String(input.priority)))
      return fail(400, "invalid_priority");
    let labelIds: string[] | undefined;
    if (Array.isArray(input.label_ids)) {
      labelIds = [...new Set(input.label_ids.map(String))];
      const known = new Set(
        this.sql
          .exec<{ id: string }>("SELECT id FROM labels WHERE project_id = ?", projectId)
          .toArray()
          .map((row) => row.id)
      );
      if (labelIds.some((id) => !known.has(id))) return fail(400, "label_not_found");
    }
    const id = templateId ?? crypto.randomUUID();
    const t = now();
    this.ctx.storage.transactionSync(() => {
      if (!templateId) {
        this.sql.exec(
          "INSERT INTO work_item_templates (id, project_id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          id,
          projectId,
          name,
          actorId,
          t,
          t
        );
      }
      const set = (column: string, value: unknown) =>
        this.sql.exec(`UPDATE work_item_templates SET ${column} = ?, updated_at = ? WHERE id = ?`, value, t, id);
      if (name) set("name", name);
      if (typeof input.title === "string") set("title", input.title.slice(0, 255));
      if (typeof input.description_html === "string") set("description_html", input.description_html.slice(0, 50_000));
      if ("priority" in input) set("priority", String(input.priority));
      if (labelIds) set("label_ids", JSON.stringify(labelIds));
    });
    return ok({ id });
  }

  deleteTemplate(actorId: string, projectId: string, templateId: string): TResult<null> {
    const role = projectRole(this.sql, actorId, projectId);
    if (role === null) return fail(404, "project_not_found");
    if (role < ROLE.MEMBER) return fail(403, "member_required");
    this.sql.exec("DELETE FROM work_item_templates WHERE id = ? AND project_id = ?", templateId, projectId);
    return ok(null);
  }

  // AI context & mutations

  aiProjectContext(actorId: string, projectId: string): TResult<TAiProjectContext> {
    return readAiProjectContext(this.sql, actorId, projectId);
  }

  aiIntakeContext(actorId: string, projectId: string, workItemId: string): TResult<TAiIntakeContext> {
    return readAiIntakeContext(this.sql, actorId, projectId, workItemId);
  }

  applyAutoTriage(
    actorId: string,
    projectId: string,
    workItemId: string,
    suggestion: TAutoTriageSuggestion,
    forcePriority = true
  ): TResult<{
    workItemId: string;
    intakeId: string;
    priority: string | null;
    addedLabelIds: string[];
    duplicateOfId: string | null;
  }> {
    const ctxRes = readAiIntakeContext(this.sql, actorId, projectId, workItemId);
    if (!ctxRes.ok) return ctxRes;
    const ctx = ctxRes.value;

    const existingLabels = new Set(ctx.item.label_ids);
    const addedLabelIds = suggestion.label_ids.filter((id) => !existingLabels.has(id));
    const mergedLabels = addedLabelIds.length > 0 ? [...existingLabels, ...addedLabelIds] : null;
    const nextPriority =
      suggestion.priority !== "none" &&
      (forcePriority || ctx.item.priority === "none") &&
      suggestion.priority !== ctx.item.priority
        ? suggestion.priority
        : null;
    const nextDuplicate =
      suggestion.duplicate_of_id &&
      suggestion.duplicate_of_id !== ctx.existingDuplicateTo &&
      (!ctx.existingDuplicateTo || forcePriority)
        ? suggestion.duplicate_of_id
        : null;

    const itemFields: Record<string, unknown> = {};
    if (mergedLabels) itemFields.label_ids = mergedLabels;
    if (nextPriority) itemFields.priority = nextPriority;
    if (Object.keys(itemFields).length > 0) {
      const res = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-triage",
        type: "update",
        entity: "work_item",
        entityId: workItemId,
        fields: itemFields,
        ts: Date.now(),
      });
      if (res.kind === "rejected") return fail(res.status, res.code);
    }

    if (nextDuplicate) {
      const res = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-triage",
        type: "update",
        entity: "intake_item",
        entityId: ctx.intakeId,
        fields: { duplicate_to: nextDuplicate },
        ts: Date.now(),
      });
      if (res.kind === "rejected") return fail(res.status, res.code);
    }

    return ok({
      workItemId,
      intakeId: ctx.intakeId,
      priority: nextPriority,
      addedLabelIds,
      duplicateOfId: nextDuplicate,
    });
  }

  private scheduleAutoTriage(actorId: string, projectId: string, workItemId: string) {
    if (!isAiAvailable(this.env)) return;
    this.ctx.waitUntil(
      (async () => {
        try {
          if (!(await authStub(this.env).allowAiCall(actorId))) return;
          const ctxRes = this.aiIntakeContext(actorId, projectId, workItemId);
          if (!ctxRes.ok) return;
          const suggestion = await runAiJson(this.env, buildAutoTriagePrompt(ctxRes.value), (raw) =>
            validateAutoTriage(ctxRes.value, raw)
          );
          this.applyAutoTriage(actorId, projectId, workItemId, suggestion, false);
        } catch {
          // Best-effort background triage; manual Auto-triage in Intake remains available.
        }
      })()
    );
  }

  aiSplitContext(actorId: string, projectId: string, workItemId: string): TResult<TAiSplitContext> {
    return readAiSplitContext(this.sql, actorId, projectId, workItemId);
  }

  applySplitTasks(
    actorId: string,
    projectId: string,
    parentItemId: string,
    tasks: TSplitSubTask[]
  ): TResult<{ items: { id: string; key: string; name: string; priority: string }[] }> {
    const ctxRes = readAiSplitContext(this.sql, actorId, projectId, parentItemId);
    if (!ctxRes.ok) return ctxRes;
    const ctx = ctxRes.value;
    const defaultState = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM states WHERE project_id = ? AND is_triage = 0 ORDER BY is_default DESC, sort_order ASC LIMIT 1",
        projectId
      )
      .toArray()[0];

    const items: { id: string; key: string; name: string; priority: string }[] = [];
    for (const task of tasks.slice(0, 12)) {
      const entityId = crypto.randomUUID();
      const fields: Record<string, unknown> = {
        project_id: projectId,
        name: task.name,
        description_html: task.description_html,
        priority: task.priority,
        parent_id: parentItemId,
      };
      if (defaultState) fields.state_id = defaultState.id;
      const res = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-split",
        type: "create",
        entity: "work_item",
        entityId,
        fields,
        ts: Date.now(),
      });
      if (res.kind !== "committed")
        return res.kind === "rejected" ? fail(res.status, res.code) : fail(400, "split_failed");
      const createdRow = this.sql
        .exec<{ sequence_id: number }>("SELECT sequence_id FROM work_items WHERE id = ?", entityId)
        .toArray()[0];
      items.push({
        id: entityId,
        key: `${ctx.project.identifier}-${createdRow?.sequence_id ?? 0}`,
        name: task.name,
        priority: task.priority,
      });
    }
    return ok({ items });
  }

  aiWeeklyRecapContext(actorId: string, projectId: string): TResult<TAiRecapContext> {
    return readAiWeeklyRecapContext(this.sql, actorId, projectId);
  }

  aiCycleWrapUpContext(actorId: string, projectId: string, cycleId: string): TResult<TAiCycleWrapUpContext> {
    return readAiCycleWrapUpContext(this.sql, actorId, projectId, cycleId);
  }

  aiAgentContext(actorId: string, projectId?: string): TResult<TAiWorkspaceAgentContext> {
    return readAiWorkspaceAgentContext(this.sql, actorId, projectId);
  }

  executeAiAgentPlan(
    actorId: string,
    plan: TAiAgentPlan
  ): TResult<{
    project: { id: string; name: string; identifier: string; created: boolean };
    createdCycle: { id: string; name: string } | null;
    createdItems: { ref: string; id: string; key: string; name: string; priority: string }[];
    createdRelations: { id: string; itemKey: string; relatedKey: string; type: string }[];
    createdRisks: { id: string; title: string; likelihood: string; impact: string; status: string }[];
    createdAutomations: { id: string; name: string }[];
    digitalPmEnabled: boolean | null;
  }> {
    const ctxRes = readAiWorkspaceAgentContext(
      this.sql,
      actorId,
      plan.project.mode === "existing" ? plan.project.id : undefined
    );
    if (!ctxRes.ok) return ctxRes;
    const ctx = ctxRes.value;

    let projectId: string;
    let projectName: string;
    let projectIdentifier: string;
    let projectCreated = false;

    if (plan.project.mode === "create") {
      projectId = crypto.randomUUID();
      projectName = plan.project.name;
      projectIdentifier = buildSafeIdentifier(plan.project.name, plan.project.identifier, ctx.existingIdentifiers);
      const createRes = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-agent",
        type: "create",
        entity: "project",
        entityId: projectId,
        fields: {
          name: projectName,
          identifier: projectIdentifier,
          description: plan.project.description,
          network: plan.project.network === 0 ? 0 : 2,
          cycle_view: 1,
          module_view: 1,
          issue_views_view: 1,
          agile_view: 1,
          planning_view: 1,
          boards_view: 1,
          costs_view: 1,
          inbox_view: 1,
          page_view: 1,
        },
        ts: Date.now(),
      });
      if (createRes.kind !== "committed") {
        return createRes.kind === "rejected"
          ? fail(createRes.status, createRes.code)
          : fail(400, "project_create_failed");
      }
      projectCreated = true;
    } else {
      projectId = plan.project.id;
      projectName = plan.project.name;
      projectIdentifier = plan.project.identifier;
    }

    const defaultState = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM states WHERE project_id = ? AND is_triage = 0 ORDER BY is_default DESC, sort_order ASC LIMIT 1",
        projectId
      )
      .toArray()[0];

    const existingLabels = this.sql
      .exec<{ id: string; name: string }>("SELECT id, name FROM labels WHERE project_id = ?", projectId)
      .toArray();
    const labelByName = new Map(existingLabels.map((l) => [l.name.toLowerCase(), l.id]));

    for (const label of plan.labels) {
      const key = label.name.toLowerCase();
      if (labelByName.has(key)) continue;
      const labelId = crypto.randomUUID();
      const labelRes = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-agent",
        type: "create",
        entity: "label",
        entityId: labelId,
        fields: { project_id: projectId, name: label.name, color: label.color },
        ts: Date.now(),
      });
      if (labelRes.kind !== "committed") {
        return labelRes.kind === "rejected" ? fail(labelRes.status, labelRes.code) : fail(400, "label_create_failed");
      }
      labelByName.set(key, labelId);
    }

    let createdCycle: { id: string; name: string } | null = null;
    if (plan.cycle?.name) {
      const cycleId = crypto.randomUUID();
      const cycleRes = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-agent",
        type: "create",
        entity: "cycle",
        entityId: cycleId,
        fields: {
          project_id: projectId,
          name: plan.cycle.name,
          start_date: plan.cycle.start_date,
          end_date: plan.cycle.end_date,
        },
        ts: Date.now(),
      });
      if (cycleRes.kind !== "committed") {
        return cycleRes.kind === "rejected" ? fail(cycleRes.status, cycleRes.code) : fail(400, "cycle_create_failed");
      }
      createdCycle = { id: cycleId, name: plan.cycle.name };
    }

    const refToItem = new Map<string, { id: string; key: string }>();
    if (ctx.targetProject && ctx.targetProject.id === projectId) {
      for (const existing of ctx.targetProject.items) {
        refToItem.set(existing.id, { id: existing.id, key: existing.key });
      }
    }

    const createdItems: { ref: string; id: string; key: string; name: string; priority: string }[] = [];
    for (const item of plan.items) {
      const entityId = crypto.randomUUID();
      const labelIds = item.labels
        .map((lname) => labelByName.get(lname.toLowerCase()))
        .filter((id): id is string => Boolean(id));
      const fields: Record<string, unknown> = {
        project_id: projectId,
        name: item.name,
        description_html: item.description_html,
        priority: item.priority,
        ...(createdCycle ? { cycle_id: createdCycle.id } : {}),
        ...(labelIds.length > 0 ? { label_ids: labelIds } : {}),
        ...(item.target_date ? { target_date: item.target_date } : {}),
        ...(defaultState ? { state_id: defaultState.id } : {}),
      };
      const itemRes = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-agent",
        type: "create",
        entity: "work_item",
        entityId,
        fields,
        ts: Date.now(),
      });
      if (itemRes.kind !== "committed") {
        return itemRes.kind === "rejected" ? fail(itemRes.status, itemRes.code) : fail(400, "work_item_create_failed");
      }
      const createdRow = this.sql
        .exec<{ sequence_id: number }>("SELECT sequence_id FROM work_items WHERE id = ?", entityId)
        .toArray()[0];
      const key = `${projectIdentifier}-${createdRow?.sequence_id ?? 0}`;
      refToItem.set(item.ref, { id: entityId, key });
      createdItems.push({ ref: item.ref, id: entityId, key, name: item.name, priority: item.priority });
    }

    const createdRelations: { id: string; itemKey: string; relatedKey: string; type: string }[] = [];
    for (const rel of plan.relations) {
      const fromItem = refToItem.get(rel.itemRef);
      const toItem = refToItem.get(rel.relatedRef);
      if (!fromItem || !toItem || fromItem.id === toItem.id) continue;
      const relationId = crypto.randomUUID();
      const relRes = this.submit(actorId, {
        id: crypto.randomUUID(),
        clientId: "ai-agent",
        type: "create",
        entity: "work_item_relation",
        entityId: relationId,
        fields: {
          work_item_id: fromItem.id,
          related_id: toItem.id,
          relation_type: rel.type,
        },
        ts: Date.now(),
      });
      if (relRes.kind === "rejected" && relRes.code === "relation_exists") continue;
      if (relRes.kind !== "committed") {
        return relRes.kind === "rejected" ? fail(relRes.status, relRes.code) : fail(400, "relation_create_failed");
      }
      createdRelations.push({ id: relationId, itemKey: fromItem.key, relatedKey: toItem.key, type: rel.type });
    }

    // Risks are work items labelled "Risk": priority from impact, linked to the item they threaten.
    const createdRisks: { id: string; title: string; likelihood: string; impact: string; status: string }[] = [];
    const openRisks = plan.risks.filter((risk) => risk.status !== "Closed");
    if (openRisks.length > 0) {
      let riskLabelId = labelByName.get("risk");
      if (!riskLabelId) {
        riskLabelId = crypto.randomUUID();
        const labelRes = this.submit(actorId, {
          id: crypto.randomUUID(),
          clientId: "ai-agent",
          type: "create",
          entity: "label",
          entityId: riskLabelId,
          fields: { project_id: projectId, name: "Risk", color: "#ef4444" },
          ts: Date.now(),
        });
        if (labelRes.kind !== "committed") {
          return labelRes.kind === "rejected" ? fail(labelRes.status, labelRes.code) : fail(400, "label_create_failed");
        }
      }
      for (const risk of openRisks) {
        const riskId = crypto.randomUUID();
        const riskRes = this.submit(actorId, {
          id: crypto.randomUUID(),
          clientId: "ai-agent",
          type: "create",
          entity: "work_item",
          entityId: riskId,
          fields: {
            project_id: projectId,
            name: risk.title,
            description_html: aiTextToSafeHtml(
              `${risk.description}\n\nLikelihood: ${risk.likelihood}. Impact: ${risk.impact}. Status: ${risk.status}.`
            ),
            priority: risk.impact.toLowerCase(),
            label_ids: [riskLabelId],
            ...(defaultState ? { state_id: defaultState.id } : {}),
          },
          ts: Date.now(),
        });
        if (riskRes.kind !== "committed") {
          return riskRes.kind === "rejected"
            ? fail(riskRes.status, riskRes.code)
            : fail(400, "work_item_create_failed");
        }
        const linkedId = risk.linkedItemRef ? refToItem.get(risk.linkedItemRef)?.id : undefined;
        if (linkedId) {
          this.submit(actorId, {
            id: crypto.randomUUID(),
            clientId: "ai-agent",
            type: "create",
            entity: "work_item_relation",
            entityId: crypto.randomUUID(),
            fields: { work_item_id: riskId, related_id: linkedId, relation_type: "relates_to" },
            ts: Date.now(),
          });
        }
        createdRisks.push({
          id: riskId,
          title: risk.title,
          likelihood: risk.likelihood,
          impact: risk.impact,
          status: risk.status,
        });
      }
    }

    const createdAutomations: { id: string; name: string }[] = [];
    if (plan.automations?.length) {
      for (const rule of plan.automations) {
        const ruleId = crypto.randomUUID();
        const ruleRes = this.submit(actorId, {
          id: crypto.randomUUID(),
          clientId: "ai-agent",
          type: "create",
          entity: "automation_rule",
          entityId: ruleId,
          fields: {
            project_id: projectId,
            name: rule.name,
            enabled: rule.enabled ? 1 : 0,
            trigger: JSON.stringify(rule.trigger),
            conditions: JSON.stringify(rule.conditions),
            actions: JSON.stringify(rule.actions),
          },
          ts: Date.now(),
        });
        if (ruleRes.kind !== "committed") {
          return ruleRes.kind === "rejected"
            ? fail(ruleRes.status, ruleRes.code)
            : fail(400, "automation_create_failed");
        }
        createdAutomations.push({ id: ruleId, name: rule.name });
      }
    }

    let digitalPmEnabled: boolean | null = null;
    if (plan.digitalPm) {
      const pr = projectRole(this.sql, actorId, projectId);
      if (pr === null || pr < ROLE.ADMIN) return fail(403, "admin_required");
      const updatedCfg = writeDigitalPmConfig(this.sql, projectId, plan.digitalPm, actorId);
      digitalPmEnabled = updatedCfg.enabled;
      void this.wakeForDigitalPm();
    }

    return ok({
      project: { id: projectId, name: projectName, identifier: projectIdentifier, created: projectCreated },
      createdCycle,
      createdItems,
      createdRelations,
      createdRisks,
      createdAutomations,
      digitalPmEnabled,
    });
  }

  /** Its creator or a workspace admin deletes an initiative (its modules stay). */
  deleteInitiative(actorId: string, id: string): TResult<null> {
    const row = this.sql
      .exec<{ created_by: string }>("SELECT created_by FROM initiatives WHERE id = ?", id)
      .toArray()[0];
    if (!row) return fail(404, "initiative_not_found");
    if (row.created_by !== actorId && this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    this.sql.exec("DELETE FROM initiatives WHERE id = ?", id);
    return ok(null);
  }

  /**
   * Workspace settings > Audit log (admins): who changed what and when, newest first, from the sync
   * log (kept 30 days). Field names only, not their values; people's own rows and rows the server
   * derives from a change (activity history, snapshots, deliveries) are left out.
   */
  auditLog(
    actorId: string,
    before: number | null,
    filter: { actor?: string; entity?: string; project?: string } = {}
  ): TResult<{ entries: TAuditEntry[]; more: boolean }> {
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    const rows = this.sql
      .exec<{
        seq: number;
        actor_id: string;
        type: string;
        entity: string;
        entity_id: string;
        identifier: string | null;
        server_ts: number;
        fields: string;
        actor_name: string | null;
      }>(
        `SELECT o.seq, o.actor_id, o.type, o.entity, o.entity_id, p.identifier, o.server_ts, o.fields,
           m.display_name AS actor_name
         FROM oplog o LEFT JOIN projects p ON p.id = o.project_id LEFT JOIN members m ON m.user_id = o.actor_id
         WHERE o.seq < ?1 AND o.entity NOT IN (
           'notification', 'favorite', 'work_item_subscription',
           'work_item_activity', 'agile_snapshot', 'agile_delivery'
         )
           AND (?2 = '' OR o.actor_id = ?2) AND (?3 = '' OR o.entity = ?3) AND (?4 = '' OR o.project_id = ?4)
         ORDER BY o.seq DESC LIMIT 101`,
        before ?? Number.MAX_SAFE_INTEGER,
        filter.actor ?? "",
        filter.entity ?? "",
        filter.project ?? ""
      )
      .toArray();
    const entries = rows.slice(0, 100).map((row) => {
      let fields: string[] = [];
      try {
        fields = Object.keys(JSON.parse(row.fields) as Record<string, unknown>).filter(
          (field) => !["created_at", "updated_at", "created_by", "updated_by"].includes(field)
        );
      } catch {
        // An unreadable entry still shows who did what.
      }
      return {
        seq: row.seq,
        actor: row.actor_id === "system" ? "System" : (row.actor_name ?? "Former member"),
        action: row.type,
        entity: row.entity,
        entity_id: row.entity_id,
        project: row.identifier,
        fields,
        at: Math.floor(row.server_ts / 1000),
      };
    });
    return ok({ entries, more: rows.length > 100 });
  }

  /** Notes a change to how people join or sign in (index.ts), for the audit log. */
  recordSecurityEvent(actorId: string, action: string, detail = ""): void {
    const t = Date.now();
    this.sql.exec(
      "INSERT INTO security_events (actor_id, action, detail, at) VALUES (?, ?, ?, ?)",
      actorId,
      action,
      detail.slice(0, 500),
      t
    );
    this.sql.exec("DELETE FROM security_events WHERE at < ?", t - 365 * 24 * 60 * 60 * 1000);
  }

  securityEvents(
    actorId: string
  ): TResult<{ events: { actor: string; action: string; detail: string; at: number }[] }> {
    if (this.roleOf(actorId) !== ROLE.ADMIN) return fail(403, "admin_required");
    const rows = this.sql
      .exec<{ id: number; actor_id: string; action: string; detail: string; at: number; actor_name: string | null }>(
        `SELECT e.id, e.actor_id, e.action, e.detail, e.at, m.display_name AS actor_name
         FROM security_events e LEFT JOIN members m ON m.user_id = e.actor_id
         ORDER BY e.id DESC LIMIT 500`
      )
      .toArray();
    return ok({
      events: rows.map((row) => ({
        id: row.id,
        actor: row.actor_id === "scim" ? "Directory (SCIM)" : (row.actor_name ?? "Former member"),
        action: row.action,
        detail: row.detail,
        at: Math.floor(row.at / 1000),
      })),
    });
  }

  /** The daily refresh of every published project's Discover entry. */
  private async refreshDiscover() {
    for (const row of this.sql.exec<{ project_id: string }>("SELECT project_id FROM published_projects").toArray()) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of published projects, one call each
      await this.reportToDiscover(row.project_id);
    }
  }

  /** A published project's contact form: its name and admins' addresses, or null when the form is off. */
  async contactTarget(anchor: string): Promise<{ projectName: string; to: string[] } | null> {
    const row = this.sql
      .exec<{ project_id: string; settings: string }>(
        "SELECT project_id, settings FROM published_projects WHERE anchor = ?",
        anchor
      )
      .toArray()[0];
    if (!row || (JSON.parse(row.settings) as Record<string, unknown>).is_contact_enabled !== true) return null;
    const project = this.sql
      .exec<{ name: string }>("SELECT name FROM projects WHERE id = ? AND archived_at IS NULL", row.project_id)
      .toArray()[0];
    if (!project) return null;
    const to = this.sql
      .exec<{ email: string }>(
        `SELECT m.email FROM project_members p JOIN members m ON m.user_id = p.user_id
         WHERE p.project_id = ? AND p.role = 20 ORDER BY p.created_at`,
        row.project_id
      )
      .toArray()
      .map((admin) => admin.email);
    return { projectName: project.name, to };
  }

  /** Takes the public page down; its address stops working at once. */
  async unpublishProject(actorId: string, projectId: string) {
    if (!this.canPublish(actorId, projectId)) return fail(403, "admin_required");
    const row = this.publishedRow(projectId);
    if (!row) return fail(404, "not_published");
    this.sql.exec("DELETE FROM published_projects WHERE project_id = ?", projectId);
    await authStub(this.env).forgetAnchor(String(row.anchor));
    return ok({ anchor: String(row.anchor) });
  }

  /**
   * What a published page shows, to anyone with its address: the project's name, its states and
   * its open (not archived, not waiting in intake) work items' titles, states, priorities, labels
   * and dates. No descriptions, comments or people. Null once unpublished or archived.
   */
  async publicBoard(anchor: string) {
    const row = this.sql
      .exec<{ project_id: string; settings: string }>(
        "SELECT project_id, settings FROM published_projects WHERE anchor = ?",
        anchor
      )
      .toArray()[0];
    if (!row) return null;
    const project = this.sql
      .exec<{ name: string; identifier: string; description: string; archived_at: number | null }>(
        "SELECT name, identifier, description, archived_at FROM projects WHERE id = ?",
        row.project_id
      )
      .toArray()[0];
    if (!project || project.archived_at !== null) return null;
    const states = this.sql
      .exec<{ id: string; name: string; state_group: string; color: string }>(
        "SELECT id, name, state_group, color FROM states WHERE project_id = ? AND is_triage = 0 ORDER BY sort_order",
        row.project_id
      )
      .toArray();
    const labels = new Map(
      this.sql
        .exec<{ id: string; name: string }>("SELECT id, name FROM labels WHERE project_id = ?", row.project_id)
        .toArray()
        .map((label) => [label.id, label.name])
    );
    const items = this.sql
      .exec<{
        sequence_id: number;
        name: string;
        state_id: string;
        priority: string;
        label_ids: string;
        target_date: string | null;
      }>(
        `SELECT sequence_id, name, state_id, priority, label_ids, target_date FROM work_items
         WHERE project_id = ? AND archived_at IS NULL
           AND id NOT IN (SELECT work_item_id FROM intake_items WHERE status IN (-2, -1, 0, 2))
         ORDER BY sort_order`,
        row.project_id
      )
      .toArray()
      .map((item) => ({
        key: `${project.identifier}-${item.sequence_id}`,
        name: item.name,
        stateId: item.state_id,
        priority: item.priority,
        labels: (JSON.parse(item.label_ids) as string[])
          .map((id) => labels.get(id))
          .filter((name) => name !== undefined),
        targetDate: item.target_date,
      }));
    const settings = JSON.parse(row.settings) as {
      view_props?: Record<string, boolean>;
      is_contact_enabled?: boolean;
      looking_for_people?: boolean;
      looking_note?: string;
    };
    return {
      anchor,
      project: { name: project.name, identifier: project.identifier, description: project.description },
      contact: settings.is_contact_enabled === true,
      lookingForPeople: settings.looking_for_people === true ? (settings.looking_note ?? "") || "Yes" : null,
      layout: (settings.view_props?.kanban === false && settings.view_props?.list ? "list" : "kanban") as
        | "kanban"
        | "list",
      states,
      items,
    };
  }

  /**
   * One work item of a published project, by its number (LCH-12): what the board shows, plus its
   * description as plain text. Null when unpublished, archived or not on the board.
   */
  async publicItem(anchor: string, sequence: number) {
    const board = await this.publicBoard(anchor);
    if (!board) return null;
    const key = `${board.project.identifier}-${sequence}`;
    const item = board.items.find((entry) => entry.key === key);
    if (!item) return null;
    const projectId = this.sql
      .exec<{ project_id: string }>("SELECT project_id FROM published_projects WHERE anchor = ?", anchor)
      .one().project_id;
    const row = this.sql
      .exec<{ description_html: string }>(
        "SELECT description_html FROM work_items WHERE project_id = ? AND sequence_id = ?",
        projectId,
        sequence
      )
      .toArray()[0];
    const state = board.states.find((entry) => entry.id === item.stateId);
    // Tags are stripped (block ends become line breaks); the page escapes what is left.
    const description = String(row?.description_html ?? "")
      .replaceAll(/<\/(p|li|h[1-6]|div|blockquote)>|<br\s*\/?>/gi, "\n")
      .replaceAll(/<[^>]*>/g, "")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim();
    return { anchor, project: board.project, item, state: state?.name ?? "", description };
  }

  // Webhooks

  /** A webhook in Plane's shape; the secret only when asked (just made or regenerated). */
  private async webhookView(row: Record<string, SqlStorageValue>, withSecret = false) {
    const config = await openWebhook(this.env.SESSION_SECRET, String(row.id), String(row.config));
    return {
      id: String(row.id),
      url: config.url,
      is_active: row.is_active === 1,
      ...(JSON.parse(String(row.events)) as TWebhookEvents),
      created_at: new Date(Number(row.created_at) * 1000).toISOString(),
      updated_at: new Date(Number(row.updated_at) * 1000).toISOString(),
      ...(withSecret ? { secret_key: config.secret } : {}),
    };
  }

  private webhookRow(id: string) {
    return this.sql.exec("SELECT * FROM webhooks WHERE id = ?", id).toArray()[0];
  }

  /** Every webhook, for workspace admins (index.ts checks the role). */
  async listWebhooks() {
    const rows = this.sql.exec("SELECT * FROM webhooks ORDER BY created_at").toArray();
    return Promise.all(rows.map((row) => this.webhookView(row)));
  }

  async createWebhook(actorId: string, input: Record<string, unknown>) {
    const url = checkWebhookUrl(input.url);
    if (!url) return fail(400, "invalid_webhook_url");
    if (Number(this.sql.exec("SELECT count(*) AS n FROM webhooks").one().n) >= MAX_WEBHOOKS)
      return fail(400, "too_many_webhooks");
    const id = crypto.randomUUID();
    const t = Math.floor(Date.now() / 1000);
    this.sql.exec(
      "INSERT INTO webhooks (id, config, events, is_active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      await sealWebhook(this.env.SESSION_SECRET, id, { url, secret: newWebhookSecret() }),
      JSON.stringify(eventsOf(input)),
      input.is_active === false ? 0 : 1,
      actorId,
      t,
      t
    );
    return ok(await this.webhookView(this.webhookRow(id)!, true));
  }

  async updateWebhook(id: string, input: Record<string, unknown>) {
    const row = this.webhookRow(id);
    if (!row) return fail(404, "not_found");
    const config = await openWebhook(this.env.SESSION_SECRET, id, String(row.config));
    if (input.url !== undefined) {
      const url = checkWebhookUrl(input.url);
      if (!url) return fail(400, "invalid_webhook_url");
      config.url = url;
    }
    const events = eventsOf(input, JSON.parse(String(row.events)) as TWebhookEvents);
    const active = typeof input.is_active === "boolean" ? Number(input.is_active) : row.is_active;
    this.sql.exec(
      "UPDATE webhooks SET config = ?, events = ?, is_active = ?, updated_at = ? WHERE id = ?",
      await sealWebhook(this.env.SESSION_SECRET, id, config),
      JSON.stringify(events),
      active,
      Math.floor(Date.now() / 1000),
      id
    );
    return ok(await this.webhookView(this.webhookRow(id)!));
  }

  deleteWebhook(id: string) {
    return this.sql.exec("DELETE FROM webhooks WHERE id = ?", id).rowsWritten > 0;
  }

  /** A new signing secret; the old one stops working at once. */
  async regenerateWebhookSecret(id: string) {
    const row = this.webhookRow(id);
    if (!row) return fail(404, "not_found");
    const config = await openWebhook(this.env.SESSION_SECRET, id, String(row.config));
    this.sql.exec(
      "UPDATE webhooks SET config = ?, updated_at = ? WHERE id = ?",
      await sealWebhook(this.env.SESSION_SECRET, id, { url: config.url, secret: newWebhookSecret() }),
      Math.floor(Date.now() / 1000),
      id
    );
    return ok(await this.webhookView(this.webhookRow(id)!, true));
  }

  /** One signed POST per active webhook that cares about something in this batch. */
  private notifyWebhooks(ops: TCommittedOp[]) {
    const hooks = this.sql
      .exec<{ id: string; config: string; events: string }>(
        "SELECT id, config, events FROM webhooks WHERE is_active = 1"
      )
      .toArray();
    const workspace = this.workspace();
    if (hooks.length === 0 || !workspace) return;
    for (const hook of hooks) {
      const events = webhookEvents(this.sql, ops, JSON.parse(hook.events) as TWebhookEvents);
      if (events.length > 0)
        this.ctx.waitUntil(
          this.postWebhook(
            hook.id,
            hook.config,
            JSON.stringify({ webhook_id: hook.id, workspace_id: workspace.id, events })
          )
        );
    }
  }

  private async postWebhook(webhookId: string, sealed: string, body: string) {
    try {
      const { url, secret } = await openWebhook(this.env.SESSION_SECRET, webhookId, sealed);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "Friday-Webhook/1",
          "x-plane-signature": await signWebhook(secret, body),
        },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      // ponytail: failures are logged, not retried or shown in settings; add a delivery log if asked.
      if (!response.ok) console.warn("webhook not delivered", webhookId, response.status);
    } catch {
      console.warn("webhook unreachable", webhookId);
    }
  }

  // Agile report snapshots

  /** Records each project's agile totals for the burndown, once a day (Django: a daily task). */
  dailySnapshots(day = utcDay(new Date())) {
    if (!this.workspace() || readMeta(this.sql, LAST_SNAPSHOT_DAY) === day) return;
    const nowSeconds = Math.floor(Date.now() / 1000);
    for (const project of this.sql.exec<{ id: string }>("SELECT id FROM projects").toArray()) {
      const committed = snapshotWrites(this.sql, project.id, day, "system", nowSeconds).map((write) =>
        this.sync.commitSystem("system", "agile_snapshot", write.type, write.entityId, write.fields, project.id)
      );
      this.deliver(committed);
    }
    writeMeta(this.sql, LAST_SNAPSHOT_DAY, day);
  }

  // Backups (rule 4)

  /** False for a scratch copy holding another workspace's data (the restore test). */
  private isWorkspaceObject(workspaceId: string) {
    return this.ctx.id.equals(this.env.WORKSPACE.idFromName(workspaceId));
  }

  private async dailyBackup() {
    const workspace = this.workspace();
    const day = utcDay(new Date());
    if (!workspace || readMeta(this.sql, LAST_BACKUP_DAY) === day) return;
    try {
      const result = await this.writeBackup(day);
      if (!result.ok) throw new Error(result.code);
    } catch (error) {
      console.error("daily backup failed", workspace.id, error);
      await sendAlert(
        this.env,
        `export-failed-${workspace.id}`,
        "Nightly export failed",
        `The daily export of workspace ${workspace.slug} (${workspace.id}) failed: ${String(error)}. It is retried tomorrow.`,
        defaultDeps()
      ).catch((alertError) => console.error("alert failed", alertError));
    }
  }

  /**
   * Deletes files in R2 whose work_item_attachments row is gone (deleted attachment,
   * work item or project). A cutoff protects in-flight uploads.
   */
  async cleanupOrphanAttachments(cutoffMs = Date.now() - 10 * 60 * 1000): Promise<number> {
    const workspace = this.workspace();
    if (!workspace) return 0;
    const prefix = workspacePrefix(workspace.id);
    const rows = this.sql.exec<{ file_key: string }>("SELECT file_key FROM work_item_attachments").toArray();
    const active = new Set(rows.map((r) => r.file_key));
    const toDelete: string[] = [];
    let cursor: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- pagination needs the cursor from the previous page
      const page = await this.env.FILES.list(cursor ? { prefix, cursor } : { prefix });
      for (const obj of page.objects) {
        // Images inside documents have no row to check against; they are kept.
        if (obj.key.startsWith(`${prefix}${EDITOR_FOLDER}`)) continue;
        if (!active.has(obj.key) && obj.uploaded.getTime() <= cutoffMs) {
          toDelete.push(obj.key);
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    const batches: Promise<void>[] = [];
    for (let i = 0; i < toDelete.length; i += 1000) {
      batches.push(this.env.FILES.delete(toDelete.slice(i, i + 1000)));
    }
    await Promise.all(batches);
    return toDelete.length;
  }

  /** Exports every table to R2 as backups/workspaces/<id>/<day>.json.gz. */
  async writeBackup(day = utcDay(new Date())): Promise<TResult<TBackupWritten>> {
    const workspace = this.workspace();
    if (!workspace) return fail(404, "workspace_not_found");
    if (!this.isWorkspaceObject(workspace.id)) return fail(409, "not_the_workspace_object");
    const backup = exportDatabase(this.sql, { kind: "workspace", id: workspace.id, schemaVersion: this.schemaVersion });
    const written = await storeBackup(this.env.FILES, workspaceBackupKey(workspace.id, day), backup, (bytes) =>
      authStub(this.env).reserveR2Write(bytes, "backup")
    );
    writeMeta(this.sql, LAST_BACKUP_DAY, day);
    return ok(written);
  }

  /**
   * Restores an export. "replace" restores this workspace's own export in place and makes
   * every client reload; "scratch" loads any workspace's export into an empty object (the
   * restore test), which never exports and is wiped afterwards.
   */
  async restoreBackup(key: string, mode: "replace" | "scratch"): Promise<TResult<TRestored>> {
    const backup = await loadBackup(this.env.FILES, key);
    if (!backup) return fail(404, "backup_not_found");
    if (backup.kind !== "workspace") return fail(400, "not_a_workspace_backup");
    if (backup.schemaVersion > this.schemaVersion) return fail(409, "backup_newer_than_code");
    const current = this.workspace();
    if (mode === "replace" && (!current || current.id !== backup.id || !this.isWorkspaceObject(current.id))) {
      return fail(409, "backup_is_for_another_workspace");
    }
    if (mode === "scratch" && current && this.isWorkspaceObject(current.id)) return fail(409, "not_a_scratch_object");

    const highestEver = this.highestSeqEver();
    const actual = restoreDatabase(this.ctx.storage, backup);
    const restoredTo = this.sync.currentSeq();
    // Operations after restoredTo were rolled back. Numbering continues above highestEver, so a
    // client that saw any of them must reload rather than catch up.
    if (highestEver > restoredTo) {
      writeMeta(this.sql, RESTORED_RANGES, JSON.stringify([...this.restoredRanges(), [restoredTo, highestEver]]));
    }
    if (mode === "replace") {
      for (const socket of this.ctx.getWebSockets()) this.send(socket, { type: "resync", seq: restoredTo });
      await this.pushMemberIndex();
    }
    return ok({ expected: backup.counts, actual, schemaVersion: backup.schemaVersion });
  }

  /** Deletes a scratch copy completely. Refuses on a real workspace. */
  async wipe(): Promise<TResult<null>> {
    const workspace = this.workspace();
    if (workspace && this.isWorkspaceObject(workspace.id)) return fail(409, "refusing_to_wipe_a_workspace");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return ok(null);
  }

  /** The highest operation number ever assigned, including ones a restore rolled back. */
  private highestSeqEver(): number {
    const row = this.sql.exec<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'oplog'").toArray()[0];
    return Math.max(Number(row?.seq ?? 0), this.sync.currentSeq());
  }

  private restoredRanges(): [number, number][] {
    try {
      const parsed: unknown = JSON.parse(readMeta(this.sql, RESTORED_RANGES) ?? "[]");
      return Array.isArray(parsed) ? (parsed as [number, number][]) : [];
    } catch {
      return [];
    }
  }

  // WebSockets (hibernation API)

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const userId = request.headers.get(USER_HEADER);
    // The Worker checked membership already; check again here, where the data lives.
    if (!userId || this.roleOf(userId) === null) return new Response("forbidden", { status: 403 });
    if (new URL(request.url).pathname === "/collab") {
      // Tagged apart from sync sockets, so JSON broadcasts never reach a Yjs socket.
      if (this.ctx.getWebSockets(`doc:${userId}`).length >= MAX_SOCKETS_PER_USER) {
        return new Response("too many connections", { status: 429 });
      }
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1], ["doc", `doc:${userId}`]);
      this.setAttachment(pair[1], { kind: "doc", userId, pageId: null } satisfies TDocAttachment);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (this.ctx.getWebSockets(userId).length >= MAX_SOCKETS_PER_USER) {
      return new Response("too many connections", { status: 429 });
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server, [userId]);
    this.setAttachment(server, { userId, clientId: null } satisfies TSocketAttachment);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const anyAttachment = this.attachmentOf(ws) as TDocAttachment | TSocketAttachment;
    if ("kind" in anyAttachment) {
      this.docMessage(ws, anyAttachment, raw);
      return;
    }
    const attachment = anyAttachment;
    const role = this.roleOf(attachment.userId);
    if (role === null) {
      ws.close(4003, "not a member");
      return;
    }
    const message = parseClientMessage(raw);
    if (!message) {
      this.send(ws, { type: "error", code: "bad_message" });
      return;
    }
    switch (message.type) {
      case "ping":
        this.send(ws, { type: "pong" });
        return;
      case "ops": {
        if (attachment.clientId === null) {
          this.send(ws, { type: "error", code: "hello_required" });
          return;
        }
        for (const op of message.ops) {
          // The socket's own clientId wins: a client cannot speak for another device.
          const result = this.submit(attachment.userId, { ...op, clientId: attachment.clientId }, ws);
          if (result.kind === "committed") {
            this.send(ws, { type: "ack", opId: op.id, ops: result.ops.map((c) => c.op) });
          } else if (result.kind === "duplicate") {
            this.send(ws, { type: "ack", opId: op.id, ops: [], duplicateOfSeq: result.seq });
          } else {
            const reply: TServerMessage = { type: "reject", opId: op.id, status: result.status, code: result.code };
            if (result.field) reply.field = result.field;
            this.send(ws, reply);
          }
        }
        return;
      }
      case "hello": {
        const firstHello = attachment.clientId === null;
        this.setAttachment(ws, { ...attachment, clientId: message.clientId } satisfies TSocketAttachment);
        const seq = this.sync.currentSeq();
        const catchUp = this.catchUpMode(message.lastSeq, seq);
        this.send(ws, {
          type: "welcome",
          protocol: PROTOCOL_VERSION,
          schemaVersion: this.schemaVersion,
          seq,
          catchUp,
          userId: attachment.userId,
          role,
          presence: this.presence(),
        });
        if (catchUp === "ops") this.replay(ws, attachment.userId, message.lastSeq ?? 0, seq);
        if (firstHello) {
          this.broadcast(
            { type: "presence", event: "join", userId: attachment.userId, clientId: message.clientId },
            ws
          );
        }
        return;
      }
    }
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    this.handleGone(ws);
    try {
      ws.close(code === 1005 ? 1000 : code, "closing");
    } catch {
      // already closed
    }
  }

  override async webSocketError(ws: WebSocket) {
    this.handleGone(ws);
  }

  private handleGone(ws: WebSocket) {
    this.awareness.delete(ws);
    const anyAttachment = this.attachmentOf(ws) as TSocketAttachment | TDocAttachment | null;
    if (anyAttachment && "kind" in anyAttachment && anyAttachment.pageId) {
      const timer = this.previewTimers.get(anyAttachment.pageId);
      if (timer) {
        clearTimeout(timer);
        this.previewTimers.delete(anyAttachment.pageId);
        this.updatePagePreview(anyAttachment.userId, anyAttachment.pageId);
      }
    }
    const attachment = anyAttachment && !("kind" in anyAttachment) ? anyAttachment : null;
    if (attachment?.clientId) {
      this.broadcast(
        { type: "presence", event: "leave", userId: attachment.userId, clientId: attachment.clientId },
        ws
      );
    }
  }

  // Live docs

  /**
   * Each doc socket's latest cursor and selection, relayed raw to the others on the same doc.
   * ponytail: kept in memory, so it is lost when the object hibernates (clients resend it every
   * 15 s), and a closed socket's cursor fades by timeout instead of being removed at once.
   */
  private readonly awareness = new Map<WebSocket, Uint8Array>();
  private readonly previewTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private schedulePagePreview(actorId: string, pageId: string) {
    const existing = this.previewTimers.get(pageId);
    if (existing) clearTimeout(existing);
    this.previewTimers.set(
      pageId,
      setTimeout(() => {
        this.previewTimers.delete(pageId);
        this.updatePagePreview(actorId, pageId);
      }, 500)
    );
  }

  private updatePagePreview(actorId: string, pageId: string) {
    const access = pageAccess(this.sql, actorId, pageId);
    if (!access) return;
    const state = readPageState(this.sql, pageId);
    if (!state) return;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const html = yDocToPreviewHtml(doc);
    if (html) {
      maybeRecordPageVersion(this.sql, pageId, String(access.page.project_id), actorId, state, html, now());
      if (html !== access.page.description_html) {
        const page = access.page;
        this.deliver([
          this.sync.commitSystem(
            actorId,
            "page",
            "update",
            pageId,
            { description_html: html },
            String(page.project_id),
            String(page.owned_by)
          ),
        ]);
      }
    }
  }

  /** A Hocuspocus message on a doc socket. Access is checked on authorisation and on every message. */
  private docMessage(ws: WebSocket, attachment: TDocAttachment, raw: string | ArrayBuffer) {
    if (typeof raw === "string") return;
    if (this.roleOf(attachment.userId) === null) {
      ws.close(4003, "not a member");
      return;
    }
    const bytes = new Uint8Array(raw);
    const reader = new Reader(bytes);
    const send = (message: Uint8Array) => {
      try {
        ws.send(message);
      } catch {
        // socket closing; the close handler cleans up
      }
    };
    let docName = "";
    try {
      docName = reader.string();
      const type = reader.uint();
      const access = pageAccess(this.sql, attachment.userId, docName);
      if (type === MSG.AUTH) {
        if (!access) {
          send(encode(docName, MSG.AUTH, AUTH.PERMISSION_DENIED, "page_not_found"));
          return;
        }
        this.setAttachment(ws, { ...attachment, pageId: docName } satisfies TDocAttachment);
        send(encode(docName, MSG.AUTH, AUTH.AUTHENTICATED, access.canEdit ? "read-write" : "readonly"));
        return;
      }
      // Only the doc this socket was authorised for; a doc made private or deleted closes it.
      if (docName !== attachment.pageId) return;
      if (!access) {
        send(encode(docName, MSG.AUTH, AUTH.PERMISSION_DENIED, "page_not_found"));
        ws.close(4003, "page_not_found");
        return;
      }
      if (type === MSG.SYNC || type === MSG.SYNC_REPLY) {
        const step = reader.uint();
        const state = readPageState(this.sql, docName) ?? EMPTY_DOC;
        if (step === SYNC.STEP1) {
          // What the client lacks, then what the server lacks (the client answers with step 2).
          send(encode(docName, MSG.SYNC, SYNC.STEP2, Y.diffUpdate(state, reader.bytesField())));
          send(encode(docName, MSG.SYNC, SYNC.STEP1, Y.encodeStateVectorFromUpdate(state)));
          return;
        }
        const update = reader.bytesField();
        if (!access.canEdit) {
          // Read-only: acknowledge only an update that adds nothing, as Hocuspocus does.
          const doc = new Y.Doc();
          Y.applyUpdate(doc, state);
          send(encode(docName, MSG.SYNC_STATUS, Y.snapshotContainsUpdate(Y.snapshot(doc), update) ? 1 : 0));
          return;
        }
        // ponytail: merges the whole document on every edit; fine for docs up to a few hundred KB.
        // Append updates and compact on a timer if large docs make typing slow.
        mergePageState(this.sql, docName, update, now());
        this.toDocPeers(ws, docName, encode(docName, MSG.SYNC, SYNC.UPDATE, update));
        send(encode(docName, MSG.SYNC_STATUS, 1));
        this.schedulePagePreview(attachment.userId, docName);
        return;
      }
      if (type === MSG.AWARENESS) {
        this.awareness.set(ws, bytes);
        this.toDocPeers(ws, docName, bytes);
        return;
      }
      if (type === MSG.QUERY_AWARENESS) {
        for (const [socket, message] of this.awareness) {
          if (socket !== ws && (this.attachmentOf(socket) as TDocAttachment).pageId === docName) send(message);
        }
        return;
      }
      if (type === MSG.CLOSE) ws.close(1000, "provider_initiated");
    } catch {
      // A malformed message or update: nothing was stored. Tell the editor its change was not saved.
      if (docName) send(encode(docName, MSG.SYNC_STATUS, 0));
    }
  }

  /** Sends a doc message to the other sockets on that doc whose user may still see it. */
  private toDocPeers(sender: WebSocket | null, pageId: string, message: Uint8Array) {
    for (const socket of this.ctx.getWebSockets("doc")) {
      if (sender && socket === sender) continue;
      const attachment = this.attachmentOf(socket) as TDocAttachment;
      if (attachment.pageId !== pageId || !pageAccess(this.sql, attachment.userId, pageId)) continue;
      try {
        socket.send(message);
      } catch {
        // closing
      }
    }
  }

  private catchUpMode(lastSeq: number | undefined, seq: number): "none" | "ops" | "snapshot" {
    if (!lastSeq) return seq === 0 ? "none" : "snapshot";
    if (lastSeq === seq) return "none";
    // Ahead of the server (restored database) or behind the retained log: reload everything.
    if (lastSeq > seq || this.sync.oldestSeq() > lastSeq + 1) return "snapshot";
    // The client saw operations a restore rolled back.
    if (this.restoredRanges().some(([after, upTo]) => lastSeq > after && lastSeq <= upTo)) return "snapshot";
    return "ops";
  }

  private replay(ws: WebSocket, userId: string, fromSeq: number, toSeq: number) {
    let after = fromSeq;
    while (after < toSeq) {
      const ops = this.sync.opsSince(userId, after, CATCH_UP_CHUNK);
      this.sendOps(ws, ops);
      after = this.sync.lastSeqOfPage(after, CATCH_UP_CHUNK);
    }
    this.send(ws, { type: "caught_up", seq: toSeq });
  }

  /**
   * Sends committed operations to every connected socket allowed to see them, except the sender.
   * Each operation is turned into JSON once, and each distinct message is built once however many
   * sockets get it, so the cost of a change grows little as more people connect.
   */
  private deliver(committed: TCommitted[], sender?: WebSocket) {
    if (committed.length === 0) return;
    if (committed.some((c) => c.op.entity === "notification")) void this.scheduleDigest();
    if (committed.some((c) => c.op.entity === "automation_rule")) void this.wakeForLoops();
    if (committed.some((c) => isSlackWorthy(c.op))) this.notifySlack(committed.map((c) => c.op));
    this.notifyWebhooks(committed.map((c) => c.op));
    this.recordDescriptionVersions(committed.map((c) => c.op));
    const json = committed.map((c) => JSON.stringify(c.op));
    const built = new Map<string, string[]>();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === sender) continue;
      const attachment = this.attachmentOf(socket) as TSocketAttachment | TDocAttachment | null;
      if (!attachment || "kind" in attachment || !attachment.clientId) continue;
      let key = "";
      for (let i = 0; i < committed.length; i++) if (committed[i]!.audience.has(attachment.userId)) key += `${i},`;
      if (!key) continue;
      let texts = built.get(key);
      if (!texts) {
        texts = opsMessages(
          key
            .slice(0, -1)
            .split(",")
            .map((i) => json[Number(i)]!)
        );
        built.set(key, texts);
      }
      for (const text of texts) this.sendText(socket, text);
    }
  }

  private sendOps(ws: WebSocket, ops: TCommittedOp[]) {
    for (const text of opsMessages(ops.map((op) => JSON.stringify(op)))) this.sendText(ws, text);
  }

  private sendText(ws: WebSocket, text: string) {
    try {
      ws.send(text);
    } catch {
      // socket closing; the close handler cleans up
    }
  }

  /** Socket attachments, cached: decoding one on every send costs more than the send. */
  private readonly attachments = new WeakMap<WebSocket, unknown>();

  private attachmentOf(ws: WebSocket): unknown {
    if (!this.attachments.has(ws)) this.attachments.set(ws, ws.deserializeAttachment());
    return this.attachments.get(ws);
  }

  private setAttachment(ws: WebSocket, value: TSocketAttachment | TDocAttachment) {
    ws.serializeAttachment(value);
    this.attachments.set(ws, value);
  }

  private presence(): TPresence[] {
    const seen: TPresence[] = [];
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = this.attachmentOf(socket) as TSocketAttachment | null;
      if (attachment?.clientId) seen.push({ userId: attachment.userId, clientId: attachment.clientId });
    }
    return seen;
  }

  private send(ws: WebSocket, message: TServerMessage) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // socket closing; the close handler cleans up
    }
  }

  private broadcast(message: TServerMessage, except?: WebSocket) {
    const text = JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === except) continue;
      const attachment = this.attachmentOf(socket) as TSocketAttachment | null;
      if (!attachment?.clientId) continue;
      try {
        socket.send(text);
      } catch {
        // ignore; close handler runs separately
      }
    }
  }

  private sendToUser(userId: string, message: TServerMessage) {
    for (const socket of this.ctx.getWebSockets(userId)) this.send(socket, message);
  }

  private disconnectUser(userId: string, reason: string) {
    for (const socket of [...this.ctx.getWebSockets(userId), ...this.ctx.getWebSockets(`doc:${userId}`)]) {
      // A server-side close does not run webSocketClose, so announce the departure here.
      this.handleGone(socket);
      try {
        socket.close(4003, reason);
      } catch {
        // already closed
      }
    }
  }
}
