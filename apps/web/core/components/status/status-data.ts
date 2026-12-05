// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// What the Status page shows (people across workflow states), worked out from
// GET /api/workspaces/:slug/status (core/edge/status-routes.ts).

export type TStoryType = "feature" | "bug" | "chore";

export type TStatusItem = {
  id: string;
  key: string;
  name: string;
  project_id: string;
  type: TStoryType;
  priority: string;
  target_date: string | null;
  owner_ids: string[];
  label_ids: string[];
  state_id: string;
  state_name: string;
  state_group: string;
  epic_ids: string[];
  subtasks_done: number;
  subtasks_total: number;
};

type TNamed = { id: string; name: string };

export type TStatusResponse = {
  projects: TNamed[];
  members: TNamed[];
  labels: (TNamed & { color: string })[];
  states: (TNamed & { group: string; project_id: string })[];
  epics: TNamed[];
  items: TStatusItem[];
};

export type TStatusColumn = { key: string; label: string; matches: (item: TStatusItem) => boolean };

/** Shortcut's standard workflow. In Review is a started state whose name says review. */
const standardKey = (item: Pick<TStatusItem, "state_group" | "state_name">) => {
  if (item.state_group === "started") return /review/i.test(item.state_name) ? "in_review" : "in_progress";
  if (item.state_group === "unstarted") return "todo";
  if (item.state_group === "completed") return "done";
  return "backlog";
};

const standardColumn = (key: string, label: string): TStatusColumn => ({
  key,
  label,
  matches: (item) => standardKey(item) === key,
});

export const STANDARD_COLUMNS: TStatusColumn[] = [
  standardColumn("backlog", "Backlog"),
  standardColumn("todo", "To Do"),
  standardColumn("in_progress", "In Progress"),
  standardColumn("in_review", "In Review"),
  standardColumn("done", "Done"),
];

/**
 * The columns for a workflow: "standard" puts every team's states in the five standard columns;
 * a project id uses that team's own states, in their order.
 */
export function workflowColumns(workflow: string, states: TStatusResponse["states"]): TStatusColumn[] {
  if (workflow === "standard") return STANDARD_COLUMNS;
  return states
    .filter((state) => state.project_id === workflow && state.group !== "cancelled")
    .map((state) => ({ key: state.id, label: state.name, matches: (item: TStatusItem) => item.state_id === state.id }));
}

export type TStatusFilter = {
  workflow: string;
  epics: string[];
  columns: string[];
  labels: string[];
  types: string[];
  priorities: string[];
};

export const EMPTY_STATUS_FILTER: TStatusFilter = {
  workflow: "standard",
  epics: [],
  columns: [],
  labels: [],
  types: [],
  priorities: [],
};

const anyOf = (chosen: string[], values: string[]) =>
  chosen.length === 0 || values.some((value) => chosen.includes(value));

/** Stories matching the filters; an empty choice matches all, and a team workflow keeps that team's stories. */
export function filterStatusItems(
  items: TStatusItem[],
  filter: TStatusFilter,
  columns: TStatusColumn[]
): TStatusItem[] {
  const shown = filter.columns.length === 0 ? columns : columns.filter((column) => filter.columns.includes(column.key));
  return items.filter(
    (item) =>
      (filter.workflow === "standard" || item.project_id === filter.workflow) &&
      shown.some((column) => column.matches(item)) &&
      anyOf(filter.epics, item.epic_ids) &&
      anyOf(filter.labels, item.label_ids) &&
      anyOf(filter.types, [item.type]) &&
      anyOf(filter.priorities, [item.priority])
  );
}

export type TStatusLane = { id: string; name: string; items: TStatusItem[] };

/**
 * One lane per member with the stories they own (a story with two owners shows in both), then
 * "Unassigned" when some stories have no owner. With onlyWithStories, members with none are left out.
 */
export function statusLanes(items: TStatusItem[], members: TNamed[], onlyWithStories: boolean): TStatusLane[] {
  const lanes = members
    .map((member) => ({
      id: member.id,
      name: member.name,
      items: items.filter((i) => i.owner_ids.includes(member.id)),
    }))
    .filter((lane) => !onlyWithStories || lane.items.length > 0);
  const unassigned = items.filter((item) => item.owner_ids.length === 0);
  return unassigned.length > 0 ? [...lanes, { id: "unassigned", name: "Unassigned", items: unassigned }] : lanes;
}

export type TCardColor = "type" | "team" | "priority";

const TEAM_COLORS = ["#4b56e2", "#0284c7", "#059669", "#d97706", "#dc2626", "#7c3aed", "#0d9488"];
const PRIORITY_COLORS: Record<string, string> = {
  urgent: "#dc2626",
  high: "#ea580c",
  medium: "#eab308",
  low: "#3b82f6",
};
const TYPE_COLORS: Record<TStoryType, string> = { feature: "#ca8a04", bug: "#dc2626", chore: "#64748b" };

/** The card's left edge colour: by story type, by team (one of seven colours per project), or by priority. */
export function cardColor(item: TStatusItem, by: TCardColor, projectIds: string[]): string {
  if (by === "team") return TEAM_COLORS[Math.max(0, projectIds.indexOf(item.project_id)) % TEAM_COLORS.length]!;
  if (by === "priority") return PRIORITY_COLORS[item.priority] ?? "#cbd5e1";
  return TYPE_COLORS[item.type];
}

/** The CSV rows for "Export Stories as CSV": a header, then one row per story. */
export function statusCsvRows(
  items: TStatusItem[],
  names: { members: Map<string, string>; projects: Map<string, string>; epics: Map<string, string> }
): string[][] {
  return [
    ["ID", "Name", "Team", "State", "Type", "Priority", "Owners", "Epics", "Due date", "Sub-tasks done", "Sub-tasks"],
    ...items.map((item) => [
      item.key,
      item.name,
      names.projects.get(item.project_id) ?? "",
      item.state_name,
      item.type,
      item.priority,
      item.owner_ids.map((id) => names.members.get(id) ?? "Former member").join("; "),
      item.epic_ids.map((id) => names.epics.get(id) ?? "").join("; "),
      item.target_date ?? "",
      String(item.subtasks_done),
      String(item.subtasks_total),
    ]),
  ];
}
