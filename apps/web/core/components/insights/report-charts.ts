// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useMemo, useSyncExternalStore } from "react";

/** Every chart the Reports page can show, in page order. `on`: shown until someone changes it. */
export const REPORT_CHARTS = [
  { key: "created_completed", label: "Created and completed", on: true },
  { key: "velocity", label: "Velocity", on: true },
  { key: "burndown", label: "Burndown", on: true },
  { key: "burnup", label: "Burnup", on: false },
  { key: "cumulative_flow", label: "Cumulative flow", on: true },
  { key: "gantt", label: "Gantt chart (sprints)", on: true },
  { key: "lead_time_scatter", label: "Lead time scatter", on: false },
  { key: "lead_time_distribution", label: "Lead time distribution", on: false },
  { key: "forecast", label: "Forecast", on: false },
  { key: "open_by_state", label: "Open by state", on: false },
  { key: "open_by_priority", label: "Open by priority", on: false },
  { key: "open_by_assignee", label: "Open by assignee", on: false },
  { key: "time_in_state", label: "Time in state", on: false },
] as const;

export type TReportChart = (typeof REPORT_CHARTS)[number]["key"];

const KNOWN = new Set<string>(REPORT_CHARTS.map((chart) => chart.key));
const KEY = "qq-report-charts";

/** The charts that are on, from the saved list (null: nothing saved yet, so the defaults). */
export function chartsOn(saved: string | null): Set<TReportChart> {
  if (saved === null) return new Set(REPORT_CHARTS.filter((chart) => chart.on).map((chart) => chart.key));
  return new Set(saved.split(",").filter((key): key is TReportChart => KNOWN.has(key)));
}

/** The saved list after switching one chart on or off, in page order. */
export function toggledCharts(saved: string | null, chart: TReportChart): string {
  const on = chartsOn(saved);
  if (on.has(chart)) on.delete(chart);
  else on.add(chart);
  return REPORT_CHARTS.filter((item) => on.has(item.key))
    .map((item) => item.key)
    .join(",");
}

// Kept per browser, like the keyboard-shortcut setting (power-k/core/shortcut-mode.ts).
const listeners = new Set<() => void>();
const read = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function toggleReportChart(chart: TReportChart) {
  try {
    localStorage.setItem(KEY, toggledCharts(read(), chart));
  } catch {
    // Storage refused (private window): nothing to keep, so the chart list stays as it was.
  }
  listeners.forEach((listener) => listener());
}

/** The charts that are on, updating everywhere when one is switched. */
export function useReportCharts() {
  const saved = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => chartsOn(saved), [saved]);
}
