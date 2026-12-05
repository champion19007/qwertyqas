// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { burndown, sprintPace } from "./burndown";

const sample = (day: string, points: number, done: number) => ({
  day,
  totals: { points: String(points), completed_points: String(done) },
});

describe("burndown", () => {
  const samples = [sample("2026-12-01", 30, 0), sample("2026-12-06", 30, 12), sample("2026-12-11", 32, 30)];

  it("places a sprint's snapshots by date, with an ideal line from the first scope to zero", () => {
    const result = burndown(samples, { start_date: "2026-12-01", end_date: "2026-12-11" });
    expect(result.points.map((point) => [point.x, point.remaining])).toEqual([
      [0, 30],
      [0.5, 18],
      [1, 2],
    ]);
    expect(result.ideal).toEqual({ from: 30, to: 0 });
  });

  it("spaces snapshots evenly and draws no ideal line without sprint dates", () => {
    const result = burndown(samples);
    expect(result.points.map((point) => point.x)).toEqual([0, 0.5, 1]);
    expect(result.ideal).toBeNull();
  });

  it("works out the pace needed, counting today, until the sprint ends", () => {
    expect(sprintPace(10, "2026-12-11", "2026-12-07")).toEqual({ daysLeft: 5, perDay: 2 });
    expect(sprintPace(10, "2026-12-11", "2026-12-12")).toBeNull();
    expect(sprintPace(10, null, "2026-12-07")).toBeNull();
  });
});
