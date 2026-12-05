/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// The workspace portfolio on the edge backend (phase 4), answering the fork's endpoint (Django:
// app/views/portfolio.py) from the synced copy. It only adds things up: the copy already holds
// exactly what Django counts for this person (every work item, goal and board card in projects
// they are a member or admin of; their own time, and everyone's where they are a project admin).

import type { TRow } from "@plane/edge-sync";
import { localToday, matches, page } from "./planning-tools";
import { route, rows } from "./router";
import { scope } from "./routes";
import { EdgeHttpError } from "./session";

const MEMBER = 15;

const ids = (value: unknown): string[] => {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

const countBy = (list: TRow[], key: string) => {
  const counts = new Map<string, number>();
  for (const row of list) counts.set(String(row[key]), (counts.get(String(row[key])) ?? 0) + 1);
  return counts;
};

const isOpen = (item: TRow) => item.state_group !== "completed" && item.state_group !== "cancelled";

route("GET", "/api/workspaces/:slug/portfolio", async (request, context, { slug }) => {
  const s = await scope(context, slug!);
  if (s.workspace.role < MEMBER) {
    throw new EdgeHttpError(403, { detail: "Active workspace membership is required to view the portfolio." });
  }
  const p = request.params;
  const view = p.view ?? "projects";
  if (view !== "projects" && view !== "workload") {
    throw new EdgeHttpError(400, { view: [`"${view}" is not a valid choice.`] });
  }
  const today = localToday(p.time_zone);

  // Projects this person is an admin or member of, not archived.
  const memberships = await rows(s.copy, "SELECT project_id, role FROM project_members WHERE user_id = ?", s.me.id);
  const roles = new Map(
    memberships.filter((m) => Number(m.role) >= MEMBER).map((m) => [String(m.project_id), Number(m.role)])
  );
  const projects = (await rows(s.copy, "SELECT * FROM projects WHERE archived_at IS NULL ORDER BY name, id")).filter(
    (project) => roles.has(String(project.id))
  );
  const projectIds = new Set(projects.map((project) => String(project.id)));
  const items = (
    await rows(
      s.copy,
      `SELECT w.id, w.project_id, w.target_date, w.assignee_ids, w.label_ids, st.state_group
       FROM work_items w LEFT JOIN states st ON st.id = w.state_id WHERE w.archived_at IS NULL`
    )
  ).filter((item) => projectIds.has(String(item.project_id)));
  const isOverdue = (item: TRow) => typeof item.target_date === "string" && item.target_date < today;

  if (view === "workload") {
    const names = new Map((await context.api.members(slug!).catch(() => [])).map((m) => [m.userId, m.displayName]));
    const people = new Map<string, { open: Set<string>; overdue: Set<string>; projects: Set<string> }>();
    for (const item of items.filter(isOpen)) {
      for (const userId of ids(item.assignee_ids)) {
        const person = people.get(userId) ?? { open: new Set(), overdue: new Set(), projects: new Set() };
        person.open.add(String(item.id));
        if (isOverdue(item)) person.overdue.add(String(item.id));
        person.projects.add(String(item.project_id));
        people.set(userId, person);
      }
    }
    const workload = [...people.entries()]
      .map(([userId, person]) => ({
        member_id: userId,
        member_name: names.get(userId) ?? "",
        open_items: person.open.size,
        overdue_items: person.overdue.size,
        project_count: person.projects.size,
      }))
      .filter((row) => matches(row.member_name, p.search));
    workload.sort((a, b) => b.open_items - a.open_items || a.member_id.localeCompare(b.member_id));
    return { ...page(workload, p), view, today };
  }

  const goals = (await rows(s.copy, "SELECT project_id, status FROM goals WHERE status <> 'archived'")).filter((g) =>
    projectIds.has(String(g.project_id))
  );
  // Risks are work items labelled "Risk" (any case); open until completed or cancelled.
  const riskLabels = new Set(
    (await rows(s.copy, "SELECT id FROM labels WHERE lower(name) = 'risk'")).map((label) => String(label.id))
  );
  const risks = items.filter(isOpen).filter((item) => ids(item.label_ids).some((id) => riskLabels.has(id)));

  const counts = {
    items: countBy(items, "project_id"),
    completed: countBy(
      items.filter((item) => item.state_group === "completed"),
      "project_id"
    ),
    overdue: countBy(items.filter(isOpen).filter(isOverdue), "project_id"),
    goals: countBy(goals, "project_id"),
    achieved: countBy(
      goals.filter((goal) => goal.status === "achieved"),
      "project_id"
    ),
    risks: countBy(risks, "project_id"),
  };
  const results = projects
    .filter((project) => matches(project.name, p.search) || matches(project.identifier, p.search))
    .map((project) => {
      const id = String(project.id);
      return {
        id,
        name: String(project.name),
        identifier: String(project.identifier),
        work_items: counts.items.get(id) ?? 0,
        completed_items: counts.completed.get(id) ?? 0,
        overdue_items: counts.overdue.get(id) ?? 0,
        goal_count: counts.goals.get(id) ?? 0,
        achieved_goals: counts.achieved.get(id) ?? 0,
        open_risks: counts.risks.get(id) ?? 0,
      };
    });
  return { ...page(results, p), view, today };
});
