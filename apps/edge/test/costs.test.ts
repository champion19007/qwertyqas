// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors
/* oxlint-disable no-await-in-loop -- operations must be committed in order */

// Budget, cost rates and expenses (Phase 4): Django's rules from app/views/cost.py and
// app/serializers/cost.py, one test per rule.

import { describe, expect, it } from "vitest";
import type { TTestUser } from "./helpers";
import { expectCommitted, expectRejected, op, setupProject, uuid } from "./sync-helpers";

type TProject = Awaited<ReturnType<typeof setupProject>>;

const setBudget = async (p: TProject, actor: TTestUser, fields: Record<string, unknown> = {}) => {
  const budgetId = uuid();
  const result = await p.run(
    actor,
    op("budget", "create", budgetId, { project_id: p.projectId, currency: "eur", planned_amount: "5000", ...fields })
  );
  return { budgetId, result };
};

const addRate = (p: TProject, actor: TTestUser, fields: Record<string, unknown> = {}) =>
  p.run(
    actor,
    op("cost_rate", "create", uuid(), {
      project_id: p.projectId,
      user_id: p.member2.id,
      hourly_rate: "60",
      effective_from: "2026-01-01",
      ...fields,
    })
  );

const addExpense = (p: TProject, actor: TTestUser, fields: Record<string, unknown> = {}) =>
  p.run(
    actor,
    op("expense", "create", uuid(), {
      project_id: p.projectId,
      spent_on: "2026-02-01",
      amount: "120.5",
      description: "Venue deposit",
      ...fields,
    })
  );

describe("budget and costs", () => {
  it("only project admins manage them; members, guests and outsiders do not", async () => {
    const p = await setupProject();
    expectRejected((await setBudget(p, p.member2)).result, 403, "project_admin_required");
    expectRejected((await setBudget(p, p.guest)).result, 403, "project_admin_required");
    expectRejected((await setBudget(p, p.outsider)).result, 403, "not_a_project_member");
    const { result } = await setBudget(p, p.member);
    expect(expectCommitted(result).ops[0]!.op.fields).toMatchObject({ currency: "EUR", planned_amount: "5000.00" });
    expectRejected(await addRate(p, p.member2), 403, "project_admin_required");
    expectRejected(await addExpense(p, p.member2), 403, "project_admin_required");
  });

  it("only project admins see them", async () => {
    const p = await setupProject();
    await setBudget(p, p.member);
    expectCommitted(await addRate(p, p.member));
    expectCommitted(await addExpense(p, p.member));
    for (const [user, count] of [
      [p.member, 1],
      [p.member2, 0],
      [p.guest, 0],
      [p.outsider, 0],
    ] as const) {
      const snapshot = await p.snapshot(user);
      if (!snapshot.ok) throw new Error("snapshot failed");
      const { budget = [], cost_rate = [], expense = [] } = snapshot.value.entities;
      expect([budget.length, cost_rate.length, expense.length]).toEqual([count, count, count]);
    }
  });

  it("one budget per project, never deleted; the currency is fixed once money is recorded", async () => {
    const p = await setupProject();
    const { budgetId } = await setBudget(p, p.member);
    expectRejected((await setBudget(p, p.member)).result, 409, "budget_exists");
    expectRejected(await p.run(p.member, op("budget", "delete", budgetId)), 400, "budget_not_deletable");
    expectRejected((await setBudget(p, p.member, { currency: "EURO" })).result, 400, "invalid_field");
    expectCommitted(await p.run(p.member, op("budget", "update", budgetId, { currency: "usd" })));
    expectCommitted(await addExpense(p, p.member));
    expectRejected(await p.run(p.member, op("budget", "update", budgetId, { currency: "GBP" })), 400, "invalid_field");
    // The amount can always change; it is never negative.
    expectCommitted(await p.run(p.member, op("budget", "update", budgetId, { planned_amount: "7500.25" })));
    expectRejected(
      await p.run(p.member, op("budget", "update", budgetId, { planned_amount: "-1" })),
      400,
      "invalid_field"
    );
  });

  it("a budget has an optional period and planned amounts per category", async () => {
    const p = await setupProject();
    const { budgetId } = await setBudget(p, p.member);
    const set = (fields: Record<string, unknown>) => p.run(p.member, op("budget", "update", budgetId, fields));
    const saved = expectCommitted(
      await set({
        start_date: "2026-01-01",
        end_date: "2026-06-30",
        category_budgets: [{ category: " Travel ", amount: "1200" }],
      })
    );
    expect(saved.ops[0]!.op.fields.category_budgets).toBe('[{"category":"Travel","amount":"1200.00"}]');
    expectRejected(await set({ end_date: "2025-12-31" }), 400, "invalid_field");
    expectRejected(
      await set({
        category_budgets: [
          { category: "Travel", amount: "1" },
          { category: "travel", amount: "2" },
        ],
      }),
      400,
      "invalid_field"
    );
    expectRejected(await set({ category_budgets: [{ category: "Travel", amount: "-5" }] }), 400, "invalid_field");
    expectCommitted(await set({ start_date: null, end_date: null, category_budgets: [] }));
  });

  it("rates and expenses need a budget first", async () => {
    const p = await setupProject();
    expectRejected(await addRate(p, p.member), 400, "budget_required");
    expectRejected(await addExpense(p, p.member), 400, "budget_required");
  });

  it("rates are for active project members, one per person and date, and never edited", async () => {
    const p = await setupProject();
    await setBudget(p, p.member);
    expectRejected(await addRate(p, p.member, { user_id: p.guest.id }), 400, "invalid_field");
    expectRejected(await addRate(p, p.member, { user_id: p.outsider.id }), 400, "invalid_field");
    expectRejected(await addRate(p, p.member, { hourly_rate: "100000001" }), 400, "invalid_field");
    expectRejected(await addRate(p, p.member, { hourly_rate: "1.23456" }), 400, "invalid_field");
    const first = expectCommitted(await addRate(p, p.member, { hourly_rate: "62.5" }));
    expect(first.ops[0]!.op.fields.hourly_rate).toBe("62.5000");
    expectRejected(await addRate(p, p.member), 400, "invalid_field");
    expectCommitted(await addRate(p, p.member, { effective_from: "2026-06-01" }));
    const rateId = first.ops[0]!.op.entityId;
    expectRejected(
      await p.run(p.member, op("cost_rate", "update", rateId, { hourly_rate: "70" })),
      400,
      "invalid_field"
    );
    expectCommitted(await p.run(p.member, op("cost_rate", "delete", rateId)));
  });

  it("expenses are positive, described and not in the future", async () => {
    const p = await setupProject();
    await setBudget(p, p.member);
    for (const fields of [{ amount: "0" }, { amount: "1.005" }, { description: "" }, { spent_on: "2999-01-01" }]) {
      expectRejected(await addExpense(p, p.member, fields), 400, "invalid_field");
    }
    const added = expectCommitted(await addExpense(p, p.member, { amount: 0.01, category: "Travel" }));
    const expenseId = added.ops[0]!.op.entityId;
    expect(added.ops[0]!.op.fields).toMatchObject({ amount: "0.01", category: "Travel" });
    expectCommitted(await p.run(p.member, op("expense", "update", expenseId, { amount: "99.99" })));
    expectCommitted(await p.run(p.member, op("expense", "delete", expenseId)));
  });
});
