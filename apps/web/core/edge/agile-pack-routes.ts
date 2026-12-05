/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Planning packs on the edge backend (phase 4j): exporting a project's planning data, and
// importing a pack or a Taiga JSON export (Django: app/views/agile_portability.py).
//
// The export is built here from the synced copy. An import is ordinary sync operations, sent in
// batches, each checked by the server like any other change. Differences from Django:
// - Imported rows get ids derived from the project, the archive and the row's key. An import
//   that stopped part-way can be run again: rows already there are skipped. Django's import is
//   one transaction instead.
// - Wiki pages are not on edge yet: none are exported, and an archive's pages are skipped.

import type { TEntity, TOpType, TRow } from "@plane/edge-sync";
import { csvPack, fetchGithubIssues, githubPack, isTrello, trelloPack } from "./importers";
import { planningRole } from "./planning-tools";
import { one, route, roleRefusal, rows, type TEdgeContext } from "./router";
import { scope, type TScope } from "./routes";
import { EdgeHttpError } from "./session";

const A = "/api/workspaces/:slug/projects/:projectId/agile";
const FORMAT = "qwertyqas-planning-v1";
const ADMIN = 20;
const MEMBER = 15;
const MAX_BYTES = 10_000_000;
const BATCH = 100;
const KINDS = ["story", "task", "issue", "epic"] as const;
const GROUPS = new Set(["backlog", "unstarted", "started", "completed", "cancelled"]);
const NATIVE_PRIORITIES = new Set(["urgent", "high", "medium", "low", "none"]);
const DEFAULT_COLOR = "#8892a4";
/** Planning properties a pack carries, and how many a project may hold. */
const SCHEMA_LIMITS = [
  ["lanes", 30],
  ["estimation_roles", 20],
  ["custom_fields", 30],
  ["severities", 30],
  ["priorities", 30],
  ["issue_types", 30],
] as const;

type TKind = (typeof KINDS)[number];
type TOption = { id: string; name: string; [key: string]: unknown };
type TJson = Record<string, unknown>;
type TPackItem = {
  key: string;
  name: string;
  kind: TKind;
  issue_type: string;
  description_html: string;
  state_key: string | null;
  parent_key: string | null;
  cycle_key: string | null;
  lane: string;
  role_points: Record<string, string | null>;
  attributes: TJson;
  severity: string;
  priority: string;
  agile_priority: string;
  blocked_note: string;
  client_requirement: boolean;
  team_requirement: boolean;
  is_iocaine: boolean;
  target_date: string | null;
  epic_keys: string[];
  tags: string[];
  assignees: string[];
  comments: { html: string; author: string }[];
  backlog_order: number | null;
  sprint_order: number | null;
  kanban_order: number | null;
};
type TPack = {
  source: string;
  config: Record<string, TOption[]>;
  workflow_keys: Record<string, string[]>;
  wip_limit_keys: Record<string, number>;
  states: { key: string; name: string; group: string; color: string }[];
  cycles: { key: string; name: string; start_date: string | null; end_date: string | null }[];
  items: TPackItem[];
  pages: number;
  warnings: string[];
};

const fail = (detail: string, status = 400): never => {
  throw new EdgeHttpError(status, { detail });
};

const parsed = <T>(value: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return fallback;
  }
};

const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const record = (value: unknown): TJson =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as TJson) : {};

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
const textHtml = (value: unknown) => `<p>${escapeHtml(text(value)).replaceAll("\n", "<br>")}</p>`;

const sha256 = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/** A stable id for an imported row: the same archive row always becomes the same row. */
const stableId = async (...parts: string[]) => {
  const hex = await sha256(parts.join("\n"));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

// Taiga's export format

const PRIORITY_NAMES: Record<string, string> = {
  none: "none",
  low: "low",
  minor: "low",
  normal: "medium",
  medium: "medium",
  high: "high",
  important: "high",
  urgent: "urgent",
  critical: "urgent",
  blocker: "urgent",
};

/** Python's round(): halves go to the even number. */
const roundHalfEven = (value: number) => {
  const rounded = Math.round(value);
  return Math.abs(value % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
};

/** Taiga's ordered priorities as named priorities with a native level: by name first, then by rank. */
const taigaPriorities = (source: unknown, key: (value: string) => string) => {
  const ordered = list(source)
    .map(record)
    // oxlint-disable-next-line unicorn/no-array-sort -- map() made a fresh array; toSorted needs ES2023
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const ranks = ["low", "medium", "high", "urgent"];
  return ordered.map((row, index) => {
    const name = String(row.name);
    const level =
      PRIORITY_NAMES[name.trim().toLowerCase()] ??
      (ordered.length > 1 ? ranks[roundHalfEven((index * (ranks.length - 1)) / (ordered.length - 1))]! : "medium");
    return { id: key(name), name, level };
  });
};

const TAIGA_KINDS: [TKind, string, string, string][] = [
  ["story", "us_statuses", "userstorycustomattributes", "user_stories"],
  ["task", "task_statuses", "taskcustomattributes", "tasks"],
  ["issue", "issue_statuses", "issuecustomattributes", "issues"],
  ["epic", "epic_statuses", "epiccustomattributes", "epics"],
];
const title = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

/** A Taiga JSON project export as a planning pack. `key` names a value as Django's key() does. */
const taigaPackWith = (source: TJson, key: (value: string) => string): TJson => {
  const priorities = taigaPriorities(source.priorities, key);
  const byPriorityName = new Map(priorities.map((option) => [option.name, option]));
  const named = (collection: string) =>
    list(source[collection])
      .map(record)
      .filter((row) => collection !== "roles" || row.computable !== false)
      .map((row) => ({ id: key(String(row.name)), name: String(row.name) }));
  const config: Record<string, unknown> = {
    lanes: named("swimlanes"),
    estimation_roles: named("roles"),
    custom_fields: [] as TJson[],
    wip_limits: {},
    severities: named("severities"),
    priorities,
    issue_types: named("issue_types"),
    workflows: {},
  };
  const roleIds = new Set((config.estimation_roles as TOption[]).map((role) => role.id));
  const warnings = [
    "Attachment files, historical actors, memberships, credentials and provider settings are not imported.",
    "Descriptions and wiki content from Taiga retain their Markdown as text. Native references are assigned in this project.",
  ];
  const states: TJson[] = [];
  const stateKeys = new Map<string, string>();
  const fieldIds = new Map<string, string>();
  for (const [kind, statuses, attributes] of TAIGA_KINDS) {
    for (const row of list(source[statuses]).map(record)) {
      const stateKey = key(`${kind}:${String(row.name)}`);
      stateKeys.set(`${kind}:${String(row.name)}`, stateKey);
      states.push({
        key: stateKey,
        name: `${title(kind)} · ${String(row.name)}`,
        group: row.is_closed ? "completed" : row.is_in_progress ? "started" : "unstarted",
        color: text(row.color, DEFAULT_COLOR),
        kind,
      });
    }
    for (const field of list(source[attributes]).map(record)) {
      const fieldId = key(`${kind}:${String(field.name)}`);
      const type = field.type === "dropdown" ? "select" : String(field.type);
      const option: TJson = { id: fieldId, name: `${title(kind)} · ${String(field.name)}`, type };
      if (type === "select")
        option.options = typeof field.extra === "string" ? field.extra.split(/\r?\n/) : field.extra;
      (config.custom_fields as TJson[]).push(option);
      fieldIds.set(`${kind}:${String(field.name)}`, fieldId);
    }
  }
  const items: TJson[] = [];
  for (const [kind, , , collection] of TAIGA_KINDS) {
    for (const row of list(source[collection]).map(record)) {
      const points: Record<string, string | null> = {};
      for (const estimate of list(row.role_points).map(record)) {
        const roleId = key(String(estimate.role));
        if (!roleIds.has(roleId)) continue;
        const value = estimate.points;
        const numeric = typeof value === "number" || (typeof value === "string" && value.trim() !== "");
        points[roleId] = numeric && Number.isFinite(Number(value)) ? String(Number(value)) : null;
      }
      const mapped = byPriorityName.get(String(row.priority));
      const priority = mapped ? mapped.level : String(row.priority ?? "none").toLowerCase();
      const native = NATIVE_PRIORITIES.has(priority);
      if (!native) {
        warnings.push(
          `Priority '${priority}' on ${kind} #${String(row.ref)} retained in the description; native priority defaults to None.`
        );
      }
      const attributes: TJson = {};
      for (const [name, value] of Object.entries(record(row.custom_attributes_values))) {
        const fieldId = fieldIds.get(`${kind}:${name}`);
        if (fieldId) attributes[fieldId] = value;
      }
      items.push({
        key: `${kind}:${String(row.ref)}`,
        kind,
        name: row.subject,
        issue_type: kind === "issue" && row.type ? key(String(row.type)) : "",
        description_html: textHtml(text(row.description) + (native ? "" : `\nImported priority: ${priority}`)),
        state_key: stateKeys.get(`${kind}:${String(row.status)}`) ?? null,
        parent_key: kind === "task" && row.user_story ? `story:${String(row.user_story)}` : null,
        cycle_key: row.milestone ?? null,
        lane: row.swimlane ? key(String(row.swimlane)) : "",
        role_points: points,
        attributes,
        severity: row.severity ? key(String(row.severity)) : "normal",
        priority: native ? priority : "none",
        agile_priority: mapped ? mapped.id : "",
        blocked_note: row.is_blocked ? text(row.blocked_note) : "",
        client_requirement: row.client_requirement === true,
        team_requirement: row.team_requirement === true,
        is_iocaine: row.is_iocaine === true,
        target_date: text(row.due_date).slice(0, 10) || null,
        tags: list(row.tags).map((tag) => (Array.isArray(tag) ? tag[0] : tag)),
        assignees: list(row.assigned_users).length > 0 ? row.assigned_users : row.assigned_to ? [row.assigned_to] : [],
        epic_keys: [] as string[],
        comments: list(row.history)
          .map(record)
          .filter((event) => event.comment)
          .map((event) => ({ html: textHtml(event.comment), author: text(event.user, "Imported member") })),
        backlog_order: row.backlog_order ?? null,
        sprint_order: row.sprint_order ?? row.taskboard_order ?? null,
        kanban_order: row.kanban_order ?? null,
      });
    }
  }
  const byKey = new Map(items.map((item) => [String(item.key), item]));
  for (const epic of list(source.epics).map(record)) {
    for (const link of list(epic.related_user_stories).map(record)) {
      const story = byKey.get(`story:${String(link.user_story)}`);
      if (story && !link.source_project_slug) (story.epic_keys as string[]).push(`epic:${String(epic.ref)}`);
      else warnings.push("A cross-project epic link needs to be linked manually after import.");
    }
  }
  const workflowKeys: Record<string, unknown[]> = {};
  for (const state of states) (workflowKeys[String(state.kind)] ??= []).push(state.key);
  return {
    format: FORMAT,
    source: `taiga:${text(source.slug, text(source.name, "project"))}`,
    config,
    workflow_keys: workflowKeys,
    states,
    items,
    cycles: list(source.milestones)
      .map(record)
      .map((row) => ({
        key: row.name,
        name: row.name,
        start_date: row.estimated_start ?? null,
        end_date: row.estimated_finish ?? null,
      })),
    pages: list(source.wiki_pages)
      .map(record)
      .map((row) => ({ name: row.slug, slug: row.slug, html: textHtml(row.content) })),
    warnings: [...new Set(warnings)],
  };
};

/** Hashing is asynchronous in a browser, so the names are collected first, then hashed together. */
const taigaPack = async (source: TJson) => {
  const names = new Set<string>();
  taigaPackWith(source, (value) => {
    names.add(value);
    return "";
  });
  const keys = new Map(
    await Promise.all([...names].map(async (name) => [name, `i_${(await sha256(name)).slice(0, 24)}`] as const))
  );
  return taigaPackWith(source, (value) => keys.get(value)!);
};

// Reading an archive

const rowsOf = (raw: TJson, name: string, limit: number) => {
  const data = raw[name] ?? [];
  if (!Array.isArray(data) || data.length > limit) fail(`${name} must contain at most ${limit} records.`);
  const out = (data as unknown[]).map(record);
  if (out.some((row) => typeof row.key !== "string" || row.key === "" || typeof row.name !== "string" || !row.name)) {
    fail(`Every record in ${name} needs a key and a name.`);
  }
  if (new Set(out.map((row) => row.key)).size !== out.length) fail(`Duplicate ${name} identifiers.`);
  return out;
};

const order = (value: unknown) => {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(Number(value))) fail("Order values must be finite.");
  return Number(value);
};

/** Checks an archive's structure and references (Django: prepare). Values are checked by the server. */
const readPack = async (raw: unknown): Promise<TPack> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("Choose a JSON project archive.");
  let source = raw as TJson;
  if ("user_stories" in source) {
    try {
      source = await taigaPack(source);
    } catch {
      fail("The Taiga archive has an invalid structure.");
    }
  }
  if (source.format !== FORMAT) {
    fail(
      "Unsupported archive format. Use a Taiga or Trello JSON export, a Jira, Asana or Pivotal CSV export, or a Friday planning pack."
    );
  }
  const states = rowsOf(source, "states", 200).map((row) => {
    if (!GROUPS.has(String(row.group))) fail(`State '${String(row.name)}' has an unknown group.`);
    return {
      key: String(row.key),
      name: String(row.name).slice(0, 80),
      group: String(row.group),
      color: /^#[a-fA-F0-9]{6}$/.test(text(row.color)) ? text(row.color) : DEFAULT_COLOR,
    };
  });
  const cycles = rowsOf(source, "cycles", 200).map((row) => ({
    key: String(row.key),
    name: String(row.name),
    start_date: text(row.start_date).slice(0, 10) || null,
    end_date: text(row.end_date).slice(0, 10) || null,
  }));
  if (!source.config || typeof source.config !== "object" || Array.isArray(source.config)) {
    if (source.config !== undefined) fail("The project configuration must be an object.");
  }
  const rawConfig = record(source.config);
  const config: Record<string, TOption[]> = {};
  for (const [field, limit] of SCHEMA_LIMITS) {
    const options = list(rawConfig[field]).map(record);
    if (options.length > limit || options.some((option) => typeof option.id !== "string" || !option.id)) {
      fail("The archive's configuration is not valid.");
    }
    config[field] = options as TOption[];
  }
  const stateKeys = new Set(states.map((state) => state.key));
  const workflowKeys = record(source.workflow_keys ?? rawConfig.workflows);
  for (const [kind, values] of Object.entries(workflowKeys)) {
    const ok =
      KINDS.includes(kind as TKind) &&
      Array.isArray(values) &&
      values.length > 0 &&
      values.every((value) => typeof value === "string" && stateKeys.has(value));
    if (!ok) fail("Workflows must reference states in the archive.");
  }
  const wipKeys = record(source.wip_limit_keys ?? rawConfig.wip_limits);
  if (Object.keys(wipKeys).length > 500) fail("Invalid WIP limit mapping.");
  const lanes = new Set([...config.lanes!.map((lane) => lane.id), "_unassigned"]);
  for (const [field, value] of Object.entries(wipKeys)) {
    const parts = field.split(":");
    const known =
      (parts.length === 1 && stateKeys.has(parts[0]!)) ||
      (parts.length === 2 && lanes.has(parts[0]!) && stateKeys.has(parts[1]!));
    if (!known) fail("WIP limits must reference archive states and swimlanes.");
    if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 10_000) fail("Invalid WIP limit mapping.");
  }
  const cycleKeys = new Set(cycles.map((cycle) => cycle.key));
  const rawItems = rowsOf(source, "items", 5000);
  const kindOf = new Map(rawItems.map((row) => [String(row.key), row]));
  const items = rawItems.map((row): TPackItem => {
    if (!KINDS.includes(row.kind as TKind)) fail(`Item '${String(row.name)}' has an unknown classification.`);
    const kind = row.kind as TKind;
    const stateKey = text(row.state_key) || null;
    const cycleKey = text(row.cycle_key) || null;
    if ((stateKey && !stateKeys.has(stateKey)) || (cycleKey && !cycleKeys.has(cycleKey))) {
      fail("An item references a missing state or sprint.");
    }
    const parentKey = text(row.parent_key) || null;
    const parent = parentKey ? kindOf.get(parentKey) : undefined;
    if (parentKey && (!parent || parent.parent_key || kind !== "task" || parent.kind === "task")) {
      fail("Tasks must reference a top-level story, issue or epic.");
    }
    const epicKeys = list(row.epic_keys).map(String);
    if ((kind === "epic" && epicKeys.length > 0) || epicKeys.some((value) => kindOf.get(value)?.kind !== "epic")) {
      fail("Epic links must reference top-level epics in the archive.");
    }
    const priority = text(row.priority, "none");
    return {
      key: String(row.key),
      name: String(row.name).slice(0, 255),
      kind,
      issue_type: text(row.issue_type),
      description_html: text(row.description_html) || "<p></p>",
      state_key: stateKey,
      parent_key: parentKey,
      cycle_key: cycleKey,
      lane: text(row.lane),
      role_points: record(row.role_points) as Record<string, string | null>,
      attributes: record(row.attributes),
      severity: text(row.severity, "normal") || "normal",
      priority: NATIVE_PRIORITIES.has(priority) ? priority : "none",
      agile_priority: text(row.agile_priority),
      blocked_note: text(row.blocked_note),
      client_requirement: row.client_requirement === true,
      team_requirement: row.team_requirement === true,
      is_iocaine: row.is_iocaine === true,
      target_date: text(row.target_date).slice(0, 10) || null,
      epic_keys: epicKeys,
      tags: [...new Set(list(row.tags).map(String))].slice(0, 50),
      assignees: [...new Set(list(row.assignees).map((address) => String(address).toLowerCase()))],
      comments: list(row.comments)
        .map(record)
        .slice(0, 1000)
        .map((comment) => ({
          html: text(comment.html) || "<p></p>",
          author: text(comment.author, "Imported member").slice(0, 255),
        })),
      backlog_order: order(row.backlog_order),
      sprint_order: order(row.sprint_order),
      kanban_order: order(row.kanban_order),
    };
  });
  const pages = source.pages ?? [];
  if (!Array.isArray(pages) || pages.length > 500) fail("At most 500 wiki pages can be imported.");
  if (source.warnings !== undefined && !Array.isArray(source.warnings)) fail("Archive warnings must be a list.");
  const pageCount = (pages as unknown[]).length;
  return {
    source: text(source.source, "planning-pack").slice(0, 100),
    config,
    workflow_keys: workflowKeys as Record<string, string[]>,
    wip_limit_keys: wipKeys as Record<string, number>,
    states,
    cycles,
    items,
    pages: pageCount,
    warnings: [
      ...list(source.warnings)
        .slice(0, 50)
        .map((value) => String(value).slice(0, 500)),
      "Only existing active members are assigned. No accounts are created. Role assignments and integration secrets are excluded.",
      ...(pageCount > 0
        ? [`${pageCount} wiki pages were skipped: wiki pages are not available on this backend yet.`]
        : []),
    ],
  };
};

// Export

const configRow = (s: TScope, projectId: string) =>
  one(s.copy, "SELECT * FROM agile_configs WHERE project_id = ?", projectId);

/** The project's planning data as a pack (Django: AgilePortabilityEndpoint.get). */
route("GET", `${A}/portability`, async (request, context, { slug, projectId }) => {
  const s = await scope(context, slug!);
  if ((await planningRole(s, projectId!)) < ADMIN) {
    fail("Only administrators can export a project planning pack.", 403);
  }
  const config: TRow = (await configRow(s, projectId!)) ?? {};
  const pack: TJson = {
    format: FORMAT,
    source: projectId,
    workflow_keys: parsed(config.workflows ?? "{}", {}),
    wip_limit_keys: parsed(config.wip_limits ?? "{}", {}),
    config: Object.fromEntries(SCHEMA_LIMITS.map(([field]) => [field, parsed(config[field] ?? "[]", [])])),
    states: (await rows(s.copy, "SELECT * FROM states WHERE project_id = ? ORDER BY sort_order, id", projectId)).map(
      (state) => ({ key: state.id, name: state.name, group: state.state_group, color: state.color || DEFAULT_COLOR })
    ),
    cycles: [],
    items: [],
    pages: [],
    warnings: [
      "Planning packs include work and comments. Binary attachments, personal votes, watchers, audit history and external epic links are not included.",
      "Wiki pages are not available on this backend yet, so none are included.",
    ],
  };
  if (request.params.template !== "true") {
    const items = await rows(
      s.copy,
      `SELECT w.*, a.kind, a.issue_type, a.severity, a.priority AS agile_priority, a.blocked_note,
         a.client_requirement, a.team_requirement, a.is_iocaine, a.lane, a.role_points, a.attributes, a.epic_ids,
         a.backlog_order, a.sprint_order, a.kanban_order
       FROM work_items w LEFT JOIN agile_items a ON a.id = w.id
       WHERE w.project_id = ? AND w.archived_at IS NULL ORDER BY w.sequence_id`,
      projectId
    );
    if (items.length > 5000) fail("Planning packs support at most 5,000 current work items.");
    const ids = new Set(items.map((item) => String(item.id)));
    const cycles = await rows(
      s.copy,
      "SELECT * FROM cycles WHERE project_id = ? AND archived_at IS NULL ORDER BY created_at, id",
      projectId
    );
    const cycleIds = new Set(cycles.map((cycle) => String(cycle.id)));
    pack.cycles = cycles.map((cycle) => ({
      key: cycle.id,
      name: cycle.name,
      start_date: cycle.start_date ?? null,
      end_date: cycle.end_date ?? null,
    }));
    const members = new Map((await context.api.members(slug!).catch(() => [])).map((m) => [m.userId, m]));
    const labels = new Map(
      (await rows(s.copy, "SELECT id, name FROM labels WHERE project_id = ?", projectId)).map((label) => [
        String(label.id),
        String(label.name),
      ])
    );
    const comments = new Map<string, { html: string; author: string }[]>();
    for (const comment of await rows(
      s.copy,
      "SELECT * FROM comments WHERE project_id = ? ORDER BY created_at, id",
      projectId
    )) {
      const of = comments.get(String(comment.work_item_id)) ?? [];
      of.push({
        html: String(comment.body_html),
        author: members.get(String(comment.created_by))?.displayName ?? "Former member",
      });
      comments.set(String(comment.work_item_id), of);
    }
    const levels = new Map(
      parsed<TOption[]>(config.priorities ?? "[]", []).map((option) => [option.id, String(option.level)])
    );
    pack.items = items.map((item) => ({
      key: item.id,
      name: item.name,
      kind: item.kind ?? (item.parent_id ? "task" : "story"),
      issue_type: item.issue_type ?? "",
      lane: item.lane ?? "",
      role_points: parsed(item.role_points ?? "{}", {}),
      attributes: parsed(item.attributes ?? "{}", {}),
      severity: item.severity ?? "normal",
      priority: item.priority,
      // A named priority counts only while its level is still the item's own priority.
      agile_priority: levels.get(String(item.agile_priority)) === item.priority ? item.agile_priority : "",
      blocked_note: item.blocked_note ?? "",
      client_requirement: item.client_requirement === 1,
      team_requirement: item.team_requirement === 1,
      is_iocaine: item.is_iocaine === 1,
      target_date: item.target_date ?? null,
      state_key: item.state_id ?? null,
      description_html: item.description_html,
      parent_key: typeof item.parent_id === "string" && ids.has(item.parent_id) ? item.parent_id : null,
      cycle_key: typeof item.cycle_id === "string" && cycleIds.has(item.cycle_id) ? item.cycle_id : null,
      epic_keys: parsed<string[]>(item.epic_ids ?? "[]", []).filter((value) => ids.has(value)),
      assignees: parsed<string[]>(item.assignee_ids ?? "[]", [])
        .map((userId) => members.get(userId)?.email)
        .filter(Boolean),
      tags: parsed<string[]>(item.label_ids ?? "[]", [])
        .map((labelId) => labels.get(labelId))
        .filter(Boolean),
      comments: comments.get(String(item.id)) ?? [],
      backlog_order: item.backlog_order ?? null,
      sprint_order: item.sprint_order ?? null,
      kanban_order: item.kanban_order ?? null,
    }));
  }
  return new Blob([JSON.stringify(pack)], { type: "application/json" });
});

// Import

/** Epics first, then other top-level work, then the tasks beneath it. */
const rank = (item: TPackItem) => (item.parent_key ? 2 : item.kind === "epic" ? 0 : 1);

type TWrite = { entity: TEntity; type: TOpType; id: string; fields: Record<string, unknown> };

/** Sends writes in order, a batch at a time, and stops at the first one the server refuses. */
const send = async (context: TEdgeContext, s: TScope, writes: TWrite[]) => {
  for (let start = 0; start < writes.length; start += BATCH) {
    const batch = writes.slice(start, start + BATCH);
    const ops = [];
    for (const write of batch) {
      // oxlint-disable-next-line no-await-in-loop -- operations must be queued in order
      ops.push(await s.copy.mutate(write.entity, write.type, write.id, write.fields));
    }
    // oxlint-disable-next-line no-await-in-loop -- the next batch builds on this one
    const outcomes = await Promise.all(ops.map((op) => s.copy.outcome(op.id, Math.max(context.writeWaitMs, 30_000))));
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.state === "committed") continue;
      const what = `${batch[index]!.entity.replaceAll("_", " ")} "${String(batch[index]!.fields.name ?? batch[index]!.id)}"`;
      if (outcome.state === "pending")
        fail(`The server did not confirm the ${what}. Run the import again to continue.`);
      else {
        const { code, field } = outcome.rejection;
        fail(
          `The import stopped at the ${what}: ${roleRefusal(code) ?? (field ? `${field} is not valid` : code)}. ` +
            "Correct the archive and run the import again; what was already imported is skipped."
        );
      }
    }
  }
};

/** Previews an archive, or imports it (Django: AgilePortabilityEndpoint.post). */
route("POST", `${A}/portability`, async (request, context, { slug, projectId }) => {
  const s = await scope(context, slug!);
  if ((await planningRole(s, projectId!)) < ADMIN) fail("Only administrators can import planning data.", 403);
  const form = request.body instanceof FormData ? request.body : undefined;
  const file = form?.get("file");
  let raw: unknown = form ? undefined : record(request.body).archive;
  try {
    if (file instanceof Blob) {
      if (file.size > MAX_BYTES) fail("Choose a file of at most 10 MB.");
      const content = await file.text();
      raw = parsed<unknown>(content, undefined);
      // Not JSON: a CSV export from Jira, Asana or Pivotal Tracker (importers.ts).
      if (raw === undefined) raw = csvPack(content) ?? fail("Choose a JSON export, or a Jira, Asana or Pivotal CSV.");
      else if (isTrello(record(raw))) raw = trelloPack(record(raw));
    }
    // GitHub issues, read with a token the person pasted; it is not stored.
    const repository = String(form?.get("github_repository") ?? record(record(request.body).github).repository ?? "");
    if (repository) {
      const token = String(form?.get("github_token") ?? record(record(request.body).github).token ?? "");
      raw = githubPack(repository, await fetchGithubIssues(repository, token));
    }
  } catch (error) {
    if (error instanceof EdgeHttpError) throw error;
    fail(error instanceof Error ? error.message : "The file could not be read.");
  }
  const pack = await readPack(raw);
  const summary = {
    items: pack.items.length,
    sprints: pack.cycles.length,
    pages: 0,
    states: pack.states.length,
    warnings: pack.warnings,
  };
  const apply = String(form ? form.get("apply") : record(request.body).apply).toLowerCase() === "true";
  if (!apply) return { preview: true, ...summary };
  if ((await s.copy.status()) !== "live") fail("Go online to import planning data.");

  const idOf = (kind: string, key: string) => stableId(projectId!, pack.source, kind, key);
  const itemIds = new Map(
    await Promise.all(pack.items.map(async (item) => [item.key, await idOf("item", item.key)] as const))
  );
  const existing = new Set(
    (await rows(s.copy, "SELECT id FROM work_items WHERE project_id = ?", projectId)).map((row) => String(row.id))
  );
  if (pack.items.length > 0 && pack.items.every((item) => existing.has(itemIds.get(item.key)!))) {
    fail("This archive has already been imported into the project.");
  }
  const writes: TWrite[] = [];

  // The project's configuration gains the archive's planning properties.
  const current: TRow = (await configRow(s, projectId!)) ?? {};
  const merged: Record<string, unknown> = {};
  for (const [field, limit] of SCHEMA_LIMITS) {
    const options = new Map(parsed<TOption[]>(current[field] ?? "[]", []).map((option) => [option.id, option]));
    for (const option of pack.config[field]!) {
      const known = options.get(option.id);
      if (known && JSON.stringify(known) !== JSON.stringify(option)) {
        fail("An imported property conflicts with the existing configuration. Import into a new project.");
      }
      options.set(option.id, option);
    }
    if (options.size > limit)
      fail("The combined project schema exceeds the supported limit. Import into a new project.");
    merged[field] = [...options.values()];
  }
  // States are matched by name, and made when missing.
  const projectStates = new Map(
    (await rows(s.copy, "SELECT id, name, state_group FROM states WHERE project_id = ?", projectId)).map((state) => [
      String(state.name),
      state,
    ])
  );
  const stateIds = new Map<string, string>();
  for (const state of pack.states) {
    const known = projectStates.get(state.name);
    if (known && known.state_group !== state.group) {
      fail(
        `State '${state.name}' has a different group in this project. Import into a new project or align the states first.`
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- one hash per new state
    const stateId = known ? String(known.id) : await idOf("state", state.name);
    stateIds.set(state.key, stateId);
    if (!known) {
      writes.push({
        entity: "state",
        type: "create",
        id: stateId,
        fields: { project_id: projectId, name: state.name, color: state.color, state_group: state.group },
      });
      projectStates.set(state.name, { id: stateId, name: state.name, state_group: state.group });
    }
  }
  const workflows = {
    ...parsed<Record<string, string[]>>(current.workflows ?? "{}", {}),
    ...Object.fromEntries(
      Object.entries(pack.workflow_keys).map(([kind, keys]) => [kind, keys.map((key) => stateIds.get(key)!)])
    ),
  };
  const wipLimits = { ...parsed<Record<string, number>>(current.wip_limits ?? "{}", {}) };
  for (const [field, value] of Object.entries(pack.wip_limit_keys)) {
    const parts = field.split(":");
    wipLimits[(parts.length === 2 ? `${parts[0]}:` : "") + stateIds.get(parts.at(-1)!)!] = Number(value);
  }
  writes.push({
    entity: "agile_config",
    type: current.id ? "update" : "create",
    id: current.id ? String(current.id) : await idOf("config", "config"),
    fields: {
      ...(current.id ? {} : { project_id: projectId }),
      version: Number(current.version ?? 0),
      ...merged,
      workflows,
      wip_limits: wipLimits,
    },
  });

  const rowsBy = async (table: string) =>
    new Set(
      (await rows(s.copy, `SELECT id FROM ${table} WHERE project_id = ?`, projectId)).map((row) => String(row.id))
    );
  // The server adds no work to a sprint that has ended (Django's import writes past that rule).
  // So an ended sprint has no dates while its work goes in, and gets them once it is all there.
  const today = new Date().toISOString().slice(0, 10);
  const filling = new Set(
    pack.items.filter((item) => item.cycle_key && !existing.has(itemIds.get(item.key)!)).map((item) => item.cycle_key)
  );
  const knownCycles = new Map(
    (await rows(s.copy, "SELECT id, start_date, end_date FROM cycles WHERE project_id = ?", projectId)).map((row) => [
      String(row.id),
      row,
    ])
  );
  const cycleIds = new Map<string, string>();
  const datesAfter: TWrite[] = [];
  for (const cycle of pack.cycles) {
    // oxlint-disable-next-line no-await-in-loop -- one hash per sprint
    const cycleId = await idOf("cycle", cycle.key);
    cycleIds.set(cycle.key, cycleId);
    const dates = { start_date: cycle.start_date, end_date: cycle.end_date };
    const open = cycle.end_date !== null && cycle.end_date < today && filling.has(cycle.key);
    const known = knownCycles.get(cycleId);
    if (!known) {
      writes.push({
        entity: "cycle",
        type: "create",
        id: cycleId,
        fields: { project_id: projectId, name: cycle.name, ...(open ? {} : dates) },
      });
    } else if (open && known.end_date !== null) {
      writes.push({ entity: "cycle", type: "update", id: cycleId, fields: { start_date: null, end_date: null } });
    }
    const dated = known && known.start_date === cycle.start_date && known.end_date === cycle.end_date;
    if (open || (known && !dated)) datesAfter.push({ entity: "cycle", type: "update", id: cycleId, fields: dates });
  }
  // Only people already in the project, as admin or member, are assigned.
  const inProject = new Set(
    (
      await rows(s.copy, "SELECT user_id FROM project_members WHERE project_id = ? AND role >= ?", projectId, MEMBER)
    ).map((row) => String(row.user_id))
  );
  const byEmail = new Map(
    (await context.api.members(slug!).catch(() => []))
      .filter((member) => member.email && inProject.has(member.userId))
      .map((member) => [member.email!.toLowerCase(), member.userId])
  );
  const labelIds = new Map(
    (await rows(s.copy, "SELECT id, name FROM labels WHERE project_id = ?", projectId)).map((label) => [
      String(label.name),
      String(label.id),
    ])
  );
  const knownComments = await rowsBy("comments");
  // oxlint-disable-next-line unicorn/no-array-sort -- a copy; toSorted needs ES2023
  const inOrder = [...pack.items].sort((a, b) => rank(a) - rank(b));
  for (const item of inOrder) {
    const itemId = itemIds.get(item.key)!;
    if (!existing.has(itemId)) {
      const labels: string[] = [];
      for (const tag of item.tags) {
        if (!labelIds.has(tag)) {
          // oxlint-disable-next-line no-await-in-loop -- one hash per new label
          const labelId = await idOf("label", tag);
          labelIds.set(tag, labelId);
          writes.push({
            entity: "label",
            type: "create",
            id: labelId,
            fields: { project_id: projectId, name: tag.slice(0, 255), color: DEFAULT_COLOR },
          });
        }
        labels.push(labelIds.get(tag)!);
      }
      writes.push({
        entity: "work_item",
        type: "create",
        id: itemId,
        fields: {
          project_id: projectId,
          name: item.name,
          description_html: item.description_html,
          ...(item.state_key ? { state_id: stateIds.get(item.state_key) } : {}),
          ...(item.parent_key ? { parent_id: itemIds.get(item.parent_key) } : {}),
          ...(item.cycle_key ? { cycle_id: cycleIds.get(item.cycle_key) } : {}),
          priority: item.priority,
          target_date: item.target_date,
          assignee_ids: item.assignees.map((address) => byEmail.get(address)).filter(Boolean),
          label_ids: labels,
        },
      });
      writes.push({
        entity: "agile_item",
        type: "create",
        id: itemId,
        fields: {
          version: 0,
          kind: item.kind,
          issue_type: item.issue_type,
          lane: item.lane,
          severity: item.severity,
          priority: item.agile_priority,
          blocked_note: item.blocked_note,
          client_requirement: item.client_requirement,
          team_requirement: item.team_requirement,
          is_iocaine: item.is_iocaine,
          role_points: item.role_points,
          attributes: item.attributes,
          epic_ids: item.epic_keys.map((key) => itemIds.get(key)!),
          backlog_order: item.backlog_order,
          sprint_order: item.sprint_order,
          kanban_order: item.kanban_order,
        },
      });
    }
    for (const [index, comment] of item.comments.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one hash per comment
      const commentId = await idOf("comment", `${item.key}\n${index}`);
      if (knownComments.has(commentId)) continue;
      writes.push({
        entity: "comment",
        type: "create",
        id: commentId,
        fields: {
          work_item_id: itemId,
          body_html: `<p>Imported comment by ${escapeHtml(comment.author)}</p>${comment.html}`,
        },
      });
    }
  }
  await send(context, s, [...writes, ...datesAfter]);
  return { imported: true, ...summary };
});

/** Exported for tests. */
export const packInternals = { taigaPack, readPack };
