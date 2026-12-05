/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Settings > General > Mode, and the question asked when a workspace is created: does the team
// work in sprints? Simple shows a short sidebar for people new to agile; Agile adds sprints, epics,
// the backlog and reports. A mode only hides; nothing is deleted, and pages stay reachable by
// their address.
//
// Stored values come from the earlier three modes (apps/edge auth schema v16) and are kept, so no
// migration is needed: "startup" is Simple, "enterprise" is Agile, and the old default "combined"
// behaves as Agile.

export type TWorkspaceMode = "startup" | "combined" | "enterprise";
export type TModeKind = "simple" | "agile";

export const SIMPLE_MODE: TWorkspaceMode = "startup";
export const AGILE_MODE: TWorkspaceMode = "enterprise";

export const workspaceModeOf = (value: unknown): TWorkspaceMode =>
  value === "startup" || value === "enterprise" ? value : "combined";

export const modeKind = (value: unknown): TModeKind => (workspaceModeOf(value) === "startup" ? "simple" : "agile");

/** Where a project's navigation item goes: the sidebar, a collapsed "More" group, or nowhere. */
export type TNavPlacement = "main" | "more" | "hidden";

const MAIN: Record<TModeKind, ReadonlySet<string>> = {
  simple: new Set(["work_items", "pages", "intake", "ai_agent"]),
  agile: new Set(["work_items", "cycles", "modules", "views", "pages", "intake", "agile", "ai_agent"]),
};
/** Tools few teams need: tucked into "More" in Agile mode, hidden in Simple mode. */
const EXTRAS: ReadonlySet<string> = new Set(["planning", "boards", "costs", "status"]);

export const projectNavPlacement = (mode: unknown, key: string): TNavPlacement => {
  const kind = modeKind(mode);
  if (MAIN[kind].has(key)) return "main";
  if (EXTRAS.has(key)) return kind === "agile" ? "more" : "hidden";
  // A known item this mode does not list (Cycles in Simple mode) is hidden; items added later, or
  // by a plugin, show until a mode says otherwise.
  return MAIN.agile.has(key) ? "hidden" : "main";
};

/** Hidden entirely in this mode (a "More" item still counts as shown). */
export const isHiddenInMode = (mode: unknown, key: string) => projectNavPlacement(mode, key) === "hidden";

/**
 * The Agile planning views listed under it in the sidebar. The rest (Kanban, Sprints, Timeline,
 * Team, Wiki, Archive, Settings) stay as tabs on the page: they repeat Work items, Cycles, Pages and
 * Archives, so listing them again only made the sidebar long.
 */
export const SIDEBAR_AGILE_VIEWS: ReadonlySet<string> = new Set(["backlog", "reports"]);

/** Workspace sidebar items for agile teams only. */
const AGILE_ONLY_WORKSPACE_ITEMS: ReadonlySet<string> = new Set(["initiatives", "epics", "status", "views"]);
export const isWorkspaceItemShown = (mode: unknown, key: string) =>
  modeKind(mode) === "agile" || !AGILE_ONLY_WORKSPACE_ITEMS.has(key);

export const WORKSPACE_MODE_OPTIONS: { value: TWorkspaceMode; kind: TModeKind; title: string; description: string }[] =
  [
    {
      value: SIMPLE_MODE,
      kind: "simple",
      title: "Simple",
      description:
        "New to agile, or just want to get things done: a board, docs and an AI agent. Nothing to learn first.",
    },
    {
      value: AGILE_MODE,
      kind: "agile",
      title: "Agile",
      description:
        "Your team works in sprints: cycles, epics, a backlog, reports and views, with extra tools under More.",
    },
  ];
