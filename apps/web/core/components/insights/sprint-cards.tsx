// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Reports cards that read sprint data: burndown, points velocity and forecast come from one
// project's agile report; the Gantt chart lays out cycles from the Reports data.
import type { ReactNode } from "react";
import { useState } from "react";
import { useTranslation } from "@plane/i18n";
import { burndown, sprintPace } from "@/components/agile/burndown";
import { planningError } from "@/components/planning/styles";
import { agileService, type AgileReport } from "@/services/agile.service";
import { ganttRows, type TInsights } from "./insights-charts";

const chartX = (x: number) => 40 + x * 670;
const today = () => new Date().toISOString().slice(0, 10);

/** One Reports card: a title, a one-line summary and the chart. */
export function ChartCard({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-14 font-bold text-primary">{title}</h3>
          {note && <p className="text-12 text-secondary">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Shortcut's "› Show table · 14 days" line under a chart. */
export function TableToggle({ asTable, onToggle, span }: { asTable: boolean; onToggle: () => void; span: string }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex w-fit items-center gap-1 text-12 text-secondary hover:text-primary"
    >
      <span aria-hidden="true">{asTable ? "⌄" : "›"}</span> {asTable ? "Show chart" : "Show table"}
      <span className="text-tertiary">· {span}</span>
    </button>
  );
}

/** Why a sprint card has nothing to draw: no single project chosen, or agile planning is off. */
export function SprintNotice({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-12 text-secondary">{children}</p>;
}

export const Dash = ({ width = 18 }: { width?: number }) => (
  <svg width={width} height="6" aria-hidden="true">
    <line x1="0" x2={width} y1="3" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
  </svg>
);

/** Remaining points per daily snapshot; with a sprint chosen, placed by date with an ideal line and the pace needed. */
export function BurndownCard({
  workspaceSlug,
  projectId,
  report,
  sprintId,
  onRecorded,
}: {
  workspaceSlug: string;
  projectId: string;
  report: AgileReport;
  sprintId: string;
  onRecorded: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [asTable, setAsTable] = useState(false);
  const samples = report.snapshots;
  const sprint = sprintId === "project" ? undefined : report.velocity.find((cycle) => cycle.id === sprintId);
  const chart = burndown(samples, sprint);
  const maximum = Math.max(1, ...samples.map((sample) => Number(sample.totals.points)));
  const chartY = (remaining: number) => 190 - (remaining / maximum) * 160;
  const remainingNow = Number(report.current.points) - Number(report.current.completed_points);
  const pace = sprint ? sprintPace(remainingNow, sprint.end_date, today()) : null;

  async function record() {
    setBusy(true);
    setError("");
    try {
      await agileService.snapshot(workspaceSlug, projectId);
      await onRecorded();
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ChartCard
      title={sprint ? `Burndown · ${sprint.name}` : "Burndown"}
      note={
        <>
          Daily · points remaining <b className="text-primary">{remainingNow}</b> of{" "}
          <b className="text-primary">{Number(report.current.points)}</b> · blocked{" "}
          <b className="text-primary">{report.current.blocked}</b> · unestimated{" "}
          <b className="text-primary">{report.current.unestimated}</b>
        </>
      }
      action={
        <button
          type="button"
          className="text-12 text-secondary hover:text-primary"
          disabled={busy}
          onClick={() => void record()}
        >
          {busy ? t("agile.reports.recording") : t("agile.reports.record")}
        </button>
      }
    >
      {error && (
        <p role="alert" className="text-12 text-danger-primary">
          {error}
        </p>
      )}
      {samples.length === 0 ? (
        <SprintNotice>{t("agile.reports.no_samples_body")}</SprintNotice>
      ) : asTable ? (
        <table className="text-left text-12">
          <thead className="text-secondary">
            <tr>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_date")}</th>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_scope_points")}</th>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_completed")}</th>
              <th className="font-normal py-1">{t("agile.reports.col_remaining")}</th>
            </tr>
          </thead>
          <tbody>
            {samples.map((sample) => (
              <tr key={sample.day}>
                <td className="py-0.5 pr-4">{sample.day}</td>
                <td className="py-0.5 pr-4">{sample.totals.points}</td>
                <td className="py-0.5 pr-4">{sample.totals.completed_points}</td>
                <td className="py-0.5">{Number(sample.totals.points) - Number(sample.totals.completed_points)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <svg
          className="h-auto w-full text-secondary"
          viewBox="0 0 750 240"
          role="img"
          aria-label={t("agile.reports.chart_label", { count: samples.length })}
        >
          {[0, 0.5, 1].map((fraction) => (
            <g key={fraction}>
              <line
                x1="40"
                x2="710"
                y1={190 - fraction * 160}
                y2={190 - fraction * 160}
                stroke="currentColor"
                opacity=".15"
              />
              <text x="30" y={194 - fraction * 160} textAnchor="end" fill="currentColor" fontSize="11">
                {Math.round(maximum * fraction * 100) / 100}
              </text>
            </g>
          ))}
          {chart.ideal && (
            <line
              x1={chartX(0)}
              y1={chartY(chart.ideal.from)}
              x2={chartX(1)}
              y2={chartY(chart.ideal.to)}
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="6 5"
              opacity=".6"
            />
          )}
          <polyline
            points={chart.points.map((point) => `${chartX(point.x)},${chartY(point.remaining)}`).join(" ")}
            fill="none"
            stroke="var(--bg-accent-primary)"
            strokeWidth="2.5"
          />
          {chart.points.map((point) => (
            <circle
              key={point.day}
              cx={chartX(point.x)}
              cy={chartY(point.remaining)}
              r="4"
              fill="var(--bg-accent-primary)"
              stroke="var(--bg-surface-1)"
              strokeWidth="2"
            >
              <title>
                {point.day}: {point.remaining} remaining points
              </title>
            </circle>
          ))}
          <text x="40" y="222" fill="currentColor" fontSize="11">
            {chart.dated ? sprint?.start_date : samples[0]?.day}
          </text>
          <text x="710" y="222" textAnchor="end" fill="currentColor" fontSize="11">
            {chart.dated ? sprint?.end_date : samples.length > 1 ? samples.at(-1)?.day : ""}
          </text>
        </svg>
      )}
      {pace && (
        <p className="text-13 text-primary">
          {remainingNow} points left · {pace.daysLeft} day{pace.daysLeft === 1 ? "" : "s"} to go · about{" "}
          {pace.perDay.toFixed(1)} points a day needed
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Points remaining
        </span>
        {chart.ideal && (
          <span className="flex items-center gap-1.5">
            <Dash /> Ideal, to finish on the last day
          </span>
        )}
      </div>
      {samples.length > 0 && (
        <TableToggle asTable={asTable} onToggle={() => setAsTable(!asTable)} span={`${samples.length} days`} />
      )}
    </ChartCard>
  );
}

/** Completed points as a whole percent of planned (0 with nothing planned). */
const percent = (cycle: { points: string; completed_points: string }) =>
  Number(cycle.points) ? Math.round((Number(cycle.completed_points) / Number(cycle.points)) * 100) : 0;

/** Planned and completed points per sprint, oldest first, with the average marked. */
export function PointsVelocityCard({ report }: { report: AgileReport }) {
  const { t } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  // A copy, so reversing in place is fine (no toReversed in web code).
  // oxlint-disable-next-line unicorn/no-array-reverse
  const sprints = [...report.velocity].reverse();
  const average = Number(report.average_velocity ?? 0);
  const max = Math.max(
    1,
    average,
    ...sprints.map((cycle) => Math.max(Number(cycle.points), Number(cycle.completed_points)))
  );
  return (
    <ChartCard
      title="Velocity"
      note={
        <>
          Per sprint · points · average completed <b className="text-primary">{average.toFixed(1)}</b>
        </>
      }
    >
      {sprints.length === 0 ? (
        <SprintNotice>No sprints yet.</SprintNotice>
      ) : asTable ? (
        <table className="text-left text-12">
          <thead className="text-secondary">
            <tr>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_sprint")}</th>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_items")}</th>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_points")}</th>
              <th className="font-normal py-1 pr-4">{t("agile.reports.col_completed_points")}</th>
              <th className="font-normal py-1">{t("agile.reports.col_completion")}</th>
            </tr>
          </thead>
          <tbody>
            {report.velocity.map((cycle) => (
              <tr key={cycle.id}>
                <td className="py-0.5 pr-4">{cycle.name}</td>
                <td className="py-0.5 pr-4">
                  {cycle.completed}/{cycle.total}
                </td>
                <td className="py-0.5 pr-4">{Number(cycle.points)}</td>
                <td className="py-0.5 pr-4">{Number(cycle.completed_points)}</td>
                <td className="py-0.5">{percent(cycle)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <svg
          className="h-auto w-full text-secondary"
          viewBox="0 0 750 240"
          role="img"
          aria-label={`Completed points per sprint, oldest first. Average ${average.toFixed(1)}.`}
        >
          {sprints.map((cycle, index) => {
            const slot = 670 / sprints.length;
            const width = Math.min(56, slot * 0.6);
            const x = 40 + slot * index + (slot - width) / 2;
            const planned = (Number(cycle.points) / max) * 160;
            const done = (Number(cycle.completed_points) / max) * 160;
            return (
              <g key={cycle.id}>
                <title>
                  {cycle.name}: {Number(cycle.completed_points)} of {Number(cycle.points)} points completed (
                  {percent(cycle)}%)
                </title>
                <rect x={x} y={190 - planned} width={width} height={planned} rx="4" fill="var(--bg-layer-3)" />
                <rect x={x} y={190 - done} width={width} height={done} rx="4" fill="var(--bg-accent-primary)" />
                <text
                  x={x + width / 2}
                  y={184 - Math.max(planned, done)}
                  textAnchor="middle"
                  fill="currentColor"
                  fontSize="11"
                >
                  {Number(cycle.completed_points)} · {percent(cycle)}%
                </text>
                <text x={x + width / 2} y="210" textAnchor="middle" fill="currentColor" fontSize="11">
                  {cycle.name}
                </text>
              </g>
            );
          })}
          <line x1="40" x2="710" y1="190" y2="190" stroke="currentColor" opacity=".25" />
          {average > 0 && (
            <line
              x1="40"
              x2="710"
              y1={190 - (average / max) * 160}
              y2={190 - (average / max) * 160}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeDasharray="6 5"
              opacity=".6"
            />
          )}
        </svg>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-layer-3" aria-hidden="true" /> Planned points
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Completed points
        </span>
        {average > 0 && (
          <span className="flex items-center gap-1.5">
            <Dash /> Average completed per ended sprint
          </span>
        )}
      </div>
      {sprints.length > 0 && (
        <TableToggle asTable={asTable} onToggle={() => setAsTable(!asTable)} span={`${sprints.length} sprints`} />
      )}
    </ChartCard>
  );
}

/** How many more sprints the open points need at the average pace. */
export function ForecastCard({ report }: { report: AgileReport }) {
  const { t } = useTranslation();
  return (
    <ChartCard title={t("agile.reports.forecast")} note={t("agile.reports.forecast_note")}>
      <p className="text-13 text-primary">
        {report.forecast_sprints
          ? t("agile.reports.forecast_value", {
              sprints: report.forecast_sprints,
              velocity: Number(report.average_velocity).toFixed(1),
            })
          : t("agile.reports.forecast_empty")}
      </p>
      <p className="text-12 text-secondary">{t("agile.reports.team_health", { count: report.current.iocaine })}</p>
    </ChartCard>
  );
}

/** Sprints as bars across their dates, filled by how much is done, with today marked. */
export function GanttCard({ cycles }: { cycles: TInsights["cycles"] }) {
  const gantt = ganttRows(cycles, today());
  return (
    <ChartCard
      title="Gantt chart"
      note={gantt ? `Sprints · ${gantt.from} to ${gantt.to}` : "Sprints across their dates"}
    >
      {!gantt ? (
        <SprintNotice>No sprints with a start and end date yet.</SprintNotice>
      ) : (
        <>
          <div className="flex gap-3 text-12">
            <ul className="flex w-28 shrink-0 flex-col gap-2 sm:w-40">
              {gantt.rows.map((row) => (
                <li key={`${row.name}-${row.start_date}`} className="flex h-6 items-center truncate text-secondary">
                  {row.name}
                </li>
              ))}
            </ul>
            <div className="relative flex flex-1 flex-col gap-2">
              {gantt.rows.map((row) => (
                <div key={`${row.name}-${row.start_date}`} className="relative h-6">
                  <span
                    className="absolute inset-y-0 overflow-hidden rounded-sm bg-layer-3"
                    style={{ left: `${row.left}%`, width: `${Math.max(row.width, 1)}%` }}
                    title={`${row.name}: ${row.start_date} to ${row.end_date} · ${row.completed} of ${row.scope} done`}
                  >
                    <span className="block h-full bg-accent-primary" style={{ width: `${row.done}%` }} />
                  </span>
                </div>
              ))}
              {gantt.today !== null && (
                <span
                  className="absolute -inset-y-1 w-0.5 bg-danger-primary"
                  style={{ left: `${gantt.today}%` }}
                  title={`Today, ${today()}`}
                />
              )}
            </div>
            <ul className="flex w-16 shrink-0 flex-col gap-2 text-right">
              {gantt.rows.map((row) => (
                <li key={`${row.name}-${row.start_date}`} className="flex h-6 items-center justify-end text-primary">
                  {row.completed}/{row.scope}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex justify-between pr-[76px] pl-[124px] text-11 text-tertiary sm:pl-[172px]">
            <span>{gantt.from}</span>
            <span>{gantt.to}</span>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-layer-3" aria-hidden="true" /> Sprint dates
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Work done
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-3 w-0.5 bg-danger-primary" aria-hidden="true" /> Today
        </span>
      </div>
    </ChartCard>
  );
}

/** Scope and completed points per daily snapshot: a growing gap means scope is being added. */
export function BurnupCard({ report, sprintId }: { report: AgileReport; sprintId: string }) {
  const samples = report.snapshots;
  const sprint = sprintId === "project" ? undefined : report.velocity.find((cycle) => cycle.id === sprintId);
  const xs = burndown(samples, sprint).points.map((point) => chartX(point.x));
  const maximum = Math.max(1, ...samples.map((sample) => Number(sample.totals.points)));
  const y = (value: string) => 190 - (Number(value) / maximum) * 160;
  const line = (pick: (totals: AgileReport["current"]) => string) =>
    samples.map((sample, index) => `${xs[index]},${y(pick(sample.totals))}`).join(" ");
  const first = samples[0]?.totals.points ?? "0";
  const added = Number(report.current.points) - Number(first);
  return (
    <ChartCard
      title={sprint ? `Burnup · ${sprint.name}` : "Burnup"}
      note={
        <>
          Daily · scope <b className="text-primary">{Number(report.current.points)}</b> points ·{" "}
          {added > 0 ? (
            <>
              <b className="text-primary">{added}</b> added since the first snapshot
            </>
          ) : (
            "no scope added"
          )}{" "}
          · completed <b className="text-primary">{Number(report.current.completed_points)}</b>
        </>
      }
    >
      {samples.length === 0 ? (
        <SprintNotice>No daily snapshots yet. Record one from the Burndown chart.</SprintNotice>
      ) : (
        <svg
          className="h-auto w-full text-secondary"
          viewBox="0 0 750 240"
          role="img"
          aria-label={`Scope and completed points across ${samples.length} daily snapshots`}
        >
          {[0, 0.5, 1].map((fraction) => (
            <g key={fraction}>
              <line
                x1="40"
                x2="710"
                y1={190 - fraction * 160}
                y2={190 - fraction * 160}
                stroke="currentColor"
                opacity=".15"
              />
              <text x="30" y={194 - fraction * 160} textAnchor="end" fill="currentColor" fontSize="11">
                {Math.round(maximum * fraction * 100) / 100}
              </text>
            </g>
          ))}
          <polyline
            points={line((totals) => totals.points)}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="6 5"
          />
          <polyline
            points={line((totals) => totals.completed_points)}
            fill="none"
            stroke="var(--bg-accent-primary)"
            strokeWidth="2.5"
          />
          {samples.map((sample, index) => (
            <circle
              key={sample.day}
              cx={xs[index]}
              cy={y(sample.totals.completed_points)}
              r="4"
              fill="var(--bg-accent-primary)"
              stroke="var(--bg-surface-1)"
              strokeWidth="2"
            >
              <title>
                {sample.day}: {Number(sample.totals.completed_points)} of {Number(sample.totals.points)} points done
              </title>
            </circle>
          ))}
          <text x="40" y="222" fill="currentColor" fontSize="11">
            {samples[0]?.day}
          </text>
          <text x="710" y="222" textAnchor="end" fill="currentColor" fontSize="11">
            {samples.length > 1 ? samples.at(-1)?.day : ""}
          </text>
        </svg>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
        <span className="flex items-center gap-1.5">
          <Dash /> Scope (points)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Completed points
        </span>
      </div>
    </ChartCard>
  );
}
