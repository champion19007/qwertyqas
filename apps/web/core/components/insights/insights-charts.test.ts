import { describe, expect, it } from "vitest";
import {
  ganttRows,
  insightsCsvRows,
  leadTimeBuckets,
  stackedAreas,
  type TFlowDay,
  type TInsights,
} from "./insights-charts";

const day = (date: string, counts: Partial<TFlowDay>): TFlowDay => ({
  date,
  backlog: 0,
  unstarted: 0,
  started: 0,
  completed: 0,
  cancelled: 0,
  ...counts,
});

describe("stackedAreas", () => {
  it("stacks each group on the ones below it, scaled to the busiest day", () => {
    const flow = [day("2026-09-07", { backlog: 2, started: 2 }), day("2026-09-08", { backlog: 1, completed: 1 })];
    // Order: completed, cancelled, started, unstarted, backlog. The busiest day has 4 items.
    expect(stackedAreas(flow, 100, 40)).toEqual([
      "M0,40L100,30L100,40L0,40Z",
      "M0,40L100,30L100,30L0,40Z",
      "M0,20L100,30L100,30L0,40Z",
      "M0,20L100,30L100,30L0,20Z",
      "M0,0L100,20L100,30L0,20Z",
    ]);
  });

  it("spans one day across the width and draws nothing without days", () => {
    expect(stackedAreas([day("2026-09-07", { backlog: 1 })], 10, 10).at(-1)).toBe("M0,0L10,0L10,10L0,10Z");
    expect(stackedAreas([], 10, 10)).toEqual([]);
  });
});

describe("insightsCsvRows", () => {
  it("puts completed work, cumulative flow and time in state in one sheet", () => {
    const insights = {
      completed_items: [{ key: "ALP-1", name: "Ship", created_at: 1757203200, completed_at: 1757289600, lead_days: 1 }],
      flow: [day("2026-09-07", { started: 1 })],
      time_in_state: [{ state: "Review", average: 2.5, median: 2, stays: 3 }],
    } as TInsights;
    expect(insightsCsvRows(insights)).toEqual([
      ["Work item", "Title", "Created", "Completed", "Lead time (days)"],
      ["ALP-1", "Ship", "2025-09-07", "2025-09-08", 1],
      [],
      ["Day", "Backlog", "To do", "In progress", "Done", "Cancelled"],
      ["2026-09-07", 0, 0, 1, 0, 0],
      [],
      ["State", "Average days", "Median days", "Stays"],
      ["Review", 2.5, 2, 3],
    ]);
  });
});

const cycle = (name: string, start_date: string | null, end_date: string | null, completed = 0, scope = 0) => ({
  name,
  start_date,
  end_date,
  completed,
  scope,
});

describe("gantt rows", () => {
  it("lays dated cycles across the span, end day included, with today marked", () => {
    const gantt = ganttRows(
      [
        cycle("B", "2026-12-08", "2026-12-14", 1, 4),
        cycle("A", "2026-12-01", "2026-12-07"),
        cycle("No dates", null, null),
      ],
      "2026-12-08"
    );
    expect(gantt?.rows.map((row) => [row.name, row.left, row.width, row.done])).toEqual([
      ["A", 0, 50, 0],
      ["B", 50, 50, 25],
    ]);
    expect([gantt?.from, gantt?.to, gantt?.today]).toEqual(["2026-12-01", "2026-12-14", 50]);
  });

  it("leaves today out past the span and returns null without dated cycles", () => {
    expect(ganttRows([cycle("A", "2026-12-01", "2026-12-07")], "2026-12-20")?.today).toBeNull();
    expect(ganttRows([cycle("A", null, null)], "2026-12-01")).toBeNull();
  });
});

const item = (lead_days: number) => ({ key: "k", name: "n", created_at: 0, completed_at: 0, lead_days });

describe("lead time buckets", () => {
  it("counts each item in one range, edges included in the lower range", () => {
    const counts = leadTimeBuckets([item(0.4), item(1), item(2), item(2.5), item(30), item(31)]);
    expect(counts.map((bucket) => bucket.count)).toEqual([1, 2, 1, 0, 0, 1, 1]);
  });
});
