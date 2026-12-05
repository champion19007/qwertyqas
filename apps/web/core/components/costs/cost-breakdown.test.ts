// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { byCategory, byMonth, expensesCsv, toCents } from "./cost-breakdown";

const expense = (spent_on: string, amount: string, category: string, description = "x") => ({
  id: spent_on + amount,
  spent_on,
  amount,
  category,
  description,
});

describe("cost breakdown", () => {
  const list = [
    expense("2026-11-03", "0.10", "Hosting"),
    expense("2026-11-20", "0.20", "Hosting"),
    expense("2026-12-01", "100.00", "Design"),
    expense("2026-12-02", "5", " "),
  ];

  it("adds amounts exactly, in cents", () => {
    expect(toCents("0.1") + toCents("0.2")).toBe(30);
    expect(toCents("not a number")).toBe(0);
  });

  it("groups by category (largest first) and by month (oldest first)", () => {
    expect(byCategory(list)).toEqual([
      { label: "Design", cents: 10000 },
      { label: "Uncategorised", cents: 500 },
      { label: "Hosting", cents: 30 },
    ]);
    expect(byMonth(list)).toEqual([
      { label: "2026-11", cents: 30 },
      { label: "2026-12", cents: 10500 },
    ]);
  });

  it("writes CSV, quoting commas and quotes", () => {
    expect(expensesCsv([expense("2026-12-01", "9.99", "Tools", 'Figma, "pro"')], "USD")).toBe(
      'Date,Category,Description,Amount (USD)\n2026-12-01,Tools,"Figma, ""pro""",9.99'
    );
  });
});
