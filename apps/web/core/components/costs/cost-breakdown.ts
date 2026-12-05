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
