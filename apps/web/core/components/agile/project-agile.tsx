import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Menu } from "@headlessui/react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Ban,
  Download,
  ArrowRight,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import useSWR from "swr";
import { planningError } from "@/components/planning/styles";
import { agileViewLabel, agileViews, agileViewParams, getAgileView } from "@/helpers/agile-navigation";
import { useProjectNavigationPreferences } from "@/hooks/use-navigation-preferences";
import type { AgileView as View } from "@/helpers/agile-navigation";
import { useTranslation } from "@plane/i18n";
import { agileService } from "@/services/agile.service";
import type { AgileFilters, AgileItem, AgileKind } from "@/services/agile.service";
import { AgileSettings } from "./configuration";
import { AgileHistory } from "./history";
import { AgileItemEditor } from "./item-editor";
import { AgileKanban } from "./kanban";
import { useAgileLabels } from "./labels";
import { AgileDialog, EmptyState, StateLabel } from "./primitives";
import { InsightsPage } from "@/components/insights/insights-page";
import { AgileTimeline } from "./reports";
import { AgileVote } from "./vote";
import { AgileTransfer } from "./admin-tools";
import { AgileTeam } from "./team";
import { AgileWiki } from "./wiki";
import { SprintAvailability } from "./sprint-availability";
// oxlint-disable-next-line import/no-unassigned-import -- side-effect font/style registration
import "./workbench.css";

type Props = { workspaceSlug: string; projectId: string };
const dateLabel = (value: string | null, fallback: string) =>
  value ? new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : fallback;

export function ProjectAgile({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { kinds: agileKinds, severities: agileSeverities } = useAgileLabels();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = getAgileView(searchParams);
  const { preferences: navigationPreferences } = useProjectNavigationPreferences();
  const [filters, setFilters] = useState<AgileFilters>({ page: 1 });
  const [search, setSearch] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [editor, setEditor] = useState<AgileItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [parent, setParent] = useState<AgileItem | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [targetCycle, setTargetCycle] = useState("");
  const [includeChildren, setIncludeChildren] = useState(true);
  const [cyclePage, setCyclePage] = useState(1);
  const [archivePage, setArchivePage] = useState(1);
  const [taskboard, setTaskboard] = useState(false);
  const [zoom, setZoom] = useState<"compact" | "comfortable">("comfortable");
  const basePath = `/${workspaceSlug}/projects/${projectId}`;
  const planning = ["backlog", "board", "sprints"].includes(view);
  const order = view === "board" ? "kanban" : view === "sprints" ? "sprint" : "backlog";
  const config = useSWR(["agile-config", workspaceSlug, projectId], () =>
    agileService.config(workspaceSlug, projectId)
  );
  const backlog = useSWR(planning ? ["agile-backlog", workspaceSlug, projectId, filters, order] : null, () =>
    agileService.backlog(workspaceSlug, projectId, { ...filters, order })
  );
  const cycles = useSWR(["agile-cycles", workspaceSlug, projectId, cyclePage], () =>
    agileService.cycles(workspaceSlug, projectId, "", cyclePage)
  );
  const archive = useSWR(view === "archive" ? ["agile-archive", workspaceSlug, projectId, archivePage] : null, () =>
    agileService.archived(workspaceSlug, projectId, archivePage)
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((previous) => ({ ...previous, search, page: 1 }));
      setSelected([]);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  function filter(value: Partial<AgileFilters>) {
    setFilters((previous) => ({ ...previous, ...value, page: 1 }));
    setSelected([]);
  }
  async function refresh() {
    await Promise.all([backlog.mutate(), config.mutate(), cycles.mutate(), archive.mutate()]);
  }
  async function action(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
      await refresh();
      setNotice(success);
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setBusy(false);
    }
  }
  function changeView(next: View) {
    setSearchParams(agileViewParams(searchParams, next));
  }
  useEffect(() => {
    setSelected([]);
    setError("");
    setNotice("");
    setEditor(null);
    setCreating(false);
  }, [view]);
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const names = String(data.get("names"))
      .split("\n")
      .map((name) => name.trim())
      .filter(Boolean);
    if (!names.length || names.length > 50) {
      setError(t("agile.workbench.titles_range"));
      return;
    }
    await action(
      async () => {
        await agileService.create(
          workspaceSlug,
          projectId,
          names,
          parent ? "task" : (String(data.get("kind")) as AgileKind),
          parent?.id
        );
        setCreating(false);
        setParent(null);
      },
      t("agile.workbench.created_count", { count: names.length })
    );
  }
  async function downloadCsv() {
    await action(async () => {
      const blob = await agileService.exportCsv(workspaceSlug, projectId, { ...filters, order });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "qwertyqas-agile.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, t("agile.workbench.csv_downloaded"));
  }
  function move(
    item: AgileItem,
    stateId: string,
    lane?: string,
    anchor?: { id: string; position: "before" | "after" }
  ) {
    void action(
      async () => {
        await agileService.move(workspaceSlug, projectId, item, {
          ...(anchor ? { anchor_id: anchor.id, position: anchor.position } : {}),
          state_id: stateId,
          ...(lane !== undefined ? { lane } : {}),
        });
        setEditor(null);
      },
      t("agile.workbench.item_moved", { identifier: item.identifier })
    );
  }
  const items = backlog.data?.results ?? [];
  const activeFilterCount = [
    filters.kind,
    filters.issue_type,
    filters.severity,
    filters.lane,
    filters.state,
    filters.blocked !== undefined,
  ].filter(Boolean).length;
  const sprintRail = (
    <aside className="qa-sprint-rail" aria-label={t("agile.workbench.sprint_planning")}>
      <div className="qa-section-heading">
        <h2>
          {t("agile.workbench.sprints")}
          <span className="qa-count">{cycles.data?.count ?? ""}</span>
        </h2>
        <Link
          to={`${basePath}/cycles`}
          className="qa-icon-button qa-button-quiet"
          aria-label={t("agile.workbench.manage_sprints")}
        >
          <Plus size={16} />
        </Link>
      </div>
      {cycles.isLoading && (
        <p className="py-4 text-12 text-secondary" role="status">
          {t("agile.workbench.loading_sprints")}
        </p>
      )}
      {cycles.error && (
        <button className="qa-button" onClick={() => void cycles.mutate()}>
          {t("agile.workbench.retry_sprints")}
        </button>
      )}
      {cycles.data?.count === 0 && (
        <EmptyState title={t("agile.workbench.first_sprint_title")}>
          {t("agile.workbench.first_sprint_body")}
        </EmptyState>
      )}
      {cycles.data?.results.map((cycle) => (
        <article className="qa-sprint" key={cycle.id}>
          <div className="qa-sprint-title">
            <button
              type="button"
              className="min-h-8 text-left"
              onClick={() => {
                changeView("sprints");
                filter({ cycle: cycle.id });
              }}
            >
              {cycle.name}
            </button>
            <span className="text-12 text-secondary">
              {cycle.completed}/{cycle.total}
            </span>
          </div>
          <p className="text-12 text-secondary">
            {dateLabel(cycle.start_date, t("agile.workbench.unscheduled"))} —{" "}
            {dateLabel(cycle.end_date, t("agile.workbench.unscheduled"))}
          </p>
          <SprintAvailability
            key={`${cycle.id}-${cycle.availability ?? ""}`}
            cycle={cycle}
            disabled={busy}
            save={async (availability) => {
              await agileService.setAvailability(workspaceSlug, projectId, cycle.id, availability);
              await cycles.mutate();
            }}
          />
          <div
            className="qa-progress"
            role="progressbar"
            aria-label={t("agile.workbench.cycle_completed", { name: cycle.name })}
            aria-valuemin={0}
            aria-valuemax={Math.max(1, cycle.total)}
            aria-valuenow={cycle.completed}
          >
            <span style={{ width: `${cycle.total ? (cycle.completed / cycle.total) * 100 : 0}%` }} />
          </div>
          {cycle.blocked > 0 && (
            <p className="qa-blocked text-12">{t("agile.workbench.blocked_count", { count: cycle.blocked })}</p>
          )}
          <div className="qa-sprint-actions">
            <button
              className="qa-button qa-button-quiet"
              type="button"
              onClick={() => {
                changeView("sprints");
                filter({ cycle: cycle.id });
              }}
            >
              {t("agile.workbench.view_stories")}
            </button>
            <Link
              className="qa-icon-button qa-button-quiet"
              to={`${basePath}/cycles/${cycle.id}`}
              aria-label={t("agile.workbench.open_named", { name: cycle.name })}
            >
              <ArrowRight size={14} />
            </Link>
          </div>
          {selected.length > 0 && (
            <button
              type="button"
              className="qa-button mt-2 w-full"
              disabled={busy || Boolean(cycle.end_date && new Date(cycle.end_date) < new Date())}
              onClick={() =>
                void action(
                  async () => {
                    await agileService.assign(workspaceSlug, projectId, selected, cycle.id, includeChildren);
                    setSelected([]);
                  },
                  t("agile.workbench.allocated_to", { name: cycle.name })
                )
              }
            >
              {t("agile.workbench.add_selected", { count: selected.length })}
            </button>
          )}
        </article>
      ))}
      {(cyclePage > 1 || cycles.data?.next_page) && (
        <div className="qa-pagination">
          <button
            type="button"
            className="qa-button"
            disabled={cyclePage === 1}
            onClick={() => setCyclePage((page) => page - 1)}
          >
            {t("agile.workbench.previous")}
          </button>
          <button
            type="button"
            className="qa-button"
            disabled={!cycles.data?.next_page}
            onClick={() => setCyclePage((page) => page + 1)}
          >
            {t("agile.workbench.next")}
          </button>
        </div>
      )}
      <p className="mt-5 text-12 leading-5 text-secondary">{t("agile.workbench.sprint_hint")}</p>
    </aside>
  );
  return (
    <section className="qa-workbench" aria-label={t("agile.workbench.agile_planning")}>
      <header className="qa-heading">
        <div>
          <h1>{agileViewLabel(agileViews.find((option) => option.id === view) ?? agileViews[0], t)}</h1>
        </div>
        <div className="flex items-center gap-2">
          {navigationPreferences.navigationMode === "TABBED" && (
            <select
              aria-label={t("agile.workbench.agile_view")}
              className="qa-input"
              value={view}
              onChange={(event) => changeView(event.target.value as View)}
            >
              {agileViews.map((item) => (
                <option key={item.id} value={item.id}>
                  {agileViewLabel(item, t)}
                </option>
              ))}
            </select>
          )}
          <button
            className="qa-icon-button qa-button-quiet"
            type="button"
            aria-label={t("agile.workbench.agile_settings")}
            onClick={() => changeView("settings")}
          >
            <Settings2 size={18} />
          </button>
          <button
            type="button"
            className="qa-button qa-button-primary"
            onClick={() => {
              setParent(null);
              setCreating(true);
            }}
          >
            <Plus size={16} />
            {t("agile.workbench.new_work_item")}
          </button>
        </div>
      </header>
      {(error || notice) && (
        <p className="qa-alert" role={error ? "alert" : "status"}>
          {error || notice}
          <button
            type="button"
            className="ml-3 underline"
            onClick={() => {
              setError("");
              setNotice("");
            }}
          >
            {t("agile.workbench.dismiss")}
          </button>
        </p>
      )}
      {config.error && (
        <div className="qa-alert" role="alert">
          {t("agile.workbench.could_not_load_planning")}{" "}
          <button className="qa-button" onClick={() => void config.mutate()}>
            {t("agile.workbench.retry")}
          </button>
        </div>
      )}
      {config.isLoading && (
        <div className="qa-empty" role="status">
          {t("agile.workbench.loading_planning")}
        </div>
      )}
      {config.data && (
        <>
          {planning && (
            <>
              <div className="qa-toolbar">
                <label className="qa-search">
                  <span className="sr-only">{t("agile.workbench.search_label")}</span>
                  <Search size={15} />
                  <input
                    className="qa-input"
                    type="search"
                    placeholder={t("agile.workbench.search_placeholder")}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </label>
                <select
                  className="qa-input"
                  aria-label={t("agile.workbench.sprint_filter")}
                  value={filters.cycle ?? ""}
                  onChange={(event) => filter({ cycle: event.target.value })}
                >
                  <option value="">{t("agile.workbench.all_work")}</option>
                  <option value="backlog">{t("agile.workbench.unscheduled_backlog")}</option>
                  {cycles.data?.results.map((cycle) => (
                    <option key={cycle.id} value={cycle.id}>
                      {cycle.name}
                    </option>
                  ))}
                </select>
                <button
                  className="qa-button qa-button-quiet"
                  type="button"
                  aria-expanded={showFilters}
                  onClick={() => setShowFilters((value) => !value)}
                >
                  <SlidersHorizontal size={15} />
                  {t("agile.workbench.filters")}
                  {activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                </button>
                <div className="ml-auto flex gap-1">
                  <button
                    type="button"
                    className="qa-icon-button qa-button-quiet"
                    aria-label={t("agile.workbench.download_csv")}
                    disabled={busy}
                    onClick={() => void downloadCsv()}
                  >
                    <Download size={16} />
                  </button>
                  <button
                    type="button"
                    className="qa-icon-button qa-button-quiet"
                    aria-label={t("agile.workbench.archived_items")}
                    onClick={() => changeView("archive")}
                  >
                    <Archive size={16} />
                  </button>
                </div>
              </div>
              {showFilters && (
                <div className="qa-filter-panel" aria-label={t("agile.workbench.planning_filters")}>
                  <label>
                    {t("agile.workbench.classification")}
                    <select
                      className="qa-input"
                      value={filters.kind ?? ""}
                      onChange={(event) => filter({ kind: event.target.value })}
                    >
                      <option value="">{t("agile.workbench.all_classifications")}</option>
                      {Object.entries(agileKinds).map(([value, name]) => (
                        <option key={value} value={value}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {config.data.issue_types.length > 0 && (
                    <label>
                      {t("agile.workbench.issue_type")}
                      <select
                        className="qa-input"
                        value={filters.issue_type ?? ""}
                        onChange={(event) => filter({ issue_type: event.target.value })}
                      >
                        <option value="">{t("agile.workbench.all_issue_types")}</option>
                        {config.data.issue_types.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    {t("agile.workbench.state")}
                    <select
                      className="qa-input"
                      value={filters.state ?? ""}
                      onChange={(event) => filter({ state: event.target.value || undefined })}
                    >
                      <option value="">{t("agile.workbench.all_states")}</option>
                      {config.data.states.map((state) => (
                        <option key={state.id} value={state.id}>
                          {state.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("agile.workbench.severity")}
                    <select
                      className="qa-input"
                      value={filters.severity ?? ""}
                      onChange={(event) => filter({ severity: event.target.value })}
                    >
                      <option value="">{t("agile.workbench.all_severities")}</option>
                      {Object.entries(agileSeverities).map(([value, name]) => (
                        <option key={value} value={value}>
                          {name}
                        </option>
                      ))}
                      {config.data.severities.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    {t("agile.workbench.swimlane")}
                    <select
                      className="qa-input"
                      value={filters.lane ?? ""}
                      onChange={(event) => filter({ lane: event.target.value })}
                    >
                      <option value="">{t("agile.workbench.all_swimlanes")}</option>
                      <option value="_unassigned">{t("agile.workbench.unassigned")}</option>
                      {config.data.lanes.map((lane) => (
                        <option key={lane.id} value={lane.id}>
                          {lane.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="qa-checkbox">
                    <input
                      type="checkbox"
                      checked={filters.blocked === true}
                      onChange={(event) => filter({ blocked: event.target.checked ? true : undefined })}
                    />
                    {t("agile.workbench.blocked_only")}
                  </label>
                  <button
                    type="button"
                    className="qa-button qa-button-quiet self-end"
                    onClick={() => {
                      setFilters({ page: 1 });
                      setSearch("");
                      setSelected([]);
                    }}
                  >
                    {t("agile.workbench.clear_filters")}
                  </button>
                </div>
              )}
              <div className="qa-body">
                {selected.length > 0 && (
                  <div className="qa-selection">
                    <strong>{t("agile.workbench.selected_count", { count: selected.length })}</strong>
                    <select
                      aria-label={t("agile.workbench.allocate_to_sprint")}
                      className="qa-input"
                      value={targetCycle}
                      onChange={(event) => setTargetCycle(event.target.value)}
                    >
                      <option value="">{t("agile.workbench.unscheduled_backlog")}</option>
                      {cycles.data?.results.map((cycle) => (
                        <option key={cycle.id} value={cycle.id}>
                          {cycle.name}
                        </option>
                      ))}
                    </select>
                    <label className="qa-checkbox gap-2">
                      <input
                        type="checkbox"
                        checked={includeChildren}
                        onChange={(event) => setIncludeChildren(event.target.checked)}
                      />
                      {t("agile.workbench.include_tasks")}
                    </label>
                    <button
                      type="button"
                      className="qa-button"
                      disabled={busy}
                      onClick={() =>
                        void action(async () => {
                          await agileService.assign(
                            workspaceSlug,
                            projectId,
                            selected,
                            targetCycle || null,
                            includeChildren
                          );
                          setSelected([]);
                        }, t("agile.workbench.allocation_saved"))
                      }
                    >
                      {t("agile.workbench.allocate")}
                    </button>
                    <button type="button" className="qa-button qa-button-quiet" onClick={() => setSelected([])}>
                      {t("agile.workbench.clear")}
                    </button>
                  </div>
                )}
                {backlog.error && (
                  <div className="qa-empty" role="alert">
                    {t("agile.workbench.could_not_load_items")}{" "}
                    <button className="qa-button" onClick={() => void backlog.mutate()}>
                      {t("agile.workbench.retry")}
                    </button>
                  </div>
                )}
                {backlog.isLoading && (
                  <div className="qa-empty" role="status">
                    {t("agile.workbench.loading_items")}
                  </div>
                )}
                {!backlog.isLoading &&
                  !backlog.error &&
                  (view === "board" ? (
                    <>
                      <div className="qa-section-heading mb-3">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className="qa-button qa-button-quiet"
                            aria-pressed={!taskboard}
                            onClick={() => setTaskboard(false)}
                          >
                            {t("agile.workbench.swimlanes")}
                          </button>
                          <button
                            type="button"
                            className="qa-button qa-button-quiet"
                            aria-pressed={taskboard}
                            onClick={() => setTaskboard(true)}
                          >
                            {t("agile.workbench.taskboard")}
                          </button>
                        </div>
                        <label className="flex items-center gap-2 text-12 text-secondary">
                          {t("agile.workbench.density")}
                          <select
                            className="qa-input"
                            value={zoom}
                            onChange={(event) => setZoom(event.target.value as typeof zoom)}
                          >
                            <option value="comfortable">{t("agile.workbench.comfortable")}</option>
                            <option value="compact">{t("agile.workbench.compact")}</option>
                          </select>
                        </label>
                      </div>
                      <AgileKanban
                        projectId={projectId}
                        config={config.data}
                        items={items}
                        onEdit={setEditor}
                        onMove={move}
                        groupBy={taskboard ? "parent" : "lane"}
                        zoom={zoom}
                        busy={busy}
                      />
                      <p className="mt-3 text-12 text-secondary">{t("agile.workbench.board_hint")}</p>
                    </>
                  ) : (
                    <div className="qa-planning-layout">
                      <div className="min-w-0">
                        <div className="qa-section-heading">
                          <h2>
                            {view === "sprints" && filters.cycle && filters.cycle !== "backlog"
                              ? (cycles.data?.results.find((cycle) => cycle.id === filters.cycle)?.name ??
                                t("agile.workbench.sprint_stories"))
                              : filters.kind === "epic"
                                ? t("agile.workbench.epics")
                                : t("agile.workbench.product_backlog")}
                            <span className="qa-count">
                              {t("agile.workbench.items_count", { count: backlog.data?.count ?? 0 })}
                            </span>
                          </h2>
                        </div>
                        <div className="qa-list-head">
                          <label className="qa-checkbox">
                            <input
                              type="checkbox"
                              aria-label={t("agile.workbench.select_all")}
                              checked={items.length > 0 && selected.length === items.length}
                              disabled={!items.length}
                              onChange={(event) =>
                                setSelected(event.target.checked ? items.map((item) => item.id) : [])
                              }
                            />
                          </label>
                          <span>{t("agile.workbench.col_work_item")}</span>
                          <span className="qa-row-state">{t("agile.workbench.col_status")}</span>
                          <span className="text-right">{t("agile.workbench.col_points")}</span>
                          <span />
                        </div>
                        {items.map((item, index) => (
                          <article key={item.id} className="qa-row" data-selected={selected.includes(item.id)}>
                            <label className="qa-checkbox">
                              <input
                                type="checkbox"
                                aria-label={t("agile.workbench.select_item", { identifier: item.identifier })}
                                checked={selected.includes(item.id)}
                                onChange={(event) =>
                                  setSelected((previous) =>
                                    event.target.checked
                                      ? [...previous, item.id]
                                      : previous.filter((id) => id !== item.id)
                                  )
                                }
                              />
                            </label>
                            <button type="button" className="qa-title-button" onClick={() => setEditor(item)}>
                              <span className="qa-item-ref">{item.identifier}</span>
                              {item.name}
                              <span className="qa-item-meta">
                                {item.kind !== "story" && <span>{agileKinds[item.kind]}</span>}
                                {item.kind === "epic" && (
                                  <span>
                                    {t("agile.workbench.linked_done", {
                                      done: item.completed_linked_items,
                                      total: item.linked_items,
                                    })}
                                  </span>
                                )}
                                {item.blocked_note && (
                                  <span className="qa-blocked flex items-center gap-1">
                                    <Ban size={11} />
                                    {t("agile.workbench.blocked")}
                                  </span>
                                )}
                                {item.labels.slice(0, 2).map((label) => (
                                  <span key={label.id} className="qa-tag">
                                    {label.name}
                                  </span>
                                ))}
                                <span className="qa-mobile-state">
                                  <StateLabel name={item.state_name} color={item.state_color} />
                                </span>
                              </span>
                            </button>
                            <div className="qa-row-state">
                              <StateLabel name={item.state_name} color={item.state_color} />
                            </div>
                            <span className="qa-points">{item.total_role_points ?? "—"}</span>
                            <Menu as="div" className="relative">
                              <Menu.Button
                                className="qa-icon-button qa-button-quiet"
                                aria-label={t("agile.workbench.actions_for", { identifier: item.identifier })}
                              >
                                <MoreHorizontal size={17} />
                              </Menu.Button>
                              <Menu.Items className="qa-menu">
                                <Menu.Item>
                                  <button type="button" onClick={() => setEditor(item)}>
                                    {t("agile.workbench.edit_properties")}
                                  </button>
                                </Menu.Item>
                                <Menu.Item>
                                  <Link
                                    className="flex min-h-8 items-center gap-2 px-2"
                                    to={`/${workspaceSlug}/browse/${item.identifier}/`}
                                  >
                                    <ArrowRight size={14} />
                                    {t("agile.workbench.open_full")}
                                  </Link>
                                </Menu.Item>
                                {item.kind !== "task" && (
                                  <Menu.Item>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setParent(item);
                                        setCreating(true);
                                      }}
                                    >
                                      <Plus size={14} />
                                      {t("agile.workbench.add_child_tasks")}
                                    </button>
                                  </Menu.Item>
                                )}
                                <Menu.Item>
                                  <button
                                    type="button"
                                    disabled={busy || index === 0}
                                    onClick={() =>
                                      void action(
                                        () =>
                                          agileService.reorder(
                                            workspaceSlug,
                                            projectId,
                                            item.id,
                                            items[index - 1].id,
                                            "before",
                                            order
                                          ),
                                        t("agile.workbench.order_saved")
                                      )
                                    }
                                  >
                                    <ArrowUp size={14} />
                                    {t("agile.workbench.move_up")}
                                  </button>
                                </Menu.Item>
                                <Menu.Item>
                                  <button
                                    type="button"
                                    disabled={busy || index === items.length - 1}
                                    onClick={() =>
                                      void action(
                                        () =>
                                          agileService.reorder(
                                            workspaceSlug,
                                            projectId,
                                            item.id,
                                            items[index + 1].id,
                                            "after",
                                            order
                                          ),
                                        t("agile.workbench.order_saved")
                                      )
                                    }
                                  >
                                    <ArrowDown size={14} />
                                    {t("agile.workbench.move_down")}
                                  </button>
                                </Menu.Item>
                                <Menu.Item>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      void action(
                                        () => agileService.move(workspaceSlug, projectId, item, { archive: true }),
                                        t("agile.workbench.item_archived", { identifier: item.identifier })
                                      )
                                    }
                                  >
                                    <Archive size={14} />
                                    {t("agile.workbench.archive")}
                                  </button>
                                </Menu.Item>
                              </Menu.Items>
                            </Menu>
                          </article>
                        ))}
                        {items.length === 0 && (
                          <EmptyState title={t("agile.workbench.no_matching_title")}>
                            {t("agile.workbench.no_matching_body")}
                          </EmptyState>
                        )}
                      </div>
                      {sprintRail}
                    </div>
                  ))}
                {((filters.page ?? 1) > 1 || backlog.data?.next_page) && (
                  <div className="qa-pagination">
                    <span className="text-12 text-secondary">
                      {t("agile.workbench.page_number", { page: filters.page ?? 1 })}
                    </span>
                    <button
                      type="button"
                      className="qa-button"
                      disabled={(filters.page ?? 1) === 1 || busy}
                      onClick={() => {
                        setFilters((previous) => ({ ...previous, page: (previous.page ?? 1) - 1 }));
                        setSelected([]);
                      }}
                    >
                      {t("agile.workbench.previous")}
                    </button>
                    <button
                      type="button"
                      className="qa-button"
                      disabled={!backlog.data?.next_page || busy}
                      onClick={() => {
                        setFilters((previous) => ({ ...previous, page: (previous.page ?? 1) + 1 }));
                        setSelected([]);
                      }}
                    >
                      {t("agile.workbench.next")}
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
          {view === "settings" && (
            <div className="qa-body qa-settings">
              <AgileSettings
                key={config.data.version}
                workspaceSlug={workspaceSlug}
                projectId={projectId}
                config={config.data}
                onSaved={() => void refresh()}
              />
            </div>
          )}
          {view === "reports" && <InsightsPage workspaceSlug={workspaceSlug} projectId={projectId} />}
          {view === "activity" && (
            <div className="qa-body">
              <AgileTimeline workspaceSlug={workspaceSlug} projectId={projectId} />
            </div>
          )}
          {view === "team" && (
            <div className="qa-body">
              <AgileTeam workspaceSlug={workspaceSlug} projectId={projectId} />
            </div>
          )}
          {view === "wiki" && (
            <div className="qa-body">
              <AgileWiki workspaceSlug={workspaceSlug} projectId={projectId} />
            </div>
          )}
          {view === "archive" && (
            <div className="qa-body">
              <div className="qa-section-heading">
                <h2>
                  {t("agile.workbench.archived_work")}
                  <span className="qa-count">{archive.data?.count ?? 0}</span>
                </h2>
                <button className="qa-button qa-button-quiet" type="button" onClick={() => changeView("board")}>
                  {t("agile.workbench.back_to_board")}
                </button>
              </div>
              {archive.isLoading && (
                <p role="status" className="qa-empty">
                  {t("agile.workbench.loading_archive")}
                </p>
              )}
              {archive.error && (
                <button className="qa-button mt-4" onClick={() => void archive.mutate()}>
                  {t("agile.workbench.retry_archive")}
                </button>
              )}
              {archive.data?.results.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-4 border-b border-subtle py-3">
                  <p>
                    <span className="qa-item-ref">{item.identifier}</span>
                    {item.name}
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    className="qa-button"
                    onClick={() =>
                      void action(
                        () => agileService.restore(workspaceSlug, projectId, item.id),
                        t("agile.workbench.item_restored", { identifier: item.identifier })
                      )
                    }
                  >
                    {t("agile.workbench.restore")}
                  </button>
                </div>
              ))}
              {archive.data?.count === 0 && (
                <EmptyState title={t("agile.workbench.no_archived_title")}>
                  {t("agile.workbench.no_archived_body")}
                </EmptyState>
              )}
              {(archivePage > 1 || archive.data?.next_page) && (
                <div className="qa-pagination">
                  <button
                    type="button"
                    className="qa-button"
                    disabled={archivePage === 1}
                    onClick={() => setArchivePage((page) => page - 1)}
                  >
                    {t("agile.workbench.previous")}
                  </button>
                  <button
                    type="button"
                    className="qa-button"
                    disabled={!archive.data?.next_page}
                    onClick={() => setArchivePage((page) => page + 1)}
                  >
                    {t("agile.workbench.next")}
                  </button>
                </div>
              )}
            </div>
          )}
          {editor && (
            <AgileDialog title={t("agile.workbench.item_properties")} onClose={() => setEditor(null)}>
              <div className="mb-5 flex items-center justify-between gap-3">
                <Link
                  className="flex min-h-8 items-center gap-2 text-accent-primary"
                  to={`/${workspaceSlug}/browse/${editor.identifier}/`}
                >
                  <ArrowRight size={14} />
                  {t("agile.workbench.open_full")}
                </Link>
                <AgileVote workspaceSlug={workspaceSlug} projectId={projectId} issueId={editor.id} />
              </div>
              <form
                className="qa-form-grid mb-6"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  // The swimlane is edited with the other properties below.
                  move(editor, String(data.get("state")));
                }}
              >
                <label className="qa-field">
                  {t("agile.workbench.move_to_state")}
                  <select className="qa-input" name="state" defaultValue={editor.state_id ?? ""}>
                    {config.data.states
                      .filter(
                        (state) =>
                          !config.data?.workflows[editor.kind] || config.data.workflows[editor.kind]?.includes(state.id)
                      )
                      .map((state) => (
                        <option key={state.id} value={state.id}>
                          {state.name}
                        </option>
                      ))}
                  </select>
                </label>
                <button type="submit" disabled={busy} className="qa-button self-end justify-self-start">
                  {t("agile.workbench.move_work_item")}
                </button>
              </form>
              <AgileItemEditor
                key={`${editor.id}-${editor.version}`}
                workspaceSlug={workspaceSlug}
                projectId={projectId}
                item={editor}
                config={config.data}
                onSaved={() => {
                  setEditor(null);
                  void refresh();
                  setNotice(t("agile.workbench.item_saved"));
                }}
                onCancel={() => setEditor(null)}
              />
              <div className="mt-6 border-t border-subtle pt-3">
                <AgileHistory workspaceSlug={workspaceSlug} projectId={projectId} issueId={editor.id} />
              </div>
              {config.data.can_configure && (
                <AgileTransfer
                  workspaceSlug={workspaceSlug}
                  projectId={projectId}
                  item={editor}
                  onDone={(message) => {
                    setEditor(null);
                    setNotice(message);
                    void refresh();
                  }}
                />
              )}
            </AgileDialog>
          )}
        </>
      )}
      {creating && (
        <AgileDialog
          title={
            parent
              ? t("agile.workbench.add_tasks_to", { identifier: parent.identifier })
              : t("agile.workbench.create_items")
          }
          onClose={() => {
            if (!busy) {
              setCreating(false);
              setParent(null);
            }
          }}
        >
          <form onSubmit={create} className="space-y-5">
            <p className="text-13 text-secondary">{parent ? parent.name : t("agile.workbench.bulk_hint")}</p>
            {!parent && (
              <label className="qa-field">
                {t("agile.workbench.classification")}
                <select className="qa-input" name="kind">
                  {Object.entries(agileKinds).map(([value, name]) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="qa-field">
              {t("agile.workbench.titles")}
              <textarea
                required
                className="qa-input"
                name="names"
                rows={6}
                placeholder={t("agile.workbench.titles_placeholder")}
              />
            </label>
            {error && (
              <p role="alert" className="qa-blocked text-13">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="qa-button"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setParent(null);
                }}
              >
                {t("agile.workbench.cancel")}
              </button>
              <button type="submit" className="qa-button qa-button-primary" disabled={busy}>
                {busy ? t("agile.workbench.creating") : t("agile.workbench.create_items")}
              </button>
            </div>
          </form>
        </AgileDialog>
      )}
    </section>
  );
}
