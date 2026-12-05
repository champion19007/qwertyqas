// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Digital PM (Autonomous Project Manager):
// Runs scheduled or on-demand sweeps on a project when human PMs are away or unavailable.
// Makes missing sub-tasks and risk-mitigation tasks, assigns unowned active work evenly,
// escalates overdue work, triages pending intake, completes finished parents, and auto-closes
// long-stale backlog items — all committed through WorkspaceDO.submit() with clear audit comments.

import { aiTextToSafeHtml, isAiAvailable, runAiJson, APP_ONLY_AI_RULES } from "../ai";
import type { Env } from "../env";
import type { TSqlLike } from "./sync/model";
import type { TOperation, TRow } from "./sync/types";

export type TDigitalPmCadence = "daily" | "weekly";

export type TDigitalPmConfig = {
  enabled: boolean;
  actorId: string;
  cadence: TDigitalPmCadence;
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

const DAY_MS = 86_400_000;
const META_PREFIX = "digital_pm:";
const RUNS_PREFIX = "digital_pm_runs:";

export const defaultDigitalPmConfig = (actorId = ""): TDigitalPmConfig => ({
  enabled: false,
  actorId,
  cadence: "daily",
  autoCreateSubtasks: true,
  autoAssignUnowned: true,
  autoCloseStaleDays: 14,
  autoCloseParentOnDone: true,
  escalateOverdue: true,
  autoTriageIntake: true,
  nextDueMs: null,
  lastRunAt: null,
});

const parseJsonSafe = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

export const readDigitalPmConfig = (sql: TSqlLike, projectId: string): TDigitalPmConfig => {
  const row = sql.exec("SELECT value FROM _meta WHERE key = ?", `${META_PREFIX}${projectId}`).toArray()[0] as
    | { value?: string }
    | undefined;
  const parsed = parseJsonSafe<Partial<TDigitalPmConfig>>(row?.value, {});
  return {
    ...defaultDigitalPmConfig(typeof parsed.actorId === "string" ? parsed.actorId : ""),
    ...parsed,
    enabled: Boolean(parsed.enabled),
    cadence: parsed.cadence === "weekly" ? "weekly" : "daily",
    autoCloseStaleDays:
      typeof parsed.autoCloseStaleDays === "number" && Number.isFinite(parsed.autoCloseStaleDays)
        ? Math.max(0, Math.min(365, Math.round(parsed.autoCloseStaleDays)))
        : 14,
  };
};

export const writeDigitalPmConfig = (
  sql: TSqlLike,
  projectId: string,
  patch: Partial<Omit<TDigitalPmConfig, "actorId">>,
  actorId: string,
  nowMs = Date.now()
): TDigitalPmConfig => {
  const current = readDigitalPmConfig(sql, projectId);
  const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled;
  const cadence = patch.cadence === "weekly" ? "weekly" : patch.cadence === "daily" ? "daily" : current.cadence;
  const staleDays =
    typeof patch.autoCloseStaleDays === "number" && Number.isFinite(patch.autoCloseStaleDays)
      ? Math.max(0, Math.min(365, Math.round(patch.autoCloseStaleDays)))
      : current.autoCloseStaleDays;

  const cadenceMs = cadence === "weekly" ? 7 * DAY_MS : DAY_MS;
  const nextDueMs =
    patch.nextDueMs !== undefined
      ? patch.nextDueMs
      : enabled
        ? current.nextDueMs && current.nextDueMs > nowMs
          ? current.nextDueMs
          : nowMs + cadenceMs
        : null;

  const updated: TDigitalPmConfig = {
    enabled,
    actorId: actorId || current.actorId,
    cadence,
    autoCreateSubtasks: patch.autoCreateSubtasks ?? current.autoCreateSubtasks,
    autoAssignUnowned: patch.autoAssignUnowned ?? current.autoAssignUnowned,
    autoCloseStaleDays: staleDays,
    autoCloseParentOnDone: patch.autoCloseParentOnDone ?? current.autoCloseParentOnDone,
    escalateOverdue: patch.escalateOverdue ?? current.escalateOverdue,
    autoTriageIntake: patch.autoTriageIntake ?? current.autoTriageIntake,
    nextDueMs,
    lastRunAt: patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
  };

  sql.exec(
    "INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    `${META_PREFIX}${projectId}`,
    JSON.stringify(updated)
  );
  return updated;
};

export const readDigitalPmRuns = (sql: TSqlLike, projectId: string): TDigitalPmRunReport[] => {
  const row = sql.exec("SELECT value FROM _meta WHERE key = ?", `${RUNS_PREFIX}${projectId}`).toArray()[0] as
    | { value?: string }
    | undefined;
  const list = parseJsonSafe<TDigitalPmRunReport[]>(row?.value, []);
  return Array.isArray(list) ? list : [];
};

export const recordDigitalPmRun = (sql: TSqlLike, projectId: string, report: TDigitalPmRunReport) => {
  const next = [report, ...readDigitalPmRuns(sql, projectId)].slice(0, 15);
  sql.exec(
    "INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    `${RUNS_PREFIX}${projectId}`,
    JSON.stringify(next)
  );
};

export const nextDigitalPmDueMs = (sql: TSqlLike): number | null => {
  const rows = sql.exec("SELECT value FROM _meta WHERE key LIKE 'digital_pm:%'").toArray() as { value?: string }[];
  let earliest: number | null = null;
  for (const row of rows) {
    const cfg = parseJsonSafe<Partial<TDigitalPmConfig>>(row.value, {});
    if (cfg.enabled && typeof cfg.nextDueMs === "number" && Number.isFinite(cfg.nextDueMs)) {
      if (earliest === null || cfg.nextDueMs < earliest) earliest = cfg.nextDueMs;
    }
  }
  return earliest;
};

export const dueDigitalPmProjects = (
  sql: TSqlLike,
  nowMs: number
): { projectId: string; config: TDigitalPmConfig }[] => {
  const rows = sql.exec("SELECT key, value FROM _meta WHERE key LIKE 'digital_pm:%'").toArray() as {
    key: string;
    value?: string;
  }[];
  const due: { projectId: string; config: TDigitalPmConfig }[] = [];
  for (const row of rows) {
    const projectId = row.key.slice(META_PREFIX.length);
    const cfg = parseJsonSafe<Partial<TDigitalPmConfig>>(row.value, {});
    if (projectId && cfg.enabled && cfg.actorId && typeof cfg.nextDueMs === "number" && cfg.nextDueMs <= nowMs) {
      due.push({ projectId, config: readDigitalPmConfig(sql, projectId) });
    }
  }
  return due;
};

const parseIdList = (raw: unknown): string[] => {
  if (Array.isArray(raw)) return raw.map(String);
  return parseJsonSafe<string[]>(String(raw ?? "[]"), []);
};

const stripTags = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const aiSubtaskFallback = (parentName: string): { name: string; priority: "high" | "medium" }[] => [
  { name: `Scope and clarify requirements for: ${parentName.slice(0, 80)}`, priority: "high" },
  { name: `Implement and verify core changes for: ${parentName.slice(0, 80)}`, priority: "medium" },
];

const suggestSubtasksWithAiOrFallback = async (
  env: Env,
  projectName: string,
  item: { name: string; description: string }
): Promise<{ name: string; priority: "urgent" | "high" | "medium" | "low" }[]> => {
  if (!isAiAvailable(env)) return aiSubtaskFallback(item.name);
  try {
    const res = await runAiJson(
      env,
      {
        system:
          `${APP_ONLY_AI_RULES}\n\n` +
          "You are the Friday Digital PM breaking down an unsplit work item into 2-3 small concrete sub-tasks. " +
          'Return ONLY JSON: {"tasks":[{"name":string,"priority":"urgent"|"high"|"medium"|"low"}]}',
        prompt: `Project: ${projectName}\nParent work item: ${item.name}\nDetails: ${item.description || "(none)"}`,
        maxTokens: 350,
        temperature: 0.15,
        jsonMode: true,
      },
      (raw) => {
        if (!raw || typeof raw !== "object") return null;
        const arr = (raw as Record<string, unknown>).tasks;
        if (!Array.isArray(arr) || arr.length === 0) return null;
        const valid = arr
          .slice(0, 3)
          .map((t) => {
            const rec = t && typeof t === "object" ? (t as Record<string, unknown>) : null;
            const name = typeof rec?.name === "string" ? rec.name.trim().slice(0, 180) : "";
            const prio =
              rec?.priority === "urgent" ||
              rec?.priority === "high" ||
              rec?.priority === "medium" ||
              rec?.priority === "low"
                ? rec.priority
                : ("medium" as const);
            return name ? { name, priority: prio } : null;
          })
          .filter((x): x is { name: string; priority: "urgent" | "high" | "medium" | "low" } => Boolean(x));
        return valid.length > 0 ? valid : null;
      }
    );
    return res;
  } catch {
    return aiSubtaskFallback(item.name);
  }
};

export type TSubmitDigitalPmOp = (
  actorId: string,
  op: Pick<TOperation, "type" | "entity" | "entityId" | "fields">
) => { ok: boolean };

/**
 * Executes an autonomous Digital PM pass across a project: creates missing sub-tasks and risk
 * mitigations, assigns unowned tasks to the lightest-loaded member, escalates overdue work,
 * triages pending intake, completes finished parents, and auto-closes long-stale backlog items.
 */
export const executeDigitalPmSweep = async ({
  sql,
  env,
  actorId,
  projectId,
  config,
  triggeredBy,
  nowMs = Date.now(),
  submit,
}: {
  sql: TSqlLike;
  env: Env;
  actorId: string;
  projectId: string;
  config: TDigitalPmConfig;
  triggeredBy: "schedule" | "manual";
  nowMs?: number;
  submit: TSubmitDigitalPmOp;
}): Promise<TDigitalPmRunReport> => {
  const project = sql.exec("SELECT id, name, identifier FROM projects WHERE id = ?", projectId).toArray()[0] as
    | { id: string; name: string; identifier: string }
    | undefined;
  const projectName = project?.name ?? "Project";
  const projectKeyPrefix = project?.identifier ?? "PRJ";

  const states = sql
    .exec(
      "SELECT id, state_group, is_default, is_triage, sort_order FROM states WHERE project_id = ? ORDER BY sort_order ASC",
      projectId
    )
    .toArray() as { id: string; state_group: string; is_default: number; is_triage: number }[];

  const defaultStateId =
    states.find((s) => s.is_triage === 0 && s.is_default === 1)?.id ??
    states.find((s) => s.is_triage === 0 && s.state_group !== "completed" && s.state_group !== "cancelled")?.id;
  const completedStateId = states.find((s) => s.state_group === "completed")?.id;
  const cancelledStateId = states.find((s) => s.state_group === "cancelled")?.id;
  const stateGroupById = new Map(states.map((s) => [s.id, s.state_group]));

  const actions: TDigitalPmActionLog[] = [];
  const counts = {
    createdTasks: 0,
    riskMitigations: 0,
    assignedItems: 0,
    escalatedItems: 0,
    closedParents: 0,
    closedStale: 0,
    triagedIntake: 0,
  };

  const commentItem = (workItemId: string, text: string) => {
    submit(actorId, {
      type: "create",
      entity: "comment",
      entityId: crypto.randomUUID(),
      fields: { work_item_id: workItemId, body_html: aiTextToSafeHtml(`[Digital PM] ${text}`) },
    });
  };

  const hasRecentDigitalPmComment = (workItemId: string, needle: string) => {
    const recent = sql
      .exec("SELECT body_html FROM comments WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 8", workItemId)
      .toArray() as { body_html: string }[];
    return recent.some((c) => c.body_html.includes("[Digital PM]") && c.body_html.includes(needle));
  };

  const allItems = sql
    .exec("SELECT * FROM work_items WHERE project_id = ? AND archived_at IS NULL ORDER BY updated_at ASC", projectId)
    .toArray() as TRow[];

  // 1. Auto-triage & accept clear pending intake items
  if (config.autoTriageIntake && defaultStateId) {
    const pendingIntake = sql
      .exec(
        "SELECT * FROM intake_items WHERE project_id = ? AND status = -2 ORDER BY created_at ASC LIMIT 3",
        projectId
      )
      .toArray() as TRow[];
    for (const intake of pendingIntake) {
      const wiId = String(intake.work_item_id);
      const wi = allItems.find((w) => String(w.id) === wiId);
      if (!wi) continue;
      const accepted = submit(actorId, {
        type: "update",
        entity: "intake_item",
        entityId: String(intake.id),
        fields: { status: 1 },
      });
      if (accepted.ok) {
        if (wi.priority === "none") {
          submit(actorId, { type: "update", entity: "work_item", entityId: wiId, fields: { priority: "medium" } });
        }
        commentItem(wiId, "Accepted from Intake automatically so work is not stalled while PM is away.");
        counts.triagedIntake += 1;
        actions.push({
          kind: "triaged_intake",
          itemId: wiId,
          key: `${projectKeyPrefix}-${Number(wi.sequence_id)}`,
          title: String(wi.name),
          detail: "Accepted from Intake with Medium priority",
        });
      }
    }
  }

  // 2. Complete parent work items whose sub-items are all done
  if (config.autoCloseParentOnDone && completedStateId) {
    const childrenByParent = new Map<string, TRow[]>();
    for (const w of allItems) {
      if (w.parent_id) {
        const pid = String(w.parent_id);
        const list = childrenByParent.get(pid) ?? [];
        list.push(w);
        childrenByParent.set(pid, list);
      }
    }
    for (const [parentId, children] of childrenByParent.entries()) {
      const parent = allItems.find((w) => String(w.id) === parentId);
      if (!parent) continue;
      const pGroup = stateGroupById.get(String(parent.state_id)) ?? "";
      if (pGroup === "completed" || pGroup === "cancelled") continue;
      const allDone =
        children.length > 0 && children.every((c) => stateGroupById.get(String(c.state_id)) === "completed");
      if (!allDone) continue;
      const updated = submit(actorId, {
        type: "update",
        entity: "work_item",
        entityId: parentId,
        fields: { state_id: completedStateId },
      });
      if (updated.ok) {
        commentItem(parentId, "Closed parent automatically because all sub-items are completed.");
        counts.closedParents += 1;
        actions.push({
          kind: "closed_parent",
          itemId: parentId,
          key: `${projectKeyPrefix}-${Number(parent.sequence_id)}`,
          title: String(parent.name),
          detail: "All child sub-items done",
        });
      }
    }
  }

  // 3. Auto-close long-stale open backlog/unstarted items (never closes urgent items)
  if (config.autoCloseStaleDays > 0 && cancelledStateId) {
    const cutoffSec = Math.floor(nowMs / 1000) - config.autoCloseStaleDays * 86_400;
    const staleCandidates = allItems
      .filter((w) => {
        const grp = stateGroupById.get(String(w.state_id)) ?? "";
        const isBacklogOrUnstarted = grp === "backlog" || grp === "unstarted";
        const notUrgent = String(w.priority) !== "urgent";
        return isBacklogOrUnstarted && notUrgent && Number(w.updated_at) <= cutoffSec;
      })
      .slice(0, 10);

    for (const item of staleCandidates) {
      const itemId = String(item.id);
      const closed = submit(actorId, {
        type: "update",
        entity: "work_item",
        entityId: itemId,
        fields: { state_id: cancelledStateId },
      });
      if (closed.ok) {
        commentItem(
          itemId,
          `Closed automatically after ${config.autoCloseStaleDays} days with no activity. Reopen any time if needed.`
        );
        counts.closedStale += 1;
        actions.push({
          kind: "closed_stale",
          itemId,
          key: `${projectKeyPrefix}-${Number(item.sequence_id)}`,
          title: String(item.name),
          detail: `Inactive for ${config.autoCloseStaleDays}+ days`,
        });
      }
    }
  }

  // 4. Escalate overdue open items
  if (config.escalateOverdue) {
    const todayIso = new Date(nowMs).toISOString().slice(0, 10);
    const overdueItems = allItems
      .filter((w) => {
        const grp = stateGroupById.get(String(w.state_id)) ?? "";
        const open = grp !== "completed" && grp !== "cancelled";
        return open && typeof w.target_date === "string" && w.target_date.length > 0 && w.target_date < todayIso;
      })
      .slice(0, 8);

    for (const item of overdueItems) {
      const itemId = String(item.id);
      const curPrio = String(item.priority);
      const nextPrio = curPrio === "high" ? "urgent" : curPrio === "urgent" ? "urgent" : "high";
      let changed = false;
      if (nextPrio !== curPrio) {
        const res = submit(actorId, {
          type: "update",
          entity: "work_item",
          entityId: itemId,
          fields: { priority: nextPrio },
        });
        changed = res.ok;
      }
      if (!hasRecentDigitalPmComment(itemId, "Past target date")) {
        commentItem(
          itemId,
          `Past target date (${String(item.target_date)}). Priority escalated to ${nextPrio}; please update status or target date.`
        );
        changed = true;
      }
      if (changed) {
        counts.escalatedItems += 1;
        actions.push({
          kind: "escalated",
          itemId,
          key: `${projectKeyPrefix}-${Number(item.sequence_id)}`,
          title: String(item.name),
          detail: `Overdue (${String(item.target_date)}) -> ${nextPrio}`,
        });
      }
    }
  }

  // 5. Auto-assign unowned active items using balanced workload across project members (>= MEMBER)
  if (config.autoAssignUnowned) {
    const members = sql
      .exec(
        "SELECT pm.user_id AS id, m.display_name AS displayName FROM project_members pm JOIN members m ON m.user_id = pm.user_id WHERE pm.project_id = ? AND pm.role >= 15 ORDER BY m.display_name",
        projectId
      )
      .toArray() as { id: string; displayName: string }[];

    if (members.length > 0) {
      const load = new Map<string, number>(members.map((m) => [m.id, 0]));
      for (const w of allItems) {
        const grp = stateGroupById.get(String(w.state_id)) ?? "";
        if (grp === "completed" || grp === "cancelled") continue;
        for (const uid of parseIdList(w.assignee_ids)) {
          if (load.has(uid)) load.set(uid, (load.get(uid) ?? 0) + 1);
        }
      }

      const unassignedOpen = allItems
        .filter((w) => {
          const grp = stateGroupById.get(String(w.state_id)) ?? "";
          return grp !== "completed" && grp !== "cancelled" && parseIdList(w.assignee_ids).length === 0;
        })
        .slice(0, 8);

      for (const item of unassignedOpen) {
        const sorted = [...load.entries()].toSorted((a, b) => a[1] - b[1]);
        const picked = sorted[0];
        if (!picked) break;
        const assigneeId = picked[0];
        const assigneeName = members.find((m) => m.id === assigneeId)?.displayName ?? "member";
        const res = submit(actorId, {
          type: "update",
          entity: "work_item",
          entityId: String(item.id),
          fields: { assignee_ids: [assigneeId] },
        });
        if (res.ok) {
          load.set(assigneeId, picked[1] + 1);
          commentItem(String(item.id), `Assigned to ${assigneeName} to keep ownership covered.`);
          counts.assignedItems += 1;
          actions.push({
            kind: "assigned",
            itemId: String(item.id),
            key: `${projectKeyPrefix}-${Number(item.sequence_id)}`,
            title: String(item.name),
            detail: `Assigned to ${assigneeName}`,
          });
        }
      }
    }
  }

  // 6. Proactively create sub-tasks for unsplit high/urgent parent initiatives & risk-mitigation tasks
  if (config.autoCreateSubtasks && defaultStateId) {
    const parentIdsWithChildren = new Set(allItems.filter((w) => w.parent_id).map((w) => String(w.parent_id)));
    const unsplitCandidates = allItems
      .filter((w) => {
        const grp = stateGroupById.get(String(w.state_id)) ?? "";
        const open = grp !== "completed" && grp !== "cancelled";
        const needsBreakdown =
          !w.parent_id &&
          !parentIdsWithChildren.has(String(w.id)) &&
          (w.priority === "urgent" || w.priority === "high") &&
          String(w.name).trim().split(/\s+/).length >= 3;
        return open && needsBreakdown;
      })
      .slice(0, 2);

    for (const parent of unsplitCandidates) {
      const parentId = String(parent.id);
      if (hasRecentDigitalPmComment(parentId, "Broken into starter sub-tasks")) continue;
      // oxlint-disable-next-line no-await-in-loop -- capped to 2 items to protect AI/DO quotas
      const subtasks = await suggestSubtasksWithAiOrFallback(env, projectName, {
        name: String(parent.name),
        description: stripTags(String(parent.description_html ?? "")),
      });
      let createdForParent = 0;
      for (const task of subtasks.slice(0, 3)) {
        const subId = crypto.randomUUID();
        const created = submit(actorId, {
          type: "create",
          entity: "work_item",
          entityId: subId,
          fields: {
            project_id: projectId,
            parent_id: parentId,
            state_id: defaultStateId,
            name: task.name,
            description_html: aiTextToSafeHtml(
              `Created autonomously by Digital PM from ${projectKeyPrefix}-${Number(parent.sequence_id)}.`
            ),
            priority: task.priority,
          },
        });
        if (created.ok) {
          createdForParent += 1;
          counts.createdTasks += 1;
          const seqRow = sql.exec("SELECT sequence_id FROM work_items WHERE id = ?", subId).toArray()[0] as
            | { sequence_id?: number }
            | undefined;
          actions.push({
            kind: "created_task",
            itemId: subId,
            key: `${projectKeyPrefix}-${seqRow?.sequence_id ?? 0}`,
            title: task.name,
            detail: `Sub-task under ${projectKeyPrefix}-${Number(parent.sequence_id)}`,
          });
        }
      }
      if (createdForParent > 0) {
        commentItem(parentId, `Broken into ${createdForParent} starter sub-tasks automatically.`);
      }
    }

    // Create mitigation work items for unlinked High/Medium Risk Register cards
    const riskBoards = sql
      .exec("SELECT id FROM boards WHERE project_id = ? AND template = 'risk' AND is_archived = 0", projectId)
      .toArray() as { id: string }[];
    if (riskBoards.length > 0) {
      const unlinkedRisks = sql
        .exec(
          "SELECT * FROM board_cards WHERE project_id = ? AND board_id = ? AND is_archived = 0 AND (work_item_id IS NULL OR work_item_id = '') LIMIT 3",
          projectId,
          riskBoards[0]!.id
        )
        .toArray() as TRow[];

      for (const card of unlinkedRisks) {
        const props = parseJsonSafe<Record<string, unknown>>(card.properties, {});
        if (props.status === "Closed") continue;
        const mitId = crypto.randomUUID();
        const title = `Mitigate risk: ${String(card.title).slice(0, 140)}`;
        const created = submit(actorId, {
          type: "create",
          entity: "work_item",
          entityId: mitId,
          fields: {
            project_id: projectId,
            state_id: defaultStateId,
            name: title,
            description_html: aiTextToSafeHtml(
              String(card.description || `Follow-up mitigation created by Digital PM for risk "${String(card.title)}".`)
            ),
            priority: props.impact === "High" ? "high" : "medium",
          },
        });
        if (created.ok) {
          submit(actorId, {
            type: "update",
            entity: "board_card",
            entityId: String(card.id),
            fields: { work_item_id: mitId },
          });
          counts.riskMitigations += 1;
          const seqRow = sql.exec("SELECT sequence_id FROM work_items WHERE id = ?", mitId).toArray()[0] as
            | { sequence_id?: number }
            | undefined;
          actions.push({
            kind: "risk_mitigation",
            itemId: mitId,
            key: `${projectKeyPrefix}-${seqRow?.sequence_id ?? 0}`,
            title,
            detail: `Linked to Risk "${String(card.title)}"`,
          });
        }
      }
    }
  }

  const totalActions =
    counts.createdTasks +
    counts.riskMitigations +
    counts.assignedItems +
    counts.escalatedItems +
    counts.closedParents +
    counts.closedStale +
    counts.triagedIntake;

  const summaryParts: string[] = [];
  if (counts.createdTasks > 0) summaryParts.push(`${counts.createdTasks} sub-tasks created`);
  if (counts.riskMitigations > 0) summaryParts.push(`${counts.riskMitigations} risk mitigations created`);
  if (counts.triagedIntake > 0) summaryParts.push(`${counts.triagedIntake} intake accepted`);
  if (counts.assignedItems > 0) summaryParts.push(`${counts.assignedItems} assigned`);
  if (counts.escalatedItems > 0) summaryParts.push(`${counts.escalatedItems} overdue escalated`);
  if (counts.closedParents > 0) summaryParts.push(`${counts.closedParents} parents closed`);
  if (counts.closedStale > 0) summaryParts.push(`${counts.closedStale} stale closed`);

  const report: TDigitalPmRunReport = {
    id: crypto.randomUUID(),
    projectId,
    ranAt: nowMs,
    triggeredBy,
    summary:
      totalActions > 0
        ? `Digital PM completed: ${summaryParts.join(", ")}.`
        : "Everything looks healthy — no Digital PM changes needed.",
    counts,
    actions: actions.slice(0, 25),
  };

  recordDigitalPmRun(sql, projectId, report);
  const cadenceMs = config.cadence === "weekly" ? 7 * DAY_MS : DAY_MS;
  writeDigitalPmConfig(
    sql,
    projectId,
    {
      lastRunAt: nowMs,
      nextDueMs: config.enabled ? nowMs + cadenceMs : null,
    },
    config.actorId || actorId,
    nowMs
  );

  return report;
};
