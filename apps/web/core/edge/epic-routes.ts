/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Every epic in the workspace for the Epics page, read from the synced copy: an epic is an agile
// work item of kind "epic", and its stories are the items that list it in their epic_ids (the
// same link the agile item details count). Points and done points use the shared totals code.

import { agileTotals, TOTALS_SELECT, type TRow } from "@plane/edge-sync";
import { ids, iso } from "./planning-tools";
import { route, rows } from "./router";
import { scope } from "./routes";
import { EdgeHttpError } from "./session";

const MEMBER = 15;

route("GET", "/api/workspaces/:slug/epics", async (_request, context, { slug }) => {
  const s = await scope(context, slug!);
  if (s.workspace.role < MEMBER) {
    throw new EdgeHttpError(403, { detail: "Active workspace membership is required to view epics." });
  }
  // Projects this person is a member or admin of, not archived.
  const mine = new Set(
    (await rows(s.copy, "SELECT project_id FROM project_members WHERE user_id = ? AND role >= ?", s.me.id, MEMBER)).map(
      (row) => String(row.project_id)
    )
  );
  const projects = (
    await rows(s.copy, "SELECT id, name, identifier FROM projects WHERE archived_at IS NULL ORDER BY name, id")
  ).filter((project) => mine.has(String(project.id)));
  const visible = new Set(projects.map((project) => String(project.id)));

  const epics = (
    await rows(
      s.copy,
      `SELECT w.id, w.name, w.project_id, w.sequence_id, w.assignee_ids, w.label_ids, w.target_date, w.updated_at,
         p.identifier, st.name AS state_name, st.state_group
       FROM agile_items a JOIN work_items w ON w.id = a.id JOIN projects p ON p.id = w.project_id
       LEFT JOIN states st ON st.id = w.state_id
       WHERE a.kind = 'epic' AND w.archived_at IS NULL ORDER BY w.sequence_id, w.id`
    )
  ).filter((epic) => visible.has(String(epic.project_id)));

  // Each epic's stories, with what the totals need.
  const linked = await rows(
    s.copy,
    `SELECT e.value AS epic_id, t.* FROM (${TOTALS_SELECT} WHERE w.archived_at IS NULL) t
     JOIN agile_items l ON l.id = t.id, json_each(l.epic_ids) e`
  );
  const storiesOf = new Map<string, TRow[]>();
  for (const row of linked) {
    const list = storiesOf.get(String(row.epic_id)) ?? [];
    list.push(row);
    storiesOf.set(String(row.epic_id), list);
  }

  const labels = (await rows(s.copy, "SELECT id, name, color, project_id FROM labels ORDER BY name, id")).filter(
    (label) => visible.has(String(label.project_id))
  );
  const members = (await context.api.members(slug!).catch(() => [])).map((member) => ({
    id: member.userId,
    name: member.displayName,
  }));

  return {
    projects: projects.map((project) => ({
      id: String(project.id),
      name: String(project.name),
      identifier: String(project.identifier),
    })),
    members,
    labels: labels.map((label) => ({ id: String(label.id), name: String(label.name), color: String(label.color) })),
    epics: epics.map((epic) => {
      const totals = agileTotals(storiesOf.get(String(epic.id)) ?? [], []);
      return {
        id: String(epic.id),
        key: `${String(epic.identifier)}-${String(epic.sequence_id)}`,
        name: String(epic.name),
        project_id: String(epic.project_id),
        state_name: String(epic.state_name ?? ""),
        state_group: String(epic.state_group ?? "backlog"),
        owner_ids: ids(epic.assignee_ids),
        label_ids: ids(epic.label_ids),
        target_date: (epic.target_date as string | null) ?? null,
        updated_at: iso(epic.updated_at),
        stories: totals.total,
        completed_stories: totals.completed,
        points: Number(totals.points),
        completed_points: Number(totals.completed_points),
      };
    }),
  };
});
