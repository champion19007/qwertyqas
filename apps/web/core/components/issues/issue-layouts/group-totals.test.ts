// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { groupTotals, pointsOf, resultsLabel } from "./group-totals";

describe("list group and kanban column totals", () => {
  it("reads numeric estimates as points and anything else as 0", () => {
    expect([pointsOf("3"), pointsOf("0.5"), pointsOf("M"), pointsOf(undefined), pointsOf(""), pointsOf("-1")]).toEqual([
      3, 0.5, 0, 0, 0, 0,
    ]);
  });

  it("adds up points and counts done items", () => {
    expect(
      groupTotals([
        { done: true, points: 0.1 },
        { done: false, points: 0.2 },
        { done: true, points: 0 },
      ])
    ).toEqual({ points: 0.3, done: 2 });
    expect(groupTotals([])).toEqual({ points: 0, done: 0 });
  });

  it("says how many results are showing", () => {
    expect(resultsLabel(8, 8)).toBe("Showing 1–8 of 8 results");
    expect(resultsLabel(1, 1)).toBe("Showing 1–1 of 1 result");
    expect(resultsLabel(50, 120)).toBe("Showing 1–50 of 120 results");
    expect(resultsLabel(0, 0)).toBe("No results");
  });
});
