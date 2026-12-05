// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// The workspace Status page, after Shortcut's: people across workflow states, as Swimlanes (a
// row per person, cards in state columns), Columns (a column per person, stacked by state) or
// Compact (a row per person, one small mark per story).

import { useMemo, useState } from "react";
import { Link } from "react-router";
import useSWR from "swr";
import {
  Bug,
  Calendar,
  ChevronDown,
  ChevronRight,
  Download,
  Flag,
  Grid2x2,
  Layers,
  Rows3,
  Sparkles,
  Tag,
  Columns3,
  Wrench,
} from "lucide-react";
import { cn, renderFormattedDate } from "@plane/utils";
import { ChecklistFilter } from "@/components/common/checklist-filter";
import { planningButton, planningInput } from "@/components/planning/styles";
import { csvCell } from "@/edge/personal-routes";
import { agileService } from "@/services/agile.service";
import {
  cardColor,
  EMPTY_STATUS_FILTER,
  filterStatusItems,
  statusCsvRows,
  statusLanes,
  workflowColumns,
  type TCardColor,
  type TStatusItem,
  type TStoryType,
} from "./status-data";

type TView = "swimlanes" | "columns" | "compact";
const VIEWS: { key: TView; label: string; icon: typeof Rows3 }[] = [
  { key: "swimlanes", label: "Swimlanes", icon: Rows3 },
  { key: "columns", label: "Columns", icon: Columns3 },
  { key: "compact", label: "Compact", icon: Grid2x2 },
];
const TYPES: { id: TStoryType; name: string }[] = [
  { id: "feature", name: "Feature" },
  { id: "bug", name: "Bug" },
  { id: "chore", name: "Chore" },
];
const PRIORITIES = ["urgent", "high", "medium", "low", "none"].map((id) => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
}));

function TypeIcon({ type, color }: { type: TStoryType; color?: string }) {
  const Icon = type === "bug" ? Bug : type === "chore" ? Wrench : Sparkles;
  return <Icon className="size-3.5 shrink-0" style={{ color }} aria-label={type} />;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("") || "?";

function Person({ name }: { name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-11 font-semibold text-accent-primary">
        {initials(name)}
      </span>
      <span className="truncate text-14 font-medium text-primary">{name}</span>
    </span>
  );
}

export function StatusPage({ workspaceSlug }: { workspaceSlug: string }) {
  const [filter, setFilter] = useState(EMPTY_STATUS_FILTER);
  const [onlyWithStories, setOnlyWithStories] = useState(false);
  const [color, setColor] = useState<TCardColor>("type");
  const [view, setView] = useState<TView>("swimlanes");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const { data, error } = useSWR(["workspace-status", workspaceSlug], () =>
    agileService.workspaceStatus(workspaceSlug)
  );
  const names = useMemo(
    () => ({
      members: new Map(data?.members.map((m) => [m.id, m.name])),
      projects: new Map(data?.projects.map((p) => [p.id, p.name])),
      epics: new Map(data?.epics.map((e) => [e.id, e.name])),
    }),
    [data]
  );
  const projectIds = useMemo(() => data?.projects.map((project) => project.id) ?? [], [data]);
  const allColumns = useMemo(() => workflowColumns(filter.workflow, data?.states ?? []), [filter.workflow, data]);
  const columns =
    filter.columns.length === 0 ? allColumns : allColumns.filter((column) => filter.columns.includes(column.key));
  const items = useMemo(() => filterStatusItems(data?.items ?? [], filter, allColumns), [data, filter, allColumns]);
  const lanes = useMemo(() => statusLanes(items, data?.members ?? [], onlyWithStories), [items, data, onlyWithStories]);

  const exportCsv = () => {
    const rows = statusCsvRows(items, names);
    const blob = new Blob([rows.map((row) => row.map(csvCell).join(",")).join("\n")], { type: "text/csv" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "status.csv";
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const toggleLane = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
  };

  const card = (item: TStatusItem) => {
    const overdue = item.target_date !== null && item.state_group !== "completed" && item.target_date < todayIso();
    const edge = cardColor(item, color, projectIds);
    return (
      <Link
        key={item.id}
        to={`/${workspaceSlug}/browse/${item.key}/`}
        className="flex flex-col gap-2 rounded-lg border border-l-[3px] border-subtle bg-surface-1 p-3 hover:shadow-raised-100"
        style={{ borderLeftColor: edge }}
      >
        {item.epic_ids.length > 0 && (
          <span className="truncate text-12 text-tertiary">{names.epics.get(item.epic_ids[0]!)}</span>
        )}
        <span className="text-13 font-medium text-primary">
          {item.subtasks_total > 0 && (
            <span className="mr-1 text-12 text-accent-primary">
              {item.subtasks_done}/{item.subtasks_total}
            </span>
          )}
          {item.name}
        </span>
        {item.target_date && (
          <span
            className={cn(
              "inline-flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-12",
              overdue ? "bg-danger-primary text-on-color" : "bg-layer-2 text-secondary"
            )}
          >
            <Calendar className="size-3" />
            {renderFormattedDate(item.target_date, "MMM dd")}
          </span>
        )}
        <span className="flex items-center justify-between gap-2 text-12 text-secondary">
          <span className="inline-flex items-center gap-1 rounded-md bg-layer-2 px-1.5 py-0.5">
            <TypeIcon type={item.type} color={edge} />#{item.key}
          </span>
          <span className="truncate text-tertiary">{names.projects.get(item.project_id)}</span>
        </span>
      </Link>
    );
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-surface-1 px-page-x py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-13 text-secondary">Who is working on what, across every team&apos;s workflow.</p>
        <button
          type="button"
          className={cn(planningButton, "inline-flex items-center gap-1.5")}
          onClick={exportCsv}
          disabled={items.length === 0}
        >
          <Download className="size-3.5" />
          Export Stories as CSV
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-12 text-secondary">Workflow</span>
            <select
              className={cn(planningInput, "h-8 min-h-8 w-44")}
              value={filter.workflow}
              onChange={(event) => setFilter({ ...filter, workflow: event.target.value, columns: [] })}
            >
              <option value="standard">Standard</option>
              {data?.projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <ChecklistFilter
            label="Epics"
            icon={<Flag className="size-3.5" />}
            options={data?.epics ?? []}
            selected={filter.epics}
            onChange={(epics) => setFilter({ ...filter, epics })}
          />
          <ChecklistFilter
            label="States"
            icon={<Layers className="size-3.5" />}
            options={allColumns.map((column) => ({ id: column.key, name: column.label }))}
            selected={filter.columns}
            onChange={(next) => setFilter({ ...filter, columns: next })}
          />
          <ChecklistFilter
            label="Labels"
            icon={<Tag className="size-3.5" />}
            options={data?.labels ?? []}
            selected={filter.labels}
            onChange={(labels) => setFilter({ ...filter, labels })}
          />
          <ChecklistFilter
            label="Fields"
            options={[
              ...TYPES.map((type) => ({ id: `type:${type.id}`, name: type.name })),
              ...PRIORITIES.map((priority) => ({ id: `priority:${priority.id}`, name: `Priority: ${priority.name}` })),
            ]}
            selected={[
              ...filter.types.map((type) => `type:${type}`),
              ...filter.priorities.map((priority) => `priority:${priority}`),
            ]}
            onChange={(next) =>
              setFilter({
                ...filter,
                types: next.filter((id) => id.startsWith("type:")).map((id) => id.slice(5)),
                priorities: next.filter((id) => id.startsWith("priority:")).map((id) => id.slice(9)),
              })
            }
          />
          <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-subtle px-2.5 text-13 text-primary hover:bg-layer-1-hover">
            <input type="checkbox" checked={onlyWithStories} onChange={(e) => setOnlyWithStories(e.target.checked)} />
            Only Users With Stories
          </label>
        </div>
        <div className="flex items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-12 text-secondary">Card Color</span>
            <select
              className={cn(planningInput, "h-8 min-h-8 w-32")}
              value={color}
              onChange={(event) => setColor(event.target.value as TCardColor)}
            >
              <option value="type">Story type</option>
              <option value="team">Team</option>
              <option value="priority">Priority</option>
            </select>
          </label>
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

      {error && <p className="mt-6 text-13 text-danger-primary">Could not load status. Check your connection.</p>}
      {!data && !error && <p className="mt-6 text-13 text-secondary">Loading status…</p>}
      {data && lanes.length === 0 && (
        <p className="mt-6 text-13 text-secondary">No stories match these filters. Clear a filter to see more.</p>
      )}

      {data && lanes.length > 0 && view === "swimlanes" && (
        <div className="mt-6 flex flex-col gap-3 overflow-x-auto">
          {lanes.map((lane) => (
            <section key={lane.id} className="flex min-w-max rounded-lg border border-subtle">
              <div className="flex w-56 shrink-0 items-start justify-between gap-2 border-r border-subtle p-3">
                <button type="button" className="flex min-w-0 items-center gap-1" onClick={() => toggleLane(lane.id)}>
                  {collapsed.has(lane.id) ? (
                    <ChevronRight className="size-4 text-tertiary" />
                  ) : (
                    <ChevronDown className="size-4 text-tertiary" />
                  )}
                  <Person name={lane.name} />
                </button>
                <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{lane.items.length}</span>
              </div>
              {columns.map((column) => {
                const list = lane.items.filter(column.matches);
                return (
                  <div key={column.key} className="flex w-64 shrink-0 flex-col gap-2 p-3">
                    <span className="flex items-center justify-between text-13 font-medium text-primary">
                      {column.label}
                      {list.length > 0 && (
                        <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{list.length}</span>
                      )}
                    </span>
                    {!collapsed.has(lane.id) && list.map(card)}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}

      {data && lanes.length > 0 && view === "columns" && (
        <div className="mt-6 flex items-start gap-3 overflow-x-auto">
          {lanes.map((lane) => (
            <section key={lane.id} className="flex w-72 shrink-0 flex-col gap-3 rounded-lg border border-subtle p-3">
              <span className="flex items-center justify-between gap-2">
                <Person name={lane.name} />
                <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{lane.items.length}</span>
              </span>
              {/* Done at the top, as in Shortcut: the column reads from finished work down to what is waiting. */}
              {/* A copy, so reversing in place is fine (no toReversed in web code). */}
              {/* oxlint-disable-next-line unicorn/no-array-reverse */}
              {[...columns].reverse().map((column) => {
                const list = lane.items.filter(column.matches);
                return (
                  <div key={column.key} className="flex flex-col gap-2">
                    <span className="flex items-center justify-between text-13 font-medium text-primary">
                      {column.label}
                      {list.length > 0 && (
                        <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{list.length}</span>
                      )}
                    </span>
                    {list.map(card)}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      )}

      {data && lanes.length > 0 && view === "compact" && (
        <div className="mt-6 overflow-x-auto">
          <table className="min-w-max border-collapse rounded-lg border border-subtle text-13">
            <tbody>
              {lanes.map((lane) => (
                <tr key={lane.id} className="border-b border-subtle">
                  <th className="font-normal w-56 border-r border-subtle p-3 text-left">
                    <span className="flex items-center justify-between gap-2">
                      <Person name={lane.name} />
                      <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{lane.items.length}</span>
                    </span>
                  </th>
                  {columns.map((column) => {
                    const list = lane.items.filter(column.matches);
                    return (
                      <td key={column.key} className="w-48 border-r border-subtle p-3 align-top">
                        <span className="flex items-center justify-between font-medium text-primary">
                          {column.label}
                          {list.length > 0 && (
                            <span className="rounded-sm bg-layer-2 px-1.5 text-12 text-secondary">{list.length}</span>
                          )}
                        </span>
                        <span className="mt-1.5 flex flex-wrap gap-1">
                          {list.map((item) => (
                            <Link
                              key={item.id}
                              to={`/${workspaceSlug}/browse/${item.key}/`}
                              title={`${item.key} ${item.name}`}
                              className="inline-flex size-6 items-center justify-center rounded-md bg-layer-2 hover:bg-layer-1-hover"
                            >
                              <TypeIcon type={item.type} color={cardColor(item, color, projectIds)} />
                            </Link>
                          ))}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const todayIso = () => new Date().toISOString().slice(0, 10);
