// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import type { ProjectExpense } from "@/services/costs.service";

/** Amounts arrive as decimal strings ("12.50"); add them as whole cents so totals stay exact. */
export const toCents = (value: string) => Math.round(Number(value) * 100) || 0;
export const fromCents = (cents: number) => (cents / 100).toFixed(2);

export type TCostRow = { label: string; cents: number };

const totals = (expenses: ProjectExpense[], keyOf: (expense: ProjectExpense) => string): TCostRow[] => {
  const sums = new Map<string, number>();
  for (const expense of expenses) sums.set(keyOf(expense), (sums.get(keyOf(expense)) ?? 0) + toCents(expense.amount));
  return [...sums].map(([label, cents]) => ({ label, cents }));
};

/** Spending per category, largest first. */
export const byCategory = (expenses: ProjectExpense[]) =>
  totals(expenses, (expense) => expense.category.trim() || "Uncategorised").sort((a, b) => b.cents - a.cents);

/** Spending per month ("2026-12"), oldest first. */
export const byMonth = (expenses: ProjectExpense[]) =>
  totals(expenses, (expense) => expense.spent_on.slice(0, 7)).sort((a, b) => a.label.localeCompare(b.label));

const cell = (value: string) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** The expenses as CSV, for a spreadsheet. */
export const expensesCsv = (expenses: ProjectExpense[], currency: string) =>
  [
    ["Date", "Category", "Description", `Amount (${currency})`],
    ...expenses.map((expense) => [expense.spent_on, expense.category, expense.description, expense.amount]),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\n");

// Forecast and health

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Math.floor(Date.parse(day) / DAY_MS);
const dayText = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export type TBudgetHealth = {
  spentCents: number;
  plannedCents: number;
  /** Share of the budget spent, in percent. */
  usedPct: number;
  /** Share of the budget period gone by, in percent; null without both dates. */
  elapsedPct: number | null;
  /** Average spend per 30 days so far. */
  monthlyBurnCents: number;
  /** Spend at the end date at the pace so far; null without an end date. */
  forecastCents: number | null;
  /** When the remaining money runs out at the pace so far; null if it lasts (or nothing is spent). */
  runOutDate: string | null;
  status: "over" | "at_risk" | "on_track" | "no_spend";
};

type TPeriod = { planned_amount: string; start_date: string | null; end_date: string | null };

/**
 * How the budget is doing: spend so far, the pace (from the budget's start, else the first expense,
 * up to today or the end date), the forecast at the end date and when the money runs out.
 */
export function budgetHealth(expenses: ProjectExpense[], budget: TPeriod, today: string): TBudgetHealth {
  const plannedCents = toCents(budget.planned_amount);
  const spentCents = expenses.reduce((sum, expense) => sum + toCents(expense.amount), 0);
  const usedPct = plannedCents > 0 ? Math.round((spentCents / plannedCents) * 100) : 0;
  const first = expenses.reduce<string | null>((min, e) => (min === null || e.spent_on < min ? e.spent_on : min), null);
  const start = budget.start_date ?? first;
  const end = budget.end_date;
  const now = end && today > end ? end : today;
  const elapsedPct =
    budget.start_date && end
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round(
              ((dayNumber(now) - dayNumber(budget.start_date) + 1) /
                (dayNumber(end) - dayNumber(budget.start_date) + 1)) *
                100
            )
          )
        )
      : null;
  const daysSoFar = start ? Math.max(1, dayNumber(now) - dayNumber(start) + 1) : 1;
  const dailyCents = spentCents / daysSoFar;
  const forecastCents = end ? Math.round(spentCents + dailyCents * Math.max(0, dayNumber(end) - dayNumber(now))) : null;
  const remaining = plannedCents - spentCents;
  const runOutDay = remaining > 0 && dailyCents > 0 ? dayNumber(now) + Math.ceil(remaining / dailyCents) : null;
  const runOutDate = runOutDay !== null && (!end || runOutDay <= dayNumber(end)) ? dayText(runOutDay) : null;
  const status =
    spentCents === 0
      ? "no_spend"
      : spentCents > plannedCents
        ? "over"
        : (forecastCents !== null ? forecastCents > plannedCents : usedPct >= 80)
          ? "at_risk"
          : "on_track";
  return {
    spentCents,
    plannedCents,
    usedPct,
    elapsedPct,
    monthlyBurnCents: Math.round(dailyCents * 30),
    forecastCents,
    runOutDate,
    status,
  };
}

/** Running total of spend by day, oldest first: one point per day with expenses. */
export function cumulativeSpend(expenses: ProjectExpense[]): { day: string; cents: number }[] {
  let running = 0;
  return byDay(expenses).map(({ label, cents }) => ({ day: label, cents: (running += cents) }));
}

const byDay = (expenses: ProjectExpense[]) =>
  totals(expenses, (expense) => expense.spent_on).sort((a, b) => a.label.localeCompare(b.label));

export type TCategoryPlan = { label: string; plannedCents: number | null; spentCents: number };

/** Budgeted categories in their order with what was spent, then other spending categories, largest first. */
export function categoryPlan(
  expenses: ProjectExpense[],
  budgets: { category: string; amount: string }[]
): TCategoryPlan[] {
  const spent = new Map(byCategory(expenses).map((row) => [row.label.toLowerCase(), row]));
  const planned = budgets.map((budget) => {
    const row = spent.get(budget.category.toLowerCase());
    spent.delete(budget.category.toLowerCase());
    return { label: budget.category, plannedCents: toCents(budget.amount), spentCents: row?.cents ?? 0 };
  });
  return [
    ...planned,
    ...[...spent.values()].map((row) => ({ label: row.label, plannedCents: null, spentCents: row.cents })),
  ];
}

/** The biggest single expenses, largest first. */
export const largestExpenses = (expenses: ProjectExpense[], count = 5) =>
  // oxlint-disable-next-line no-array-sort -- sorting a copy
  [...expenses].sort((a, b) => toCents(b.amount) - toCents(a.amount)).slice(0, count);
