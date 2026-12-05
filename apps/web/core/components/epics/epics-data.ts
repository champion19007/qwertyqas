// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// What the Epics page shows, worked out from GET /api/workspaces/:slug/epics (core/edge/epic-routes.ts).

export type TEpic = {
  id: string;
  key: string;
  name: string;
  project_id: string;
  state_name: string;
  state_group: string;
  owner_ids: string[];
  label_ids: string[];
  target_date: string | null;
  updated_at: string;
  stories: number;
  completed_stories: number;
  points: number;
  completed_points: number;
};

export type TNamed = { id: string; name: string };

export type TEpicsResponse = {
  projects: (TNamed & { identifier: string })[];
  members: TNamed[];
  labels: (TNamed & { color: string })[];
  epics: TEpic[];
};

/** The three epic states, as Shortcut names them on the kanban and on the columns. */
export type TEpicColumn = "todo" | "in_progress" | "done";
export const EPIC_COLUMNS: { key: TEpicColumn; kanban: string; column: string }[] = [
  { key: "todo", kanban: "To Do", column: "Unstarted" },
  { key: "in_progress", kanban: "In Progress", column: "Started" },
  { key: "done", kanban: "Done", column: "Done" },
];

/** Backlog and unstarted epics are to do, started ones in progress; completed and cancelled are done. */
export function epicColumn(stateGroup: string): TEpicColumn {
  if (stateGroup === "started") return "in_progress";
  if (stateGroup === "completed" || stateGroup === "cancelled") return "done";
  return "todo";
}

/** Share of the epic's stories that are done, as a whole percent. */
export function epicProgress(epic: Pick<TEpic, "stories" | "completed_stories">): number {
  return epic.stories === 0 ? 0 : Math.round((epic.completed_stories / epic.stories) * 100);
}

export type TEpicFilter = {
  search: string;
  owners: string[];
  projects: string[];
  columns: TEpicColumn[];
  labels: string[];
};

export const EMPTY_EPIC_FILTER: TEpicFilter = { search: "", owners: [], projects: [], columns: [], labels: [] };

const anyOf = (chosen: string[], values: string[]) =>
  chosen.length === 0 || values.some((value) => chosen.includes(value));

/** Epics matching every filter that has a choice; an empty choice matches all. */
export function filterEpics(epics: TEpic[], filter: TEpicFilter): TEpic[] {
  const search = filter.search.trim().toLocaleLowerCase();
  return epics.filter(
    (epic) =>
      (search === "" || `${epic.key} ${epic.name}`.toLocaleLowerCase().includes(search)) &&
      anyOf(filter.owners, epic.owner_ids) &&
      anyOf(filter.projects, [epic.project_id]) &&
      anyOf(filter.columns, [epicColumn(epic.state_group)]) &&
      anyOf(filter.labels, epic.label_ids)
  );
}

export type TEpicGroupBy = "none" | "state" | "team" | "owner";

/**
 * Epics in table groups. By owner, an epic with two owners shows under both, and epics nobody
 * owns come last as "No owner". Groups with no epics are left out.
 */
export function groupEpics(
  epics: TEpic[],
  by: TEpicGroupBy,
  names: { projects: TNamed[]; members: TNamed[] }
): { key: string; label: string; epics: TEpic[] }[] {
  if (by === "none") return [{ key: "all", label: "All epics", epics }];
  if (by === "state") {
    return EPIC_COLUMNS.map((column) => ({
      key: column.key,
      label: column.kanban,
      epics: epics.filter((epic) => epicColumn(epic.state_group) === column.key),
    })).filter((group) => group.epics.length > 0);
  }
  if (by === "team") {
    return names.projects
      .map((project) => ({
        key: project.id,
        label: project.name,
        epics: epics.filter((epic) => epic.project_id === project.id),
      }))
      .filter((group) => group.epics.length > 0);
  }
  const owned = names.members
    .map((member) => ({
      key: member.id,
      label: member.name,
      epics: epics.filter((epic) => epic.owner_ids.includes(member.id)),
    }))
    .filter((group) => group.epics.length > 0);
  const known = new Set(names.members.map((member) => member.id));
  const nobody = epics.filter((epic) => !epic.owner_ids.some((id) => known.has(id)));
  return nobody.length > 0 ? [...owned, { key: "none", label: "No owner", epics: nobody }] : owned;
}

/** One page of a list: Shortcut's columns show this many epics at a time. */
export function pageOf<T>(list: T[], page: number, size: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(Math.max(1, page), pages);
  return { items: list.slice((current - 1) * size, current * size), page: current, pages };
}
