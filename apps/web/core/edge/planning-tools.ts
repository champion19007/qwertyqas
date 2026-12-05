/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Shared by the planning tools on edge (goals, ideas): Django's planning.py membership
// check, paging, and the work items they link to.

import type { TRow } from "@plane/edge-sync";
import { one, rows } from "./router";
import type { TScope } from "./routes";
import { EdgeHttpError } from "./session";

const ADMIN = 20;
const MEMBER = 15;

/** The date today in the person's time zone, as YYYY-MM-DD. */
export const localToday = (timeZone: string | undefined, now = new Date()) => {
  try {
    // en-CA formats dates as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", timeZone ? { timeZone } : {}).format(now);
  } catch {
    throw new EdgeHttpError(400, { time_zone: ["Choose a valid IANA timezone."] });
  }
};

export const MEMBER_REQUIRED = "You must be an active workspace and project member to use this feature.";

/** planning.py get_context: project admins and members only. Returns the project role. */
export const planningRole = async (s: TScope, projectId: string) => {
  const membership = await one(
    s.copy,
    "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?",
    projectId,
    s.me.id
  );
  const role = Number(membership?.role ?? 0);
  if (role < MEMBER) throw new EdgeHttpError(403, { detail: MEMBER_REQUIRED });
  return role;
};

/** planning.py check_edit: a project admin or the creator. */
export const canEdit = (row: TRow, s: TScope, role: number) => role >= ADMIN || row.created_by === s.me.id;

export const iso = (seconds: unknown) => new Date(Number(seconds) * 1000).toISOString();

export const ids = (value: unknown): string[] => {
  try {
    const parsed: unknown = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
};

/** The project's work items as Django's PlanningWorkItemSerializer shows them, newest first. */
export const workItemsById = async (s: TScope, projectId: string) => {
  const found = await rows(
    s.copy,
    `SELECT w.id, w.name, w.sequence_id, p.identifier, st.state_group FROM work_items w
     JOIN projects p ON p.id = w.project_id LEFT JOIN states st ON st.id = w.state_id
     WHERE w.project_id = ? ORDER BY w.created_at DESC, w.id`,
    projectId
  );
  return new Map(
    found.map((row) => [
      String(row.id),
      {
        id: String(row.id),
        name: String(row.name),
        identifier: `${String(row.identifier)}-${String(row.sequence_id)}`,
        completed: row.state_group === "completed",
      },
    ])
  );
};

export type TItems = Awaited<ReturnType<typeof workItemsById>>;

/** PlanningFilters: page (from 1), page_size (1-200, default 50). */
export const page = <T>(list: T[], params: Record<string, string | undefined>) => {
  const number = Number(params.page ?? 1);
  const size = Number(params.page_size ?? 50);
  if (!Number.isInteger(number) || number < 1) throw new EdgeHttpError(400, { page: ["Enter a valid page."] });
  if (!Number.isInteger(size) || size < 1 || size > 200) {
    throw new EdgeHttpError(400, { page_size: ["Choose a page size from 1 to 200."] });
  }
  const offset = (number - 1) * size;
  return {
    results: list.slice(offset, offset + size),
    count: list.length,
    next_page: offset + size < list.length ? number + 1 : null,
  };
};

/** Django's icontains. */
export const matches = (text: unknown, search: string | undefined) =>
  !search || String(text).toLocaleLowerCase().includes(search.toLocaleLowerCase());

/** HTML for a work item made from a plain-text description (Django: escape, newlines as <br>). */
export const descriptionHtml = (text: unknown) =>
  `<p>${String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;")
    .replaceAll("\n", "<br>")}</p>`;
