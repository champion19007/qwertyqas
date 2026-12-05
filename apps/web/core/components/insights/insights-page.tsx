/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Fragment, useState, type ReactNode } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { STATE_GROUPS } from "@plane/constants";
import { Button } from "@plane/propel/button";
import { planningButton } from "@/components/planning/styles";
import { useProject } from "@/hooks/store/use-project";
import { agileService } from "@/services/agile.service";
import { ChartsMenu } from "./chart-picker";
import { LeadTimeDistributionCard, LeadTimeScatterCard } from "./lead-time-cards";
import { REPORT_CHARTS, useReportCharts, type TReportChart } from "./report-charts";
import {
  BurndownCard,
  BurnupCard,
  ChartCard,
  ForecastCard,
  GanttCard,
  PointsVelocityCard,
  SprintNotice,
  TableToggle,
} from "./sprint-cards";
import { FLOW_GROUPS, insightsCsvRows, stackedAreas, TOP_DOWN, type TInsights } from "./insights-charts";

type TCount = { key: string; count: number };

const LABEL: Record<string, string> = {
  backlog: "Backlog",
  unstarted: "To do",
  started: "In progress",
  completed: "Done",
  cancelled: "Cancelled",
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "No priority",
};

const days = (value: number | null) => (value === null ? "–" : `${value} d`);
/** "2026-09-07" as "Sep 7". */
const weekLabel = (start: string) =>
  new Date(`${start}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const csvCell = (value: unknown) => `"${String(value).replaceAll('"', '""')}"`;

/** One headline number. */
function Tile({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-subtle bg-surface-1 p-5">
      <div className="flex items-baseline gap-1.5">
        <span className="text-20 font-bold text-primary">{value}</span>
        <span className="text-13 font-bold text-secondary">{title}</span>
      </div>
      <span className="text-12 text-tertiary">{note}</span>
    </div>
  );
}

/** One series as labelled horizontal bars (no legend needed: the heading names it). */
function Breakdown({ title, rows }: { title: string; rows: TCount[] }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 p-5">
      <h3 className="text-14 font-bold text-primary">{title}</h3>
      {rows.length === 0 && <p className="text-12 text-secondary">Nothing open.</p>}
      <ul className="flex flex-col gap-1.5">
        {rows.slice(0, 8).map((row) => (
          <li
            key={row.key}
            className="flex items-center gap-2 text-12"
            title={`${LABEL[row.key] ?? row.key}: ${row.count}`}
          >
            <span className="w-28 shrink-0 truncate text-secondary">{LABEL[row.key] ?? row.key}</span>
            <span className="h-2.5 flex-1 overflow-hidden rounded-r-sm">
              <span
                className="block h-full rounded-r-sm bg-accent-primary"
                style={{ width: `${(row.count / max) * 100}%` }}
              />
            </span>
            <span className="w-8 text-right text-primary">{row.count}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Work items in each state group, day by day, as stacked areas (or a table). */
function CumulativeFlow({ flow }: { flow: TInsights["flow"] }) {
  const [asTable, setAsTable] = useState(false);
  const areas = stackedAreas(flow, 100, 100);
  const empty = flow.every((day) => FLOW_GROUPS.every((group) => day[group] === 0));
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-5">
      <div>
        <h3 className="text-14 font-bold text-primary">Cumulative flow</h3>
        <p className="text-12 text-secondary">Daily · last {flow.length} days · work items by state group</p>
      </div>
      {!asTable && empty ? (
        <p className="py-6 text-center text-12 text-secondary">No work items in the last {flow.length} days.</p>
      ) : asTable ? (
        <div className="max-h-64 overflow-auto">
          <table className="text-left text-12">
            <thead className="text-secondary">
              <tr>
                <th className="font-normal py-1 pr-4">Day</th>
                {TOP_DOWN.map((group) => (
                  <th key={group} className="font-normal py-1 pr-4">
                    {LABEL[group]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {flow.map((day) => (
                <tr key={day.date}>
                  <td className="py-0.5 pr-4">{weekLabel(day.date)}</td>
                  {TOP_DOWN.map((group) => (
                    <td key={group} className="py-0.5 pr-4">
                      {day[group]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="relative h-56 border-b border-subtle">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="size-full" aria-hidden="true">
              {FLOW_GROUPS.map((group, index) => (
                <path key={group} d={areas[index]} fill={STATE_GROUPS[group].color} />
              ))}
            </svg>
            <div className="absolute inset-0 flex">
              {flow.map((day) => (
                <span
                  key={day.date}
                  className="flex-1"
                  title={`${day.date}: ${TOP_DOWN.map((group) => `${day[group]} ${LABEL[group]!.toLowerCase()}`).join(
                    ", "
                  )}`}
                />
              ))}
            </div>
          </div>
          <div className="flex justify-between text-11 text-tertiary">
            <span>{weekLabel(flow[0]!.date)}</span>
            <span>{weekLabel(flow.at(-1)!.date)}</span>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {TOP_DOWN.map((group) => (
          <span key={group} className="flex items-center gap-1.5 text-12 text-secondary">
            <span
              className="size-2.5 rounded-sm"
              style={{ backgroundColor: STATE_GROUPS[group].color }}
              aria-hidden="true"
            />{" "}
            {LABEL[group]}
          </span>
        ))}
      </div>
      <TableToggle asTable={asTable} onToggle={() => setAsTable(!asTable)} span={`${flow.length} days`} />
    </section>
  );
}

/** Average days in each in-progress state, as horizontal bars with the median beside them. */
function TimeInState({ rows }: { rows: TInsights["time_in_state"] }) {
  const max = Math.max(1, ...rows.map((row) => row.average));
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 p-5">
      <h3 className="text-14 font-bold text-primary">Time in state (in progress), last 12 weeks</h3>
      {rows.length === 0 && <p className="text-12 text-secondary">Nothing left an in-progress state.</p>}
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <li
            key={row.state}
            className="flex items-center gap-2 text-12"
            title={`${row.state}: average ${row.average} d, median ${row.median} d, ${row.stays} stays`}
          >
            <span className="w-28 shrink-0 truncate text-secondary sm:w-40">{row.state}</span>
            <span className="h-2.5 flex-1 overflow-hidden rounded-r-sm">
              <span
                className="block h-full rounded-r-sm bg-accent-primary"
                style={{ width: `${(row.average / max) * 100}%` }}
              />
            </span>
            <span className="w-36 text-right text-primary">
              {days(row.average)} avg · {days(row.median)} median
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const SPRINT_CHARTS: TReportChart[] = ["burndown", "burnup", "velocity", "forecast"];
const BREAKDOWNS: TReportChart[] = ["open_by_state", "open_by_priority", "open_by_assignee"];

/**
 * Reports: how fast work moves, what is open, and how sprints are going, as in Shortcut's Reports.
 * Which charts show is a per-browser choice (report-charts.ts). Opened from a project, the project is
 * fixed; from the workspace sidebar, it can be any one project or all of them. Burndown, points
 * velocity and forecast need one project with agile planning on.
 */
export const InsightsPage = observer(function InsightsPage({
  workspaceSlug,
  projectId,
}: {
  workspaceSlug: string;
  projectId?: string;
}) {
  const { joinedProjectIds, getProjectById } = useProject();
  const [chosenProject, setChosenProject] = useState("");
  const [sprint, setSprint] = useState("project");
  const [asTable, setAsTable] = useState(false);
  const on = useReportCharts();
  const project = projectId ?? chosenProject;
  const url = `/api/workspaces/${encodeURIComponent(workspaceSlug)}/insights${project ? `?project=${project}` : ""}`;
  const data = useSWR(["insights", url], async () => {
    const response = await fetch(url, { credentials: "same-origin" });
    return (await response.json()) as TInsights;
  });
  const insights = data.data;
  const agile = useSWR(
    project && SPRINT_CHARTS.some((chart) => on.has(chart)) ? ["agile-report", workspaceSlug, project, sprint] : null,
    () => agileService.reports(workspaceSlug, project, sprint)
  );

  const download = () => {
    if (!insights) return;
    const rows = insightsCsvRows(insights);
    const blob = new Blob([rows.map((row) => row.map(csvCell).join(",")).join("\n")], { type: "text/csv" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "reports.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const weekMax = Math.max(1, ...(insights?.weeks ?? []).flatMap((week) => [week.created, week.completed]));
  const throughput = (insights?.weeks ?? []).slice(-4).reduce((sum, week) => sum + week.completed, 0);

  /** What a sprint card shows when the agile report is missing. */
  const sprintGap = (what: string) => (
    <SprintNotice>
      {!project
        ? `Choose one project to see its ${what}.`
        : agile.error
          ? `Switch on Agile planning for this project (Project settings › Features) to see its ${what}.`
          : "Loading…"}
    </SprintNotice>
  );

  const cards: Partial<Record<TReportChart, ReactNode>> | undefined = insights && {
    created_completed: (
      <ChartCard
        title="Created and completed"
        note={
          <>
            Weekly · last {insights.weeks.length} weeks · Created{" "}
            <b className="text-primary">{insights.weeks.reduce((sum, week) => sum + week.created, 0)}</b> · Completed{" "}
            <b className="text-primary">{insights.weeks.reduce((sum, week) => sum + week.completed, 0)}</b>
          </>
        }
      >
        {!asTable && insights.weeks.every((week) => week.created + week.completed === 0) ? (
          <p className="py-6 text-center text-12 text-secondary">
            Nothing was created or completed in the last {insights.weeks.length} weeks.
          </p>
        ) : asTable ? (
          <table className="text-left text-12">
            <thead className="text-secondary">
              <tr>
                <th className="font-normal py-1 pr-4">Week of</th>
                <th className="font-normal py-1 pr-4">Created</th>
                <th className="font-normal py-1">Completed</th>
              </tr>
            </thead>
            <tbody>
              {insights.weeks.map((week) => (
                <tr key={week.start}>
                  <td className="py-0.5 pr-4">{weekLabel(week.start)}</td>
                  <td className="py-0.5 pr-4">{week.created}</td>
                  <td className="py-0.5">{week.completed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="flex h-56 items-end gap-3 border-b border-subtle">
            {insights.weeks.map((week) => (
              <div key={week.start} className="flex h-full flex-1 flex-col justify-end">
                <div className="flex h-full items-end justify-center gap-0.5">
                  <span
                    className="w-2.5 rounded-t-sm bg-layer-3"
                    style={{ height: `${(week.created / weekMax) * 100}%` }}
                    title={`Week of ${week.start}: ${week.created} created`}
                  />
                  <span
                    className="w-2.5 rounded-t-sm bg-accent-primary"
                    style={{ height: `${(week.completed / weekMax) * 100}%` }}
                    title={`Week of ${week.start}: ${week.completed} completed`}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
        {!asTable && insights.weeks.some((week) => week.created + week.completed > 0) && (
          <div className="flex gap-3 text-11 text-tertiary">
            {insights.weeks.map((week, index) => (
              <span key={week.start} className="flex-1 overflow-visible text-center whitespace-nowrap">
                {index % 3 === 0 ? weekLabel(week.start) : ""}
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-layer-3" aria-hidden="true" /> Created
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Completed
          </span>
        </div>
        <TableToggle asTable={asTable} onToggle={() => setAsTable(!asTable)} span={`${insights.weeks.length} weeks`} />
      </ChartCard>
    ),
    // Points per sprint for one agile project; otherwise work items per cycle.
    velocity: agile.data ? (
      <PointsVelocityCard report={agile.data} />
    ) : (
      <ChartCard title="Velocity" note="Per cycle · work items done of scope">
        {insights.cycles.length === 0 && <SprintNotice>No cycles have started yet.</SprintNotice>}
        <ul className="flex flex-col gap-1.5">
          {insights.cycles.map((cycle) => (
            <li
              key={`${cycle.name}-${cycle.start_date}`}
              className="flex items-center gap-2 text-12"
              title={`${cycle.name}: ${cycle.completed} of ${cycle.scope} done`}
            >
              <span className="w-28 shrink-0 truncate text-secondary sm:w-40">{cycle.name}</span>
              <span className="h-2.5 flex-1 overflow-hidden rounded-sm bg-layer-3">
                <span
                  className="block h-full bg-accent-primary"
                  style={{ width: `${cycle.scope ? (cycle.completed / cycle.scope) * 100 : 0}%` }}
                />
              </span>
              <span className="w-28 text-right text-primary">
                {cycle.completed} of {cycle.scope} ·{" "}
                {cycle.scope ? Math.round((cycle.completed / cycle.scope) * 100) : 0}%
              </span>
            </li>
          ))}
        </ul>
      </ChartCard>
    ),
    burndown: agile.data ? (
      <BurndownCard
        workspaceSlug={workspaceSlug}
        projectId={project}
        report={agile.data}
        sprintId={sprint}
        onRecorded={() => agile.mutate()}
      />
    ) : (
      <ChartCard title="Burndown">{sprintGap("burndown")}</ChartCard>
    ),
    burnup: agile.data ? (
      <BurnupCard report={agile.data} sprintId={sprint} />
    ) : (
      <ChartCard title="Burnup">{sprintGap("burnup")}</ChartCard>
    ),
    cumulative_flow: <CumulativeFlow flow={insights.flow} />,
    lead_time_scatter: <LeadTimeScatterCard insights={insights} />,
    lead_time_distribution: <LeadTimeDistributionCard insights={insights} />,
    gantt: <GanttCard cycles={insights.cycles} />,
    forecast: agile.data ? (
      <ForecastCard report={agile.data} />
    ) : (
      <ChartCard title="Forecast">{sprintGap("forecast")}</ChartCard>
    ),
    open_by_state: <Breakdown title="Open by state" rows={insights.open.by_state} />,
    open_by_priority: <Breakdown title="Open by priority" rows={insights.open.by_priority} />,
    open_by_assignee: <Breakdown title="Open by assignee" rows={insights.open.by_assignee} />,
    time_in_state: <TimeInState rows={insights.time_in_state} />,
  };
  const breakdowns = BREAKDOWNS.filter((chart) => on.has(chart));

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <header className="flex shrink-0 flex-col gap-2 px-5 pt-4 pb-3">
        {/* Inside a project the agile screen already shows the "Reports" title. */}
        {!projectId && <h1 className="text-18 font-bold">Reports</h1>}
        <div className="flex flex-wrap items-end gap-3">
          {!projectId && (
            <label className="flex flex-col gap-1">
              <span className="text-11 leading-4 font-semibold text-tertiary">Project</span>
              <select
                value={chosenProject}
                onChange={(event) => {
                  setChosenProject(event.target.value);
                  setSprint("project");
                }}
                aria-label="Project"
                className={`${planningButton} font-normal max-w-48 min-w-0 truncate`}
              >
                <option value="">All my projects</option>
                {(joinedProjectIds ?? []).map((id) => (
                  <option key={id} value={id}>
                    {getProjectById(id)?.name ?? id}
                  </option>
                ))}
              </select>
            </label>
          )}
          {agile.data && agile.data.velocity.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-11 leading-4 font-semibold text-tertiary">Sprint</span>
              <select
                value={sprint}
                onChange={(event) => setSprint(event.target.value)}
                aria-label="Sprint"
                className={`${planningButton} font-normal max-w-48 min-w-0 truncate`}
              >
                <option value="project">All sprints</option>
                {agile.data.velocity.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {cycle.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="ml-auto flex items-end gap-2">
            <ChartsMenu />
            <Button variant="secondary" size="lg" onClick={download} disabled={!insights}>
              Download CSV
            </Button>
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-auto px-5 pb-5">
        {!insights || !cards ? (
          <p className="text-13 text-secondary">Loading…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              <Tile title="Completed, last 4 weeks" value={String(throughput)} note="work items" />
              <Tile
                title="Cycle time (median)"
                value={days(insights.cycle_time.median)}
                note={
                  insights.cycle_time.items
                    ? `started → done · 85% within ${days(insights.cycle_time.p85)}`
                    : "nothing finished in 90 days"
                }
              />
              <Tile
                title="Lead time (median)"
                value={days(insights.lead_time.median)}
                note={
                  insights.lead_time.items
                    ? `created → done · 85% within ${days(insights.lead_time.p85)}`
                    : "nothing finished in 90 days"
                }
              />
              <Tile title="Open" value={String(insights.open.total)} note="not done or cancelled" />
              <Tile title="Stale" value={String(insights.open.stale)} note="open, untouched for 30+ days" />
            </div>
            {on.size === 0 && (
              <p className="rounded-lg border border-subtle p-6 text-center text-13 text-secondary">
                No charts are switched on. Use Charts above to choose some.
              </p>
            )}
            {REPORT_CHARTS.filter((chart) => on.has(chart.key) && !BREAKDOWNS.includes(chart.key)).map((chart) => (
              <Fragment key={chart.key}>{cards[chart.key]}</Fragment>
            ))}
            {breakdowns.length > 0 && (
              <div className={`grid grid-cols-1 gap-3 ${breakdowns.length > 1 ? "lg:grid-cols-3" : ""}`}>
                {breakdowns.map((chart) => (
                  <Fragment key={chart}>{cards[chart]}</Fragment>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
