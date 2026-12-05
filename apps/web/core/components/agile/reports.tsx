import { useTranslation } from "@plane/i18n";
import { useState } from "react";
import { Link } from "react-router";
import useSWR from "swr";
import { calculateTimeAgo } from "@plane/utils";
import { planningError } from "@/components/planning/styles";
import { agileService } from "@/services/agile.service";
import { EmptyState } from "./primitives";
import { burndown, sprintPace } from "./burndown";
import { readableValue } from "./readable-value";

const chartX = (x: number) => 40 + x * 670;

type Props = { workspaceSlug: string; projectId: string };

export function AgileReports({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const [scope, setScope] = useState("project");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const report = useSWR(["agile-report", workspaceSlug, projectId, scope], () =>
    agileService.reports(workspaceSlug, projectId, scope)
  );
  const data = report.data;
  const samples = data?.snapshots ?? [];
  const maximum = Math.max(1, ...samples.map((sample) => Number(sample.totals.points)));
  // A sprint chosen as the scope gives the chart its dates and an ideal line.
  const sprint = scope === "project" ? undefined : data?.velocity.find((cycle) => cycle.id === scope);
  const chart = burndown(samples, sprint);
  const chartY = (remaining: number) => 190 - (remaining / maximum) * 160;
  const path = chart.points.map((point) => `${chartX(point.x)},${chartY(point.remaining)}`).join(" ");
  const remainingNow = data ? Number(data.current.points) - Number(data.current.completed_points) : 0;
  const pace = sprint ? sprintPace(remainingNow, sprint.end_date, new Date().toISOString().slice(0, 10)) : null;
  // Velocity, oldest sprint first.
  // A copy, so reversing in place is fine (no toReversed in web code).
  // oxlint-disable-next-line unicorn/no-array-reverse
  const sprints = [...(data?.velocity ?? [])].reverse();
  const average = Number(data?.average_velocity ?? 0);
  const velocityMax = Math.max(
    1,
    average,
    ...sprints.map((cycle) => Math.max(Number(cycle.points), Number(cycle.completed_points)))
  );
  async function record() {
    setBusy(true);
    setError("");
    try {
      await agileService.snapshot(workspaceSlug, projectId);
      await report.mutate();
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={t("agile.reports.label")}>
      <div className="qa-section-heading mt-3">
        <h2>{t("agile.reports.heading")}</h2>
        <button type="button" className="qa-button" disabled={busy} onClick={() => void record()}>
          {busy ? t("agile.reports.recording") : t("agile.reports.record")}
        </button>
      </div>
      {report.isLoading && (
        <p role="status" className="qa-empty">
          {t("agile.reports.loading")}
        </p>
      )}
      {(error || report.error) && (
        <p role="alert" className="qa-alert">
          {error || t("agile.reports.load_failed")}
          <button className="qa-button ml-3" onClick={() => void report.mutate()}>
            {t("agile.reports.retry")}
          </button>
        </p>
      )}
      {data && (
        <>
          <div className="qa-toolbar px-0">
            <label className="flex items-center gap-3">
              {t("agile.reports.scope")}
              <select className="qa-input" value={scope} onChange={(event) => setScope(event.target.value)}>
                <option value="project">{t("agile.reports.whole_project")}</option>
                {data.velocity.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {cycle.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="qa-report-summary">
            <div>
              <span className="text-12 text-secondary">{t("agile.reports.completed_items")}</span>
              <strong>
                {data.current.completed}
                <span className="text-14 text-secondary"> / {data.current.total}</span>
              </strong>
            </div>
            <div>
              <span className="text-12 text-secondary">{t("agile.reports.completed_points_total")}</span>
              <strong>
                {Number(data.current.completed_points)}
                <span className="text-14 text-secondary"> / {Number(data.current.points)}</span>
              </strong>
            </div>
            <div>
              <span className="text-12 text-secondary">{t("agile.reports.blocked_items")}</span>
              <strong>{data.current.blocked}</strong>
            </div>
            <div>
              <span className="text-12 text-secondary">{t("agile.reports.unestimated")}</span>
              <strong>{data.current.unestimated}</strong>
            </div>
          </div>
          <div className="qa-section-heading mt-6">
            <h2>{t("agile.reports.burndown")}</h2>
            <span className="text-12 text-secondary">{t("agile.reports.daily_observations")}</span>
          </div>
          {samples.length === 0 ? (
            <EmptyState title={t("agile.reports.no_samples_title")}>{t("agile.reports.no_samples_body")}</EmptyState>
          ) : (
            <>
              {chart.ideal && (
                <p className="flex flex-wrap gap-4 text-12 text-secondary" aria-hidden>
                  <span className="flex items-center gap-1.5">
                    <svg width="18" height="6">
                      <line x1="0" x2="18" y1="3" y2="3" stroke="var(--bg-accent-primary)" strokeWidth="2.5" />
                    </svg>
                    Points remaining
                  </span>
                  <span className="flex items-center gap-1.5">
                    <svg width="18" height="6">
                      <line x1="0" x2="18" y1="3" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
                    </svg>
                    Ideal, to finish on the last day
                  </span>
                </p>
              )}
              <svg
                className="qa-chart"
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
                <polyline points={path} fill="none" stroke="var(--bg-accent-primary)" strokeWidth="2.5" />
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
              {pace && (
                <p className="mb-3 text-13 text-primary">
                  {remainingNow} points left · {pace.daysLeft} day{pace.daysLeft === 1 ? "" : "s"} to go · about{" "}
                  {pace.perDay.toFixed(1)} points a day needed
                </p>
              )}
              <details className="mb-4">
                <summary className="min-h-8 cursor-pointer text-12 text-secondary">
                  {t("agile.reports.view_daily")}
                </summary>
                <div className="overflow-x-auto">
                  <table className="qa-table">
                    <thead>
                      <tr>
                        <th>{t("agile.reports.col_date")}</th>
                        <th>{t("agile.reports.col_scope_points")}</th>
                        <th>{t("agile.reports.col_completed")}</th>
                        <th>{t("agile.reports.col_remaining")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {samples.map((sample) => (
                        <tr key={sample.day}>
                          <td>{sample.day}</td>
                          <td>{sample.totals.points}</td>
                          <td>{sample.totals.completed_points}</td>
                          <td>{Number(sample.totals.points) - Number(sample.totals.completed_points)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
          <p className="text-12 leading-5 text-secondary">{t("agile.reports.snapshot_note")}</p>
          <p className="mt-4 text-13 text-secondary">
            {t("agile.reports.team_health", { count: data.current.iocaine })}
          </p>
          <div className="qa-section-heading mt-7">
            <h2>{t("agile.reports.velocity")}</h2>
            <span className="text-12 text-secondary">{t("agile.reports.velocity_hint")}</span>
          </div>
          {sprints.length > 0 && (
            <>
              <p className="flex flex-wrap gap-4 text-12 text-secondary" aria-hidden>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-layer-3" /> Planned points
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2.5 rounded-sm bg-accent-primary" /> Completed points
                </span>
                {average > 0 && (
                  <span className="flex items-center gap-1.5">
                    <svg width="18" height="6">
                      <line x1="0" x2="18" y1="3" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
                    </svg>
                    Average completed per ended sprint
                  </span>
                )}
              </p>
              <svg
                className="qa-chart"
                viewBox="0 0 750 240"
                role="img"
                aria-label={`Completed points per sprint, oldest first. Average ${average.toFixed(1)}.`}
              >
                {sprints.map((cycle, index) => {
                  const slot = 670 / sprints.length;
                  const width = Math.min(56, slot * 0.6);
                  const x = 40 + slot * index + (slot - width) / 2;
                  const planned = (Number(cycle.points) / velocityMax) * 160;
                  const done = (Number(cycle.completed_points) / velocityMax) * 160;
                  return (
                    <g key={cycle.id}>
                      <title>
                        {cycle.name}: {Number(cycle.completed_points)} of {Number(cycle.points)} points completed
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
                        {Number(cycle.completed_points)}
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
                    y1={190 - (average / velocityMax) * 160}
                    y2={190 - (average / velocityMax) * 160}
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeDasharray="6 5"
                    opacity=".6"
                  />
                )}
              </svg>
            </>
          )}
          <div className="overflow-x-auto">
            <table className="qa-table">
              <thead>
                <tr>
                  <th>{t("agile.reports.col_sprint")}</th>
                  <th>{t("agile.reports.col_items")}</th>
                  <th>{t("agile.reports.col_points")}</th>
                  <th>{t("agile.reports.col_completed_points")}</th>
                  <th>{t("agile.reports.col_completion")}</th>
                </tr>
              </thead>
              <tbody>
                {data.velocity.map((cycle) => (
                  <tr key={cycle.id}>
                    <td>{cycle.name}</td>
                    <td>
                      {cycle.completed}/{cycle.total}
                    </td>
                    <td>{cycle.points}</td>
                    <td>{cycle.completed_points}</td>
                    <td className="min-w-28">
                      <span className="text-12 text-secondary">
                        {Number(cycle.points)
                          ? Math.round((Number(cycle.completed_points) / Number(cycle.points)) * 100)
                          : 0}
                        %
                      </span>
                      <div className="qa-progress mt-1">
                        <span
                          style={{
                            width: `${Number(cycle.points) ? (Number(cycle.completed_points) / Number(cycle.points)) * 100 : 0}%`,
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-6 rounded border border-subtle p-4">
            <h3 className="text-13 font-medium">{t("agile.reports.forecast")}</h3>
            <p className="mt-2 text-13 text-secondary">
              {data.forecast_sprints
                ? t("agile.reports.forecast_value", {
                    sprints: data.forecast_sprints,
                    velocity: Number(data.average_velocity).toFixed(1),
                  })
                : t("agile.reports.forecast_empty")}
            </p>
            <p className="mt-2 text-12 text-secondary">{t("agile.reports.forecast_note")}</p>
          </div>
        </>
      )}
    </section>
  );
}

export function AgileTimeline({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const timeline = useSWR(["agile-timeline", workspaceSlug, projectId, page], () =>
    agileService.timeline(workspaceSlug, projectId, page)
  );
  return (
    <section aria-label={t("agile.reports.activity")}>
      <div className="qa-section-heading mt-3">
        <h2>
          {t("agile.reports.activity")}
          <span className="qa-count">{t("agile.reports.events", { count: timeline.data?.count ?? 0 })}</span>
        </h2>
      </div>
      {timeline.isLoading && (
        <p className="qa-empty" role="status">
          {t("agile.reports.loading_activity")}
        </p>
      )}
      {timeline.error && (
        <p className="qa-alert" role="alert">
          {t("agile.reports.activity_failed")}{" "}
          <button className="qa-button" onClick={() => void timeline.mutate()}>
            {t("agile.reports.retry")}
          </button>
        </p>
      )}
      {timeline.data?.results.map((event) => {
        const before = readableValue(event.old_value);
        const after = readableValue(event.new_value);
        const showChange = (before || after) && !["description", "description_html"].includes(event.field);
        return (
          <article key={event.id} className="flex gap-3 border-b border-subtle py-3">
            <span className="qa-avatar shrink-0" aria-hidden="true">
              {event.actor.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-13">
                  <strong className="font-medium">{event.actor}</strong> {event.verb}{" "}
                  {event.field?.replaceAll("_", " ") || "work item"}
                </p>
                <time
                  className="shrink-0 text-12 text-secondary"
                  dateTime={event.created_at}
                  title={new Date(event.created_at).toLocaleString()}
                >
                  {calculateTimeAgo(event.created_at)}
                </time>
              </div>
              <Link
                className="text-13 text-secondary hover:text-accent-primary hover:underline"
                to={`/${workspaceSlug}/browse/${event.identifier}/`}
              >
                {event.identifier} · {event.name}
              </Link>
              {showChange && (
                <p className="mt-1 line-clamp-2 text-12 break-words text-secondary">
                  {before ? `${before} → ` : ""}
                  {after || t("agile.reports.removed")}
                </p>
              )}
            </div>
          </article>
        );
      })}
      {timeline.data?.count === 0 && (
        <EmptyState title={t("agile.reports.no_activity_title")}>{t("agile.reports.no_activity_body")}</EmptyState>
      )}
      {(page > 1 || timeline.data?.next_page) && (
        <div className="qa-pagination">
          <span className="text-12 text-secondary">{t("agile.workbench.page_number", { page })}</span>
          <button className="qa-button" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>
            {t("agile.reports.previous")}
          </button>
          <button
            className="qa-button"
            disabled={!timeline.data?.next_page}
            onClick={() => setPage((value) => value + 1)}
          >
            {t("agile.reports.next")}
          </button>
        </div>
      )}
    </section>
  );
}
