// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { Link } from "react-router";
import { planningButton } from "@/components/planning/styles";
import { REPORT_CHARTS, toggleReportChart, useReportCharts } from "./report-charts";

/** A checkbox per Reports chart. */
export function ChartChecklist() {
  const on = useReportCharts();
  return (
    <ul className="flex flex-col gap-1">
      {REPORT_CHARTS.map((chart) => (
        <li key={chart.key}>
          <label className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 text-13 text-primary hover:bg-layer-1-hover">
            <input type="checkbox" checked={on.has(chart.key)} onChange={() => toggleReportChart(chart.key)} />
            {chart.label}
          </label>
        </li>
      ))}
    </ul>
  );
}

/** Shortcut's "Charts 4 / 9" button on the Reports page. */
export function ChartsMenu() {
  const on = useReportCharts();
  return (
    <details className="relative">
      <summary className={`${planningButton} font-normal cursor-pointer list-none`}>
        Charts{" "}
        <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">
          {on.size} / {REPORT_CHARTS.length}
        </span>
      </summary>
      <div className="absolute right-0 z-20 mt-1 w-64 rounded-lg border border-subtle bg-surface-1 p-2 shadow-raised-200">
        <ChartChecklist />
        <p className="mt-2 border-t border-subtle px-2 pt-2 text-11 text-tertiary">
          Also in{" "}
          <Link className="text-accent-primary hover:underline" to="/settings/profile/preferences">
            Settings › Preferences
          </Link>
          . Saved in this browser.
        </p>
      </div>
    </details>
  );
}

/** Settings › Preferences: which charts the Reports page shows. */
export function ReportChartsSetting() {
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-h6-medium text-primary">Reports charts</legend>
      <p className="text-13 text-secondary">
        Choose which charts the Reports page shows. Five core charts are on to start; switch on the rest when you need
        them. Saved in this browser.
      </p>
      <div className="max-w-[640px] rounded-lg border border-subtle p-2">
        <ChartChecklist />
      </div>
    </fieldset>
  );
}
