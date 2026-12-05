// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { daysUntil, goalHealth } from "./goal-health";

const today = new Date("2026-12-05T15:00:00");
const work = (done: number, total: number) =>
  Array.from({ length: total }, (_, index) => ({ id: `${index}`, name: "", identifier: "", completed: index < done }));

describe("goal health", () => {
  it("counts whole days from today", () => {
    expect(daysUntil("2026-12-05", today)).toBe(0);
    expect(daysUntil("2026-12-19", today)).toBe(14);
    expect(daysUntil("2026-12-04", today)).toBe(-1);
  });

  it("reads status first, then the date and progress", () => {
    expect(goalHealth({ status: "achieved", target_date: "2026-01-01", work_items: [] }, today)).toBe("achieved");
    expect(goalHealth({ status: "archived", target_date: null, work_items: [] }, today)).toBe("archived");
    expect(goalHealth({ status: "active", target_date: null, work_items: [] }, today)).toBe("no_date");
    expect(goalHealth({ status: "active", target_date: "2026-12-04", work_items: work(4, 4) }, today)).toBe("overdue");
    // Under two weeks left with less than half done.
    expect(goalHealth({ status: "active", target_date: "2026-12-19", work_items: work(1, 4) }, today)).toBe("at_risk");
    expect(goalHealth({ status: "active", target_date: "2026-12-19", work_items: work(2, 4) }, today)).toBe("on_track");
    expect(goalHealth({ status: "active", target_date: "2026-12-20", work_items: work(0, 4) }, today)).toBe("on_track");
  });
});
