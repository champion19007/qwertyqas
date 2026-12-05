/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Budget and expenses on the edge backend (phase 4), answering the fork's endpoints
// (Django: app/views/cost.py) from the synced copy. Only project admins' copies hold them.

import type { TRow } from "@plane/edge-sync";
import { localToday, matches, MEMBER_REQUIRED, page } from "./planning-tools";
import { one, route, rows, write, writeExplained } from "./router";
import { bodyOf, scope, type TScope } from "./routes";
import { EdgeHttpError } from "./session";

const P = "/api/workspaces/:slug/projects/:projectId";
const ADMIN = 20;
const MEMBER = 15;
const ADMINS_ONLY = "Only project administrators can manage budgets and expenses.";

const MESSAGES = {
  codes: {
    member_required: MEMBER_REQUIRED,
    not_a_project_member: MEMBER_REQUIRED,
    project_admin_required: ADMINS_ONLY,
    budget_required: "Set the budget currency before adding expenses.",
    budget_exists: "This project already has a budget. Reload and try again.",
  },
  fields: {
    currency: "Use a three-letter currency code. It cannot change while expenses exist.",
    planned_amount: "Enter an amount from 0 to 1000000000000 with at most 2 decimal places.",
    end_date: "The budget must end on or after the day it starts.",
    category_budgets: "Give each category a unique name and an amount of 0 or more, up to 30 categories.",
    spent_on: "An actual expense cannot be dated in the future.",
    amount: "Enter an amount from 0.01 to 1000000000000 with at most 2 decimal places.",
    category: "Ensure this field has no more than 80 characters.",
    description: "Describe the expense in up to 2000 characters.",
  },
};

const save = (...args: Parameters<typeof write>) => writeExplained(MESSAGES, ...args);

/** cost.py cost_context: project admins only. */
const adminScope = async (context: Parameters<typeof scope>[0], slug: string, projectId: string) => {
  const s = await scope(context, slug);
  const membership = await one(
    s.copy,
    "SELECT role FROM project_members WHERE project_id = ? AND user_id = ?",
    projectId,
    s.me.id
  );
  const role = Number(membership?.role ?? 0);
  if (role < MEMBER) throw new EdgeHttpError(403, { detail: MEMBER_REQUIRED });
  if (role < ADMIN) throw new EdgeHttpError(403, { detail: ADMINS_ONLY });
  return s;
};

// Exact money

/** A decimal string as a whole number of 1/10^places units: "12.5" with 2 places is 1250n. */
export const scaled = (value: unknown, places: number) => {
  const [whole = "0", fraction = ""] = String(value ?? "0")
    .trim()
    .replace(/^-/, "")
    .split(".");
  const units =
    BigInt(whole || "0") * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, "0").slice(0, places) || "0");
  return String(value ?? "")
    .trim()
    .startsWith("-")
    ? -units
    : units;
};

/** Cents as "123.45". */
export const money = (cents: bigint) => {
  const abs = cents < 0n ? -cents : cents;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
  return cents < 0n ? `-${text}` : text;
};

// Report

const isDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

/** CostFilters: optional start and end dates, start not after end. */
const rangeOf = (params: Record<string, string | undefined>) => {
  const range: { start_date?: string; end_date?: string } = {};
  for (const key of ["start_date", "end_date"] as const) {
    const value = params[key];
    if (value === undefined || value === "") continue;
    if (!isDay(value)) throw new EdgeHttpError(400, { [key]: ["Enter a valid date."] });
    range[key] = value;
  }
  if (range.start_date && range.end_date && range.start_date > range.end_date) {
    throw new EdgeHttpError(400, { non_field_errors: ["Start date must be on or before end date."] });
  }
  return range;
};

const within = (day: unknown, range: ReturnType<typeof rangeOf>) =>
  (!range.start_date || String(day) >= range.start_date) && (!range.end_date || String(day) <= range.end_date);

const budgetOf = (s: TScope, projectId: string) => one(s.copy, "SELECT * FROM budgets WHERE project_id = ?", projectId);

const toBudget = (row: TRow) => ({
  id: String(row.id),
  currency: String(row.currency),
  planned_amount: String(row.planned_amount),
  start_date: row.start_date ? String(row.start_date) : null,
  end_date: row.end_date ? String(row.end_date) : null,
  category_budgets: JSON.parse(String(row.category_budgets ?? "[]")) as { category: string; amount: string }[],
});

route("GET", `${P}/budget`, async (request, context, { slug, projectId }) => {
  const s = await adminScope(context, slug!, projectId!);
  const range = rangeOf(request.params);
  const budget = await budgetOf(s, projectId!);
  if (!budget) return { budget: null, summary: null };

  const expenseUnits = (await rows(s.copy, "SELECT spent_on, amount FROM expenses WHERE project_id = ?", projectId))
    .filter((row) => within(row.spent_on, range))
    .reduce((sum, row) => sum + scaled(row.amount, 2), 0n);
  return {
    budget: toBudget(budget),
    summary: {
      expense_cost: money(expenseUnits),
      remaining: money(scaled(budget.planned_amount, 2) - expenseUnits),
      start_date: range.start_date ?? null,
      end_date: range.end_date ?? null,
    },
  };
});

/** Sets the budget: creates it the first time, then changes it. */
route("POST", `${P}/budget`, async (request, context, { slug, projectId }) => {
  const s = await adminScope(context, slug!, projectId!);
  const input = bodyOf(request.body);
  const fields: Record<string, unknown> = {};
  for (const key of ["currency", "planned_amount", "start_date", "end_date", "category_budgets"])
    if (key in input) fields[key] = input[key];
  const existing = await budgetOf(s, projectId!);
  if (existing) await save(context, s.copy, "budget", "update", String(existing.id), fields);
  else await save(context, s.copy, "budget", "create", context.newId(), { ...fields, project_id: projectId });
  return toBudget((await budgetOf(s, projectId!))!);
});

// Expenses

const toExpense = (row: TRow) => ({
  id: String(row.id),
  spent_on: String(row.spent_on),
  amount: String(row.amount),
  category: String(row.category ?? ""),
  description: String(row.description),
});

const expenseFields = (body: unknown, timeZone: string | undefined) => {
  const input = bodyOf(body);
  const fields: Record<string, unknown> = {};
  for (const key of ["spent_on", "amount", "category", "description"]) if (key in input) fields[key] = input[key];
  // The person's own date, as Django checks it; the server allows today anywhere on earth.
  if (isDay(fields.spent_on) && fields.spent_on > localToday(timeZone)) {
    throw new EdgeHttpError(400, { spent_on: [MESSAGES.fields.spent_on] });
  }
  return fields;
};

const expenseRow = async (s: TScope, projectId: string, id: string) => {
  const row = await one(s.copy, "SELECT * FROM expenses WHERE id = ? AND project_id = ?", id, projectId);
  if (!row) throw new EdgeHttpError(404, { detail: "Not found." });
  return row;
};

route("GET", `${P}/expenses`, async (request, context, { slug, projectId }) => {
  const s = await adminScope(context, slug!, projectId!);
  const range = rangeOf(request.params);
  const list = (
    await rows(
      s.copy,
      "SELECT * FROM expenses WHERE project_id = ? ORDER BY spent_on DESC, created_at DESC, id",
      projectId
    )
  ).filter(
    (row) =>
      within(row.spent_on, range) &&
      matches(row.description, request.params.search) &&
      (request.params.category === undefined ||
        String(row.category ?? "").toLowerCase() === request.params.category.toLowerCase())
  );
  const result = page(list, request.params);
  return { ...result, results: result.results.map(toExpense) };
});

route("POST", `${P}/expenses`, async (request, context, { slug, projectId }) => {
  const s = await adminScope(context, slug!, projectId!);
  if (!(await budgetOf(s, projectId!))) {
    throw new EdgeHttpError(400, { detail: "Set the budget currency before adding expenses." });
  }
  const id = context.newId();
  const fields = expenseFields(request.body, request.params.time_zone);
  await save(context, s.copy, "expense", "create", id, { ...fields, project_id: projectId });
  return toExpense(await expenseRow(s, projectId!, id));
});

route("PATCH", `${P}/expenses/:id`, async (request, context, { slug, projectId, id }) => {
  const s = await adminScope(context, slug!, projectId!);
  await expenseRow(s, projectId!, id!);
  const fields = expenseFields(request.body, request.params.time_zone);
  if (Object.keys(fields).length > 0) await save(context, s.copy, "expense", "update", id!, fields);
  return toExpense(await expenseRow(s, projectId!, id!));
});

route("DELETE", `${P}/expenses/:id`, async (_r, context, { slug, projectId, id }) => {
  const s = await adminScope(context, slug!, projectId!);
  await expenseRow(s, projectId!, id!);
  await save(context, s.copy, "expense", "delete", id!);
  return null;
});
