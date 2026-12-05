import { useTranslation } from "@plane/i18n";
import { useState } from "react";
import { Link } from "react-router";
import useSWR from "swr";
import { calculateTimeAgo } from "@plane/utils";
import { agileService } from "@/services/agile.service";
import { EmptyState } from "./primitives";
import { readableValue } from "./readable-value";

type Props = { workspaceSlug: string; projectId: string };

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
