/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// The workspace Status page (who is working on what), read from the synced copy: every open or
// done story in projects this person belongs to, with its state, owners, labels and epic, plus
// the projects, members, labels, states and epics the page filters by. Cancelled work is left out.

import { ids } from "./planning-tools";
import { route, rows } from "./router";
import { scope } from "./routes";
import { EdgeHttpError } from "./session";

const MEMBER = 15;

/** Shortcut's story types, from the agile kind: issues are bugs, tasks are chores, the rest features. */
const typeOf = (kind: unknown, parentId: unknown) => {
  if (kind === "issue") return "bug";
  if (kind === "task" || (kind == null && parentId)) return "chore";
  return "feature";
};

route("GET", "/api/workspaces/:slug/status", async (_request, context, { slug }) => {
  const s = await scope(context, slug!);
  if (s.workspace.role < MEMBER) {
    throw new EdgeHttpError(403, { detail: "Active workspace membership is required to view status." });
  }
  const mine = new Set(
    (await rows(s.copy, "SELECT project_id FROM project_members WHERE user_id = ? AND role >= ?", s.me.id, MEMBER)).map(
      (row) => String(row.project_id)
    )
  );
  const projects = (
    await rows(s.copy, "SELECT id, name, identifier FROM projects WHERE archived_at IS NULL ORDER BY name, id")
  ).filter((project) => mine.has(String(project.id)));
  const visible = new Set(projects.map((project) => String(project.id)));
  const inVisible = <T extends { project_id?: unknown }>(list: T[]) =>
    list.filter((row) => visible.has(String(row.project_id)));

  const items = inVisible(
    await rows(
      s.copy,
      `SELECT w.id, w.name, w.project_id, w.sequence_id, w.parent_id, w.priority, w.target_date, w.assignee_ids,
         w.label_ids, w.updated_at, w.state_id, p.identifier, st.name AS state_name, st.state_group,
         a.kind, a.epic_ids
       FROM work_items w JOIN projects p ON p.id = w.project_id JOIN states st ON st.id = w.state_id
       LEFT JOIN agile_items a ON a.id = w.id
       WHERE w.archived_at IS NULL AND st.state_group != 'cancelled'
       ORDER BY w.sort_order, w.id`
    )
  );
  const children = new Map<string, { done: number; total: number }>();
  for (const item of items) {
    if (!item.parent_id) continue;
    const counts = children.get(String(item.parent_id)) ?? { done: 0, total: 0 };
    counts.total += 1;
    if (item.state_group === "completed") counts.done += 1;
    children.set(String(item.parent_id), counts);
  }
  const epics = items.filter((item) => item.kind === "epic");
  const epicIds = new Set(epics.map((epic) => String(epic.id)));
  const labels = inVisible(await rows(s.copy, "SELECT id, name, color, project_id FROM labels ORDER BY name, id"));
  const states = inVisible(
    await rows(
      s.copy,
      "SELECT id, name, state_group, project_id FROM states WHERE is_triage = 0 ORDER BY sort_order, id"
    )
  );
  const members = (await context.api.members(slug!).catch(() => [])).map((member) => ({
    id: member.userId,
    name: member.displayName,
  }));

  return {
    projects: projects.map((project) => ({ id: String(project.id), name: String(project.name) })),
    members,
    labels: labels.map((label) => ({ id: String(label.id), name: String(label.name), color: String(label.color) })),
    states: states.map((state) => ({
      id: String(state.id),
      name: String(state.name),
      group: String(state.state_group),
      project_id: String(state.project_id),
    })),
    epics: epics.map((epic) => ({ id: String(epic.id), name: String(epic.name) })),
    items: items
      .filter((item) => item.kind !== "epic")
      .map((item) => {
        const counts = children.get(String(item.id)) ?? { done: 0, total: 0 };
        return {
          id: String(item.id),
          key: `${String(item.identifier)}-${String(item.sequence_id)}`,
          name: String(item.name),
          project_id: String(item.project_id),
          type: typeOf(item.kind, item.parent_id),
          priority: String(item.priority ?? "none"),
          target_date: (item.target_date as string | null) ?? null,
          owner_ids: ids(item.assignee_ids),
          label_ids: ids(item.label_ids),
          state_id: String(item.state_id),
          state_name: String(item.state_name),
          state_group: String(item.state_group),
          epic_ids: ids(item.epic_ids).filter((id) => epicIds.has(id)),
          subtasks_done: counts.done,
          subtasks_total: counts.total,
        };
      }),
  };
});
