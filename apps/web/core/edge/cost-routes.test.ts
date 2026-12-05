/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { handleEdgeRequest, toEdgeRequest } from "./adapter";
import { money, scaled } from "./cost-routes";
import type { TEdgeContext } from "./router";
import { createTestEdge } from "./test-utils";

const call = async (context: TEdgeContext, method: string, url: string, body?: unknown) => {
  const [status, data] = await handleEdgeRequest(
    toEdgeRequest({ method, url, data: body === undefined ? undefined : JSON.stringify(body), params: undefined }),
    context
  );
  return { status, data: data as Record<string, unknown> };
};

const setup = async () => {
  const edge = await createTestEdge();
  const project = await call(edge.context, "POST", "/api/workspaces/acme/projects/", {
    name: "Launch",
    identifier: "LCH",
  });
  const base = `/api/workspaces/acme/projects/${String(project.data.id)}`;
  return { ...edge, base };
};

describe("exact money", () => {
  it("reads decimals exactly and writes cents", () => {
    expect(scaled("12.5", 2)).toBe(1250n);
    expect(scaled("-0.25", 4)).toBe(-2500n);
    expect(scaled("999999999999.99", 2)).toBe(99999999999999n);
    expect(money(123_456n)).toBe("1234.56");
    expect(money(5n)).toBe("0.05");
    expect(money(-4050n)).toBe("-40.50");
  });
});

describe("budget and costs on edge", () => {
  it("sets the budget once, then changes it", async () => {
    const { context, base } = await setup();
    const empty = await call(context, "GET", `${base}/budget/`);
    expect(empty.data).toEqual({ budget: null, summary: null });
    const set = await call(context, "POST", `${base}/budget/`, { currency: "eur", planned_amount: "5000.00" });
    expect(set.data).toMatchObject({ currency: "EUR", planned_amount: "5000.00" });
    const changed = await call(context, "POST", `${base}/budget/`, { currency: "EUR", planned_amount: "6000.00" });
    expect(changed.data).toMatchObject({ id: set.data.id, planned_amount: "6000.00" });
  });

  it("keeps the budget period and category budgets, and filters expenses by category", async () => {
    const { context, base } = await setup();
    const budget = await call(context, "POST", `${base}/budget/`, {
      currency: "EUR",
      planned_amount: "900.00",
      start_date: "2026-01-01",
      end_date: "2026-03-31",
      category_budgets: [{ category: "Venue", amount: "500" }],
    });
    expect(budget.data).toMatchObject({
      start_date: "2026-01-01",
      end_date: "2026-03-31",
      category_budgets: [{ category: "Venue", amount: "500" }],
    });
    await Promise.all(
      [
        ["Venue", "Hall"],
        ["venue", "Stage"],
        ["Food", "Lunch"],
      ].map(([category, description]) =>
        call(context, "POST", `${base}/expenses/`, { spent_on: "2026-01-05", amount: "10.00", category, description })
      )
    );
    const venue = await call(context, "GET", `${base}/expenses/?category=VENUE`);
    expect(new Set((venue.data.results as { description: string }[]).map((e) => e.description))).toEqual(
      new Set(["Hall", "Stage"])
    );
  });

  it("reports expenses within the chosen dates", async () => {
    const { context, base } = await setup();
    await call(context, "POST", `${base}/budget/`, { currency: "EUR", planned_amount: "100.00" });
    await call(context, "POST", `${base}/expenses/`, {
      spent_on: "2026-02-10",
      amount: "120.00",
      category: "Venue",
      description: "Hall",
    });
    await call(context, "POST", `${base}/expenses/`, {
      spent_on: "2026-01-15",
      amount: "20.50",
      category: "Travel",
      description: "Train",
    });

    const all = await call(context, "GET", `${base}/budget/`);
    expect(all.data.summary).toEqual({
      expense_cost: "140.50",
      remaining: "-40.50",
      start_date: null,
      end_date: null,
    });
    const january = await call(context, "GET", `${base}/budget/?start_date=2026-01-01&end_date=2026-01-31`);
    expect(january.data.summary).toMatchObject({ expense_cost: "20.50", remaining: "79.50" });
    const backwards = await call(context, "GET", `${base}/budget/?start_date=2026-02-01&end_date=2026-01-01`);
    expect(backwards.status).toBe(400);
  });

  it("lists, edits and removes expenses", async () => {
    const { context, base } = await setup();
    const early = await call(context, "POST", `${base}/expenses/`, {
      spent_on: "2026-01-15",
      amount: "1.00",
      category: "",
      description: "Too early",
    });
    expect(early).toEqual({ status: 400, data: { detail: "Set the budget currency before adding expenses." } });
    await call(context, "POST", `${base}/budget/`, { currency: "EUR", planned_amount: "100.00" });
    const future = await call(context, "POST", `${base}/expenses/`, {
      spent_on: "2999-01-01",
      amount: "1.00",
      description: "Later",
    });
    expect(future.data).toEqual({ spent_on: ["An actual expense cannot be dated in the future."] });
    const expense = await call(context, "POST", `${base}/expenses/`, {
      spent_on: "2026-01-15",
      amount: "20.50",
      category: "Travel",
      description: "Train to the venue",
    });
    const expenseId = String(expense.data.id);
    await call(context, "PATCH", `${base}/expenses/${expenseId}/`, { amount: "25.00" });
    const listed = await call(context, "GET", `${base}/expenses/?search=venue`);
    expect(listed.data).toMatchObject({ count: 1, results: [{ amount: "25.00", category: "Travel" }] });
    expect((await call(context, "DELETE", `${base}/expenses/${expenseId}/`)).status).toBe(204);
  });
});
