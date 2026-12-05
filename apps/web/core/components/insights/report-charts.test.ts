// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { chartsOn, toggledCharts } from "./report-charts";

describe("report charts", () => {
  it("starts with the core charts on", () => {
    expect([...chartsOn(null)]).toEqual(["created_completed", "velocity", "burndown", "cumulative_flow", "gantt"]);
  });

  it("keeps an empty choice empty and drops charts that no longer exist", () => {
    expect(chartsOn("").size).toBe(0);
    expect([...chartsOn("burndown,retired_chart")]).toEqual(["burndown"]);
  });

  it("switches one chart and saves in page order", () => {
    expect(toggledCharts("burndown", "velocity")).toBe("velocity,burndown");
    expect(toggledCharts("velocity,burndown", "velocity")).toBe("burndown");
    expect(toggledCharts(null, "time_in_state")).toBe(
      "created_completed,velocity,burndown,cumulative_flow,gantt,time_in_state"
    );
  });
});
