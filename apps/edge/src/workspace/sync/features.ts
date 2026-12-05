// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Rules for this fork's own features on edge (phase 4), ported from the Django API:
// - goals, key results and ideas (planning.py, goal_metric.py);
// - boards and cards (board.py);
// - budget, cost rates and expenses (cost.py);
// - the agile configuration (agile.py; its project roles are checked in agile.ts).
// prepare() in model.ts hands these entities to prepareFeature(); visibility is canSeeFeature().

import { BOARD_TEMPLATES, TABLE, type TBoardField, type TSqlLike } from "@plane/edge-sync";
import {
  canConfigureAgile,
  canAddPlanningItem,
  canEditPlanningItem,
  canManageCosts,
  canSeeCosts,
  canSeePlanningTools,
  ROLE,
  type TRole,
} from "../permissions";
import { checkConfiguration, customFields, namedOptions, priorityOptions } from "./agile";
import { AGILE_ITEM_FIELDS, prepareAgileItem, prepareVote } from "./agile-items";
import { prepareSnapshot, SNAPSHOT_FIELDS } from "./snapshots";
import { INTEGRATION_FIELDS, prepareIntegration } from "../hooks";
import { boardFields, cardProperties, checkFieldsKept } from "./boards";
import {
  one,
  projectRole,
  reject,
  Rejection,
  rowOf,
  utcDate,
  workspaceRole,
  type TFieldSpec,
  type TPrepared,
} from "./rows";
import type { TEntity, TOperation, TRow } from "./types";
import {
  currency,
  date,
  decimal,
  flag,
  id,
  idList,
  integer,
  InvalidField,
  jsonObject,
  nullable,
  oneOf,
  text,
  type TParser,
} from "./validate";

export const FEATURES = [
  "goal",
  "goal_metric",
  "idea",
  "board",
  "board_card",
  "budget",
  "cost_rate",
  "expense",
  "agile_config",
  "agile_item",
  "agile_change",
  "vote",
  "agile_snapshot",
  "agile_integration",
  "agile_delivery",
] as const satisfies readonly TEntity[];
export type TFeatureEntity = (typeof FEATURES)[number];

export const isFeature = (entity: TEntity): entity is TFeatureEntity =>
  (FEATURES as readonly TEntity[]).includes(entity);

const GOAL_STATUSES = ["planned", "active", "achieved", "archived"] as const;
const IDEA_STATUSES = ["inbox", "exploring", "accepted", "archived"] as const;
const MAX_KEY_RESULTS = 20;
/** Entities only project admins and members use (see canSeePlanningTools). */
const PLANNING_TOOLS = new Set<TFeatureEntity>([
  "goal",
  "goal_metric",
  "idea",
  "board",
  "board_card",
  "agile_config",
  "agile_item",
  "agile_change",
  "vote",
  "agile_snapshot",
]);
/** Key-result values: Django's DecimalField(18, 4) limited to plus or minus a trillion. */
const metricValue = decimal(4, 1e12);

/** Up to 30 categories with a planned amount each, names unique in any case; stored as JSON text. */
const categoryBudgets: TParser = (value, field) => {
  if (!Array.isArray(value) || value.length > 30)
    throw new InvalidField(field, "must be a list of at most 30 categories");
  const seen = new Set<string>();
  const amount = decimal(2, 1e12, 0);
  const list = value.map((raw: unknown) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    const category = typeof item.category === "string" ? item.category.trim() : "";
    if (!category || category.length > 80)
      throw new InvalidField(field, "each category needs a name of up to 80 characters");
    if (seen.has(category.toLowerCase())) throw new InvalidField(field, "category names must be unique");
    seen.add(category.toLowerCase());
    return { category, amount: amount(item.amount, field) };
  });
  return JSON.stringify(list);
};

export const FEATURE_FIELDS: Record<TFeatureEntity, Record<string, TFieldSpec>> = {
  ...AGILE_ITEM_FIELDS,
  ...SNAPSHOT_FIELDS,
  ...INTEGRATION_FIELDS,
  // One per project. `version` is the version the change was made against; the server checks it
  // and stores the next one (agile.py: "Configuration changed. Reload it before saving.").
  agile_config: {
    project_id: { parse: id, required: true, createOnly: true },
    version: { parse: integer(0, 1_000_000_000), required: true },
    lanes: { parse: namedOptions(30) },
    estimation_roles: { parse: namedOptions(20) },
    custom_fields: { parse: customFields },
    wip_limits: { parse: jsonObject(20_000) },
    severities: { parse: namedOptions(30) },
    priorities: { parse: priorityOptions },
    issue_types: { parse: namedOptions(30) },
    workflows: { parse: jsonObject(100_000) },
    // Checked against the project's members in prepare().
    roles: {
      parse: (value, field) => {
        if (!Array.isArray(value)) throw new InvalidField(field, "must be a list");
        return JSON.stringify(value);
      },
    },
  },
  goal: {
    project_id: { parse: id, required: true, createOnly: true },
    title: { parse: text(1, 255), required: true },
    description: { parse: text(0, 10_000) },
    status: { parse: oneOf(...GOAL_STATUSES) },
    target_date: { parse: nullable(date) },
    work_item_ids: { parse: idList(200) },
  },
  goal_metric: {
    goal_id: { parse: id, required: true, createOnly: true },
    name: { parse: text(1, 255), required: true },
    unit: { parse: text(0, 40) },
    start_value: { parse: metricValue },
    target_value: { parse: metricValue, required: true },
    current_value: { parse: metricValue },
  },
  idea: {
    project_id: { parse: id, required: true, createOnly: true },
    title: { parse: text(1, 255), required: true },
    description: { parse: text(0, 10_000) },
    status: { parse: oneOf(...IDEA_STATUSES) },
    goal_id: { parse: nullable(id) },
    // Set once, when the idea becomes a work item ("convert").
    work_item_id: { parse: id },
  },
  board: {
    project_id: { parse: id, required: true, createOnly: true },
    name: { parse: text(1, 255), required: true },
    description: { parse: text(0, 10_000) },
    fields: { parse: boardFields },
    template: { parse: oneOf("custom", ...Object.keys(BOARD_TEMPLATES)), createOnly: true },
    is_archived: { parse: flag },
  },
  board_card: {
    board_id: { parse: id, required: true, createOnly: true },
    title: { parse: text(1, 255), required: true },
    description: { parse: text(0, 10_000) },
    // Checked against the board's fields in prepare().
    properties: { parse: jsonObject(100_000) },
    work_item_id: { parse: nullable(id) },
    is_archived: { parse: flag },
  },
  budget: {
    project_id: { parse: id, required: true, createOnly: true },
    currency: { parse: currency, required: true },
    planned_amount: { parse: decimal(2, 1e12, 0) },
    start_date: { parse: nullable(date) },
    end_date: { parse: nullable(date) },
    category_budgets: { parse: categoryBudgets },
  },
  // cost.py has no edits for rates: a new rate takes effect from its date.
  cost_rate: {
    project_id: { parse: id, required: true, createOnly: true },
    user_id: { parse: id, required: true, createOnly: true },
    hourly_rate: { parse: decimal(4, 1e8, 0), required: true, createOnly: true },
    effective_from: { parse: date, required: true, createOnly: true },
  },
  expense: {
    project_id: { parse: id, required: true, createOnly: true },
    spent_on: { parse: date, required: true },
    amount: { parse: decimal(2, 1e12, 0.01), required: true },
    category: { parse: text(0, 80) },
    description: { parse: text(1, 2000), required: true },
  },
};

type TFeatureInput = {
  sql: TSqlLike;
  actorId: string;
  op: TOperation;
  /** The parsed client fields, in storage form. */
  fields: TRow;
  /** The row before the change; undefined for a create. */
  existing: TRow | undefined;
  /** Server stamps: created_by/created_at/updated_at, or updated_at. */
  stamp: TRow;
  nowSeconds: number;
};

/** Checks a feature operation and returns what to commit (see prepare() in model.ts). */
export const prepareFeature = (
  entity: TFeatureEntity,
  { sql, actorId, op, fields, existing, stamp, nowSeconds }: TFeatureInput
): TPrepared => {
  const resync: string[] = [];
  switch (entity) {
    case "agile_item":
      return prepareAgileItem({ sql, actorId, op, fields, existing, stamp, nowSeconds });
    case "vote":
      return prepareVote({ sql, actorId, op, fields, existing, stamp, nowSeconds });
    case "agile_change":
    case "agile_delivery":
      throw new Rejection(403, "server_only");
    case "agile_integration":
      return prepareIntegration({ sql, actorId, op, fields, existing, stamp });
    case "agile_snapshot":
      return prepareSnapshot({ sql, actorId, op, fields, existing, nowSeconds });
    case "agile_config": {
      const projectId = String(existing?.project_id ?? fields.project_id);
      if (!rowOf(sql, "project", projectId)) throw new Rejection(404, "project_not_found");
      reject(canConfigureAgile(projectRole(sql, actorId, projectId)));
      // Never removed: an empty configuration is the default.
      if (op.type === "delete") throw new Rejection(400, "configuration_not_deletable");
      const stored = one(sql, "SELECT version FROM agile_configs WHERE project_id = ?", projectId);
      if (fields.version !== Number(stored?.version ?? 0) || (op.type === "create" && stored)) {
        throw new Rejection(409, "configuration_changed");
      }
      fields.version = Number(stored?.version ?? 0) + 1;
      checkConfiguration(sql, projectId, fields, existing);
      return { fields: { ...fields, ...stamp }, projectId, ownerId: null, resync };
    }

    case "goal":
    case "idea": {
      const projectId = String(existing?.project_id ?? fields.project_id);
      if (!rowOf(sql, "project", projectId)) throw new Rejection(404, "project_not_found");
      const pr = projectRole(sql, actorId, projectId);
      reject(canAddPlanningItem(pr));
      if (op.type !== "create") reject(canEditPlanningItem(pr, existing?.created_by === actorId));
      if (op.type === "delete") return { fields: {}, projectId, ownerId: null, resync };
      const followUps: TPrepared["followUps"] = [];
      if (entity === "goal") {
        for (const itemId of JSON.parse(String(fields.work_item_ids ?? "[]")) as string[]) {
          if (!one(sql, "SELECT 1 FROM work_items WHERE id = ? AND project_id = ?", itemId, projectId)) {
            throw new InvalidField("work_item_ids", "must be work items of this project");
          }
        }
      } else {
        if (
          typeof fields.goal_id === "string" &&
          !one(sql, "SELECT 1 FROM goals WHERE id = ? AND project_id = ?", fields.goal_id, projectId)
        ) {
          throw new InvalidField("goal_id", "must be a goal of this project");
        }
        if (fields.work_item_id !== undefined) {
          if (typeof existing?.work_item_id === "string") throw new Rejection(409, "already_converted");
          if (!one(sql, "SELECT 1 FROM work_items WHERE id = ? AND project_id = ?", fields.work_item_id, projectId)) {
            throw new InvalidField("work_item_id", "must be a work item of this project");
          }
        }
        // planning.py: an idea's work item joins the idea's goal, whoever owns the goal.
        const goalId = "goal_id" in fields ? fields.goal_id : existing?.goal_id;
        const itemId = fields.work_item_id ?? existing?.work_item_id;
        const goal = typeof goalId === "string" && typeof itemId === "string" ? rowOf(sql, "goal", goalId) : undefined;
        const items = JSON.parse(String(goal?.work_item_ids ?? "[]")) as string[];
        if (goal && !items.includes(String(itemId))) {
          followUps.push({
            entity: "goal",
            entityId: String(goal.id),
            fields: { work_item_ids: JSON.stringify([...items, itemId]), updated_at: nowSeconds },
          });
        }
      }
      return { fields: { ...fields, ...stamp }, projectId, ownerId: null, resync, followUps };
    }

    case "board":
    case "board_card": {
      const board =
        entity === "board"
          ? (existing ?? { project_id: fields.project_id, fields: "[]" })
          : rowOf(sql, "board", String(existing?.board_id ?? fields.board_id));
      if (!board) throw new InvalidField("board_id", "must be a board");
      const projectId = String(board.project_id);
      if (!rowOf(sql, "project", projectId)) throw new Rejection(404, "project_not_found");
      const pr = projectRole(sql, actorId, projectId);
      reject(canAddPlanningItem(pr));
      // board.py has no delete: boards and cards are archived instead.
      if (op.type === "delete") throw new Rejection(400, "archive_instead");
      if (op.type === "update") reject(canEditPlanningItem(pr, existing?.created_by === actorId));
      const boardFieldList = JSON.parse(String(board.fields)) as TBoardField[];
      if (entity === "board") {
        if (op.type === "update" && typeof fields.fields === "string") {
          checkFieldsKept(boardFieldList, JSON.parse(fields.fields) as TBoardField[]);
        }
        // A new board without fields takes its template's (Task board by default).
        if (op.type === "create") {
          fields.template ??= "kanban";
          fields.fields ??= JSON.stringify(BOARD_TEMPLATES[String(fields.template)]?.fields ?? []);
        }
        return { fields: { ...fields, ...stamp }, projectId, ownerId: null, resync };
      }
      // Cards of an archived board are frozen.
      if (board.is_archived === 1) throw new Rejection(400, "board_archived");
      if (op.type === "create") fields.project_id = projectId;
      if (typeof fields.properties === "string") {
        fields.properties = cardProperties(boardFieldList, JSON.parse(fields.properties));
      }
      if (
        typeof fields.work_item_id === "string" &&
        !one(sql, "SELECT 1 FROM work_items WHERE id = ? AND project_id = ?", fields.work_item_id, projectId)
      ) {
        throw new InvalidField("work_item_id", "must be a work item of this project");
      }
      return { fields: { ...fields, ...stamp }, projectId, ownerId: null, resync };
    }

    case "budget":
    case "cost_rate":
    case "expense": {
      const projectId = String(existing?.project_id ?? fields.project_id);
      if (!rowOf(sql, "project", projectId)) throw new Rejection(404, "project_not_found");
      reject(canManageCosts(projectRole(sql, actorId, projectId)));
      const hasBudget = one(sql, "SELECT 1 FROM budgets WHERE project_id = ?", projectId) !== undefined;
      if (entity === "budget") {
        // One budget per project, set and changed but never removed.
        if (op.type === "delete") throw new Rejection(400, "budget_not_deletable");
        if (op.type === "create" && hasBudget) throw new Rejection(409, "budget_exists");
        // No exchange conversion: the currency is fixed once money is recorded in it.
        if (
          op.type === "update" &&
          fields.currency !== undefined &&
          fields.currency !== existing?.currency &&
          (one(sql, "SELECT 1 FROM cost_rates WHERE project_id = ? LIMIT 1", projectId) ||
            one(sql, "SELECT 1 FROM expenses WHERE project_id = ? LIMIT 1", projectId))
        ) {
          throw new InvalidField("currency", "cannot change while rates or expenses exist");
        }
        const start = "start_date" in fields ? fields.start_date : existing?.start_date;
        const end = "end_date" in fields ? fields.end_date : existing?.end_date;
        if (typeof start === "string" && typeof end === "string" && start > end) {
          throw new InvalidField("end_date", "must be on or after the start date");
        }
      } else if (op.type === "create" && !hasBudget) {
        throw new Rejection(400, "budget_required");
      }
      if (entity === "cost_rate" && op.type === "create") {
        const userId = String(fields.user_id);
        const theirProjectRole = projectRole(sql, userId, projectId);
        const theirWorkspaceRole = workspaceRole(sql, userId);
        if (
          theirProjectRole === null ||
          theirProjectRole < ROLE.MEMBER ||
          theirWorkspaceRole === null ||
          theirWorkspaceRole < ROLE.MEMBER
        ) {
          throw new InvalidField("user_id", "must be an active member of this project");
        }
        if (
          one(
            sql,
            "SELECT 1 FROM cost_rates WHERE project_id = ? AND user_id = ? AND effective_from = ?",
            projectId,
            userId,
            fields.effective_from
          )
        ) {
          throw new InvalidField("effective_from", "a rate already exists for this member on that date");
        }
      }
      // As for time entries, "not in the future" allows today in the furthest-ahead zone.
      if (typeof fields.spent_on === "string" && fields.spent_on > utcDate(nowSeconds + 14 * 3600)) {
        throw new InvalidField("spent_on", "cannot be in the future");
      }
      return { fields: op.type === "delete" ? {} : { ...fields, ...stamp }, projectId, ownerId: null, resync };
    }

    case "goal_metric": {
      const goal = rowOf(sql, "goal", String(existing?.goal_id ?? fields.goal_id));
      if (!goal) throw new InvalidField("goal_id", "must be a goal");
      const projectId = String(goal.project_id);
      const pr = projectRole(sql, actorId, projectId);
      reject(canAddPlanningItem(pr));
      // goal_metric.py: key results follow their goal's rule, and an archived goal's are frozen.
      reject(canEditPlanningItem(pr, goal.created_by === actorId));
      if (goal.status === "archived") throw new Rejection(400, "goal_archived");
      if (op.type === "delete") return { fields: {}, projectId, ownerId: null, resync };
      if (op.type === "create") {
        const count = Number(one(sql, "SELECT count(*) AS n FROM goal_metrics WHERE goal_id = ?", goal.id)?.n);
        if (count >= MAX_KEY_RESULTS) throw new Rejection(400, "too_many_key_results");
        fields.project_id = projectId;
        fields.start_value ??= "0.0000";
        fields.current_value ??= "0.0000";
      }
      if ((fields.start_value ?? existing?.start_value) === (fields.target_value ?? existing?.target_value)) {
        throw new InvalidField("target_value", "must differ from the starting value");
      }
      return { fields: { ...fields, ...stamp }, projectId, ownerId: null, resync };
    }
  }
};

/** Who sees a feature's rows, by the person's project role `pr`. */
export const canSeeFeature = (entity: TFeatureEntity, pr: TRole | null) => {
  if (PLANNING_TOOLS.has(entity)) return canSeePlanningTools(pr);
  return canSeeCosts(pr); // budget, cost_rate, expense, and provider connections: project admins only
};

/** The feature rows someone sees in one project, for a snapshot. */
export const featureSnapshot = (sql: TSqlLike, projectId: string, pr: TRole | null) =>
  FEATURES.map(
    (entity) =>
      [
        entity,
        canSeeFeature(entity, pr)
          ? sql.exec(`SELECT * FROM ${TABLE[entity]} WHERE project_id = ?`, projectId).toArray()
          : [],
      ] as const
  );
