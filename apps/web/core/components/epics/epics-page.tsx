// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// The workspace Epics page, after Shortcut's: Kanban (To Do / In Progress / Done), Column
// (Unstarted / Started / Done, paged, each can be expanded) and Table, with one filter row.

import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import useSWR from "swr";
import {
  Calendar,
  Columns3,
  FileText,
  Flag,
  History,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Rows3,
  Search,
  SignalHigh,
  Tag,
  User,
  Users,
} from "lucide-react";
import { calculateTimeAgo, cn, renderFormattedDate } from "@plane/utils";
import { ChecklistFilter } from "@/components/common/checklist-filter";
import { planningError, planningInput } from "@/components/planning/styles";
import { agileService } from "@/services/agile.service";
import {
  EMPTY_EPIC_FILTER,
  EPIC_COLUMNS,
  epicColumn,
  epicProgress,
  filterEpics,
  groupEpics,
  pageOf,
  type TEpic,
  type TEpicColumn,
  type TEpicGroupBy,
  type TEpicsResponse,
} from "./epics-data";

type TView = "table" | "column" | "kanban";
const VIEWS: { key: TView; label: string; icon: typeof Rows3 }[] = [
  { key: "table", label: "Table view", icon: Rows3 },
  { key: "column", label: "Column view", icon: Columns3 },
  { key: "kanban", label: "Kanban view", icon: LayoutGrid },
];
const COLUMN_PAGE = 10;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("") || "?";

function Owners({ ids, names }: { ids: string[]; names: Map<string, string> }) {
  if (ids.length === 0) return <span className="text-12 text-tertiary">No owner</span>;
  return (
    <span className="flex -space-x-1">
      {ids.slice(0, 3).map((id) => {
        const name = names.get(id) ?? "Former member";
        return (
          <span
            key={id}
            title={name}
            className="border-surface-1 inline-flex size-6 items-center justify-center rounded-full border bg-accent-subtle text-11 font-semibold text-accent-primary"
          >
            {initials(name)}
          </span>
        );
      })}
    </span>
  );
}

function ProgressBar({ percent }: { percent: number }) {
  return (
    <span className="block h-1.5 w-full max-w-56 overflow-hidden rounded-full bg-layer-2" aria-hidden>
      <span className="block h-full rounded-full bg-success-primary" style={{ width: `${percent}%` }} />
    </span>
  );
}

function Chip({ icon, children, title }: { icon: React.ReactNode; children: React.ReactNode; title: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-1 rounded-md bg-layer-2 px-1.5 py-0.5 text-12 text-secondary"
    >
      {icon}
      {children}
    </span>
  );
}

function EpicCard({
  epic,
  slug,
  names,
  teams,
  showState,
}: {
  epic: TEpic;
  slug: string;
  names: Map<string, string>;
  teams: Map<string, string>;
  showState: boolean;
}) {
  return (
    <Link
      to={`/${slug}/browse/${epic.key}/`}
      className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4 hover:border-strong hover:shadow-raised-100"
    >
      <span className="text-14 font-medium text-primary">{epic.name}</span>
      <ProgressBar percent={epicProgress(epic)} />
      <span className="flex flex-wrap gap-1.5">
        {showState && (
          <Chip icon={<Flag className="size-3" />} title="State">
            {epic.state_name || EPIC_COLUMNS.find((c) => c.key === epicColumn(epic.state_group))!.kanban}
          </Chip>
        )}
        <Chip icon={<FileText className="size-3" />} title="Stories">
          {epic.stories}
        </Chip>
        <Chip icon={<SignalHigh className="size-3" />} title="Points">
          {epic.points}
        </Chip>
        {epic.target_date && (
          <Chip icon={<Calendar className="size-3" />} title="Target date">
            {renderFormattedDate(epic.target_date, "MMM dd")}
          </Chip>
        )}
        <Chip icon={<History className="size-3" />} title="Last updated">
          {calculateTimeAgo(epic.updated_at)}
        </Chip>
      </span>
      <span className="flex items-center gap-2 text-12 text-tertiary">
        <Users className="size-3.5" />
        <span className="truncate">{teams.get(epic.project_id)}</span>
        <span aria-hidden>·</span>
        <Owners ids={epic.owner_ids} names={names} />
      </span>
    </Link>
  );
}

/** "Add Epic +": a name and the project (team) it belongs to. */
function AddEpic({
  slug,
  projects,
  defaultProject,
  onAdded,
}: {
  slug: string;
  projects: TEpicsResponse["projects"];
  defaultProject?: string;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [project, setProject] = useState(defaultProject ?? projects[0]?.id ?? "");
  const [error, setError] = useState("");
  if (projects.length === 0) return null;
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-lg border border-dashed border-subtle py-2.5 text-13 text-secondary hover:bg-layer-1-hover"
      >
        Add Epic +
      </button>
    );
  }
  const submit = async () => {
    if (!name.trim() || !project) return;
    try {
      await agileService.create(slug, project, [name.trim()], "epic");
      setName("");
      setOpen(false);
      setError("");
      onAdded();
    } catch (err) {
      setError(planningError(err));
    }
  };
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- the form opens because someone asked to type
        autoFocus
        aria-label="Epic name"
        placeholder="Epic name"
        className={planningInput}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
      />
      <select
        aria-label="Team"
        className={planningInput}
        value={project}
        onChange={(event) => setProject(event.target.value)}
      >
        {projects.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
      {error && <p className="text-12 text-danger-primary">{error}</p>}
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded-md bg-accent-primary px-3 py-1 text-13 font-semibold text-on-color disabled:opacity-50"
          disabled={!name.trim()}
        >
          Add epic
        </button>
        <button type="button" className="px-2 text-13 text-secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function EpicsPage({ workspaceSlug }: { workspaceSlug: string }) {
  const [params, setParams] = useSearchParams();
  const view: TView =
    params.get("view") === "kanban" || params.get("view") === "column" ? (params.get("view") as TView) : "table";
  const [filter, setFilter] = useState(EMPTY_EPIC_FILTER);
  const [groupBy, setGroupBy] = useState<TEpicGroupBy>("none");
  const [expanded, setExpanded] = useState<TEpicColumn | null>(null);
  const [pages, setPages] = useState<Record<string, number>>({});

  const { data, error, mutate } = useSWR(["workspace-epics", workspaceSlug], () =>
    agileService.workspaceEpics(workspaceSlug)
  );
  const names = useMemo(() => new Map(data?.members.map((m) => [m.id, m.name])), [data]);
  const teams = useMemo(() => new Map(data?.projects.map((p) => [p.id, p.name])), [data]);
  const epics = useMemo(() => filterEpics(data?.epics ?? [], filter), [data, filter]);
  const byColumn = (key: TEpicColumn) => epics.filter((epic) => epicColumn(epic.state_group) === key);

  const setView = (next: TView) => {
    const copy = new URLSearchParams(params);
    if (next === "table") copy.delete("view");
    else copy.set("view", next);
    setParams(copy, { replace: true });
  };
  const add = (
    <AddEpic
      slug={workspaceSlug}
      projects={data?.projects ?? []}
      defaultProject={filter.projects.length === 1 ? filter.projects[0] : undefined}
      onAdded={() => void mutate()}
    />
  );
  const card = (epic: TEpic) => (
    <EpicCard
      key={epic.id}
      epic={epic}
      slug={workspaceSlug}
      names={names}
      teams={teams}
      showState={view === "column"}
    />
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-surface-1 px-page-x py-4">
      <p className="text-13 text-secondary">
        Large pieces of work across your projects, with how many of their stories are done.
      </p>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-12 text-secondary">Filter</span>
            <span className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-tertiary" />
              <input
                type="search"
                placeholder="Search Epics..."
                className={cn(planningInput, "h-8 min-h-8 w-56 pl-8")}
                value={filter.search}
                onChange={(event) => setFilter({ ...filter, search: event.target.value })}
              />
            </span>
          </label>
          <ChecklistFilter
            label="Owners"
            icon={<User className="size-3.5" />}
            options={data?.members ?? []}
            selected={filter.owners}
            onChange={(owners) => setFilter({ ...filter, owners })}
          />
          <ChecklistFilter
            label="Teams"
            icon={<Users className="size-3.5" />}
            options={data?.projects ?? []}
            selected={filter.projects}
            onChange={(projects) => setFilter({ ...filter, projects })}
          />
          <ChecklistFilter
            label="States"
            icon={<Flag className="size-3.5" />}
            options={EPIC_COLUMNS.map((column) => ({ id: column.key, name: column.kanban }))}
            selected={filter.columns}
            onChange={(columns) => setFilter({ ...filter, columns: columns as TEpicColumn[] })}
          />
          <ChecklistFilter
            label="Labels"
            icon={<Tag className="size-3.5" />}
            options={data?.labels ?? []}
            selected={filter.labels}
            onChange={(labels) => setFilter({ ...filter, labels })}
          />
        </div>
        <div className="flex items-end gap-2">
          {view === "table" && (
            <label className="flex flex-col gap-1">
              <span className="text-12 text-secondary">Group By</span>
              <select
                className={cn(planningInput, "h-8 min-h-8 w-32")}
                value={groupBy}
                onChange={(event) => setGroupBy(event.target.value as TEpicGroupBy)}
              >
                <option value="none">None</option>
                <option value="state">State</option>
                <option value="team">Team</option>
                <option value="owner">Owner</option>
              </select>
            </label>
          )}
          <div className="flex flex-col gap-1">
            <span className="text-12 text-secondary">View</span>
            <span className="flex h-8 rounded-md border border-subtle p-0.5">
              {VIEWS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  title={item.label}
                  aria-label={item.label}
                  aria-pressed={view === item.key}
                  onClick={() => setView(item.key)}
                  className="inline-flex w-8 items-center justify-center rounded-sm text-tertiary hover:text-primary aria-pressed:bg-accent-subtle aria-pressed:text-accent-primary"
                >
                  <item.icon className="size-4" />
                </button>
              ))}
            </span>
          </div>
        </div>
      </div>

      {error && <p className="mt-6 text-13 text-danger-primary">Could not load epics. Check your connection.</p>}
      {!data && !error && <p className="mt-6 text-13 text-secondary">Loading epics…</p>}
      {data && data.epics.length === 0 && (
        <div className="mt-6 max-w-md rounded-lg border border-dashed border-subtle p-6">
          <p className="text-14 font-medium text-primary">No epics yet</p>
          <p className="mt-1 text-13 text-secondary">
            An epic groups the stories of one larger goal. Add one, then link stories to it from a work item&apos;s
            Agile details.
          </p>
          <div className="mt-3">{add}</div>
        </div>
      )}

      {data && data.epics.length > 0 && view === "kanban" && (
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {EPIC_COLUMNS.map((column) => (
            <section key={column.key} className="flex flex-col gap-3">
              <h2 className="flex items-center gap-2 text-14 font-medium text-primary">
                {column.kanban}
                <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">
                  {byColumn(column.key).length}
                </span>
              </h2>
              {column.key === "todo" && add}
              {byColumn(column.key).map(card)}
            </section>
          ))}
        </div>
      )}

      {data && data.epics.length > 0 && view === "column" && (
        <div className={cn("mt-6 grid gap-4", expanded ? "grid-cols-1" : "md:grid-cols-[1fr_2fr_1fr]")}>
          {EPIC_COLUMNS.filter((column) => !expanded || expanded === column.key).map((column) => {
            const list = byColumn(column.key);
            const paged = pageOf(list, pages[column.key] ?? 1, COLUMN_PAGE);
            const first = list.length === 0 ? 0 : (paged.page - 1) * COLUMN_PAGE + 1;
            return (
              <section key={column.key} className="flex flex-col gap-3">
                <h2 className="flex items-center gap-2 text-16 font-medium text-primary">
                  {column.column}
                  <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{list.length}</span>
                  <button
                    type="button"
                    aria-label={expanded ? `Show all columns` : `Expand ${column.column}`}
                    title={expanded ? "Show all columns" : "Expand"}
                    onClick={() => setExpanded(expanded ? null : column.key)}
                    className="hover:text-accent-primary-hover text-accent-primary"
                  >
                    {expanded ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                  </button>
                  {list.length > 0 && (
                    <span className="font-normal ml-auto text-12 text-tertiary">
                      ({first}–{first + paged.items.length - 1})
                    </span>
                  )}
                </h2>
                {list.length === 0 && (
                  <p className="text-center text-13 text-secondary">
                    There are no {column.column.toLowerCase()} epics.
                  </p>
                )}
                {paged.items.map(card)}
                {list.length > 0 && (
                  <nav className="flex items-center justify-center gap-2 text-13" aria-label={`${column.column} pages`}>
                    <button
                      type="button"
                      disabled={paged.page === 1}
                      onClick={() => setPages({ ...pages, [column.key]: paged.page - 1 })}
                      className="px-2 text-secondary disabled:opacity-40"
                      aria-label="Previous page"
                    >
                      ‹
                    </button>
                    <span className="rounded-md border border-subtle px-2">{paged.page}</span>
                    <button
                      type="button"
                      disabled={paged.page === paged.pages}
                      onClick={() => setPages({ ...pages, [column.key]: paged.page + 1 })}
                      className="px-2 text-secondary disabled:opacity-40"
                      aria-label="Next page"
                    >
                      ›
                    </button>
                  </nav>
                )}
              </section>
            );
          })}
        </div>
      )}

      {data && data.epics.length > 0 && view === "table" && (
        <div className="mt-6 overflow-x-auto">
          <table className="w-full min-w-[880px] border-collapse text-13">
            <thead>
              <tr className="border-b border-subtle text-left text-secondary">
                <th className="py-2 pr-3 font-medium">ID</th>
                <th className="py-2 pr-3 font-medium">Name</th>
                <th className="py-2 pr-3 text-right font-medium">Stories</th>
                <th className="py-2 pr-3 text-right font-medium">Points</th>
                <th className="py-2 pr-3 font-medium">Teams</th>
                <th className="py-2 pr-3 font-medium">Owners</th>
                <th className="py-2 pr-3 font-medium">State</th>
                <th className="py-2 font-medium">Progress</th>
              </tr>
            </thead>
            {groupEpics(epics, groupBy, data).map((group) => (
              <tbody key={group.key}>
                {groupBy !== "none" && (
                  <tr>
                    <th colSpan={8} className="bg-layer-1 py-1.5 pl-2 text-left text-12 font-semibold text-secondary">
                      {group.label} <span className="font-normal text-tertiary">{group.epics.length}</span>
                    </th>
                  </tr>
                )}
                {group.epics.map((epic) => (
                  <tr key={`${group.key}-${epic.id}`} className="border-b border-subtle hover:bg-layer-1-hover">
                    <td className="py-2.5 pr-3 text-secondary">{epic.key}</td>
                    <td className="py-2.5 pr-3">
                      <Link to={`/${workspaceSlug}/browse/${epic.key}/`} className="text-primary hover:underline">
                        {epic.name}
                      </Link>
                    </td>
                    <td className="py-2.5 pr-3 text-right">{epic.stories}</td>
                    <td className="py-2.5 pr-3 text-right">{epic.points || "-"}</td>
                    <td className="py-2.5 pr-3 text-secondary">{teams.get(epic.project_id)}</td>
                    <td className="py-2.5 pr-3">
                      <Owners ids={epic.owner_ids} names={names} />
                    </td>
                    <td className="py-2.5 pr-3">{epic.state_name}</td>
                    <td className="py-2.5">
                      <span className="flex items-center gap-2">
                        <ProgressBar percent={epicProgress(epic)} />
                        <span className="w-10 text-right text-secondary">{epicProgress(epic)}%</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          <p className="mt-3 text-13 text-secondary">
            Showing {epics.length === 0 ? 0 : 1}–{epics.length} of {epics.length} results
          </p>
        </div>
      )}
    </div>
  );
}
