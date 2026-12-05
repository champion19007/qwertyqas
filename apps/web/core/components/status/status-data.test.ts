// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import {
  cardColor,
  EMPTY_STATUS_FILTER,
  filterStatusItems,
  STANDARD_COLUMNS,
  statusCsvRows,
  statusLanes,
  workflowColumns,
  type TStatusItem,
} from "./status-data";

const item = (fields: Partial<TStatusItem>): TStatusItem => ({
  id: "i",
  key: "LCH-1",
  name: "Story",
  project_id: "p1",
  type: "feature",
  priority: "none",
  target_date: null,
  owner_ids: [],
  label_ids: [],
  state_id: "s-backlog",
  state_name: "Backlog",
  state_group: "backlog",
  epic_ids: [],
  subtasks_done: 0,
  subtasks_total: 0,
  ...fields,
});

const columnOf = (story: TStatusItem) => STANDARD_COLUMNS.find((column) => column.matches(story))?.label;

describe("status page data", () => {
  it("puts stories in the standard columns, with review states as In Review", () => {
    expect(columnOf(item({ state_group: "unstarted", state_name: "Todo" }))).toBe("To Do");
    expect(columnOf(item({ state_group: "started", state_name: "In Progress" }))).toBe("In Progress");
    expect(columnOf(item({ state_group: "started", state_name: "Code review" }))).toBe("In Review");
    expect(columnOf(item({ state_group: "completed", state_name: "Done" }))).toBe("Done");
    expect(columnOf(item({}))).toBe("Backlog");
  });

  it("uses one team's own states for its workflow", () => {
    const states = [
      { id: "a", name: "Open", group: "unstarted", project_id: "p1" },
      { id: "b", name: "Shipped", group: "completed", project_id: "p1" },
      { id: "c", name: "Dropped", group: "cancelled", project_id: "p1" },
      { id: "d", name: "Other", group: "started", project_id: "p2" },
    ];
    expect(workflowColumns("p1", states).map((column) => column.label)).toEqual(["Open", "Shipped"]);
    expect(workflowColumns("standard", states)).toBe(STANDARD_COLUMNS);
  });

  it("filters by workflow, state, epic, label, type and priority", () => {
    const items = [
      item({ id: "a", epic_ids: ["e1"], label_ids: ["l1"], type: "bug", priority: "high" }),
      item({ id: "b", project_id: "p2", state_group: "completed", state_name: "Done" }),
    ];
    const ids = (filter: Partial<typeof EMPTY_STATUS_FILTER>) =>
      filterStatusItems(items, { ...EMPTY_STATUS_FILTER, ...filter }, STANDARD_COLUMNS).map((story) => story.id);
    expect(ids({})).toEqual(["a", "b"]);
    expect(ids({ workflow: "p2" })).toEqual(["b"]);
    expect(ids({ columns: ["done"] })).toEqual(["b"]);
    expect(ids({ epics: ["e1"] })).toEqual(["a"]);
    expect(ids({ labels: ["l1"], types: ["bug"], priorities: ["high"] })).toEqual(["a"]);
    expect(ids({ types: ["chore"] })).toEqual([]);
  });

  it("makes a lane per member, then Unassigned, optionally only members with stories", () => {
    const members = [
      { id: "u1", name: "Alice" },
      { id: "u2", name: "Bob" },
    ];
    const items = [item({ id: "a", owner_ids: ["u1"] }), item({ id: "b" })];
    const summary = (only: boolean) =>
      statusLanes(items, members, only).map((lane) => [lane.name, lane.items.map((story) => story.id)]);
    expect(summary(false)).toEqual([
      ["Alice", ["a"]],
      ["Bob", []],
      ["Unassigned", ["b"]],
    ]);
    expect(summary(true)).toEqual([
      ["Alice", ["a"]],
      ["Unassigned", ["b"]],
    ]);
  });

  it("colours cards by type, team or priority", () => {
    const story = item({ type: "bug", priority: "low", project_id: "p2" });
    expect(cardColor(story, "type", [])).toBe("#dc2626");
    expect(cardColor(story, "priority", [])).toBe("#3b82f6");
    expect(cardColor(story, "team", ["p1", "p2"])).toBe("#0284c7");
  });

  it("exports one CSV row per story with names, not ids", () => {
    const rows = statusCsvRows([item({ owner_ids: ["u1", "gone"], epic_ids: ["e1"], target_date: "2026-12-04" })], {
      members: new Map([["u1", "Alice"]]),
      projects: new Map([["p1", "Launch"]]),
      epics: new Map([["e1", "Checkout"]]),
    });
    expect(rows[1]).toEqual([
      "LCH-1",
      "Story",
      "Launch",
      "Backlog",
      "feature",
      "none",
      "Alice; Former member",
      "Checkout",
      "2026-12-04",
      "0",
      "0",
    ]);
  });
});
