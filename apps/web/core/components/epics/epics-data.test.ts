// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { EMPTY_EPIC_FILTER, epicColumn, epicProgress, filterEpics, groupEpics, pageOf, type TEpic } from "./epics-data";

const epic = (fields: Partial<TEpic>): TEpic => ({
  id: "e",
  key: "LCH-1",
  name: "Epic",
  project_id: "p1",
  state_name: "Backlog",
  state_group: "backlog",
  owner_ids: [],
  label_ids: [],
  target_date: null,
  updated_at: "2026-12-01T00:00:00.000Z",
  stories: 0,
  completed_stories: 0,
  points: 0,
  completed_points: 0,
  ...fields,
});

describe("epics page data", () => {
  it("puts each state group in one of the three epic columns", () => {
    expect(["backlog", "unstarted", "started", "completed", "cancelled"].map(epicColumn)).toEqual([
      "todo",
      "todo",
      "in_progress",
      "done",
      "done",
    ]);
  });

  it("works out progress from done stories, and 0 with no stories", () => {
    expect(epicProgress({ stories: 3, completed_stories: 1 })).toBe(33);
    expect(epicProgress({ stories: 0, completed_stories: 0 })).toBe(0);
  });

  it("filters by search, owner, team, state and label together", () => {
    const epics = [
      epic({ id: "a", name: "Checkout", owner_ids: ["u1"], label_ids: ["l1"], state_group: "started" }),
      epic({ id: "b", name: "Search", project_id: "p2" }),
    ];
    const ids = (filter: Partial<typeof EMPTY_EPIC_FILTER>) =>
      filterEpics(epics, { ...EMPTY_EPIC_FILTER, ...filter }).map((item) => item.id);
    expect(ids({})).toEqual(["a", "b"]);
    expect(ids({ search: "check" })).toEqual(["a"]);
    expect(ids({ search: "lch-1" })).toEqual(["a", "b"]);
    expect(ids({ owners: ["u1"] })).toEqual(["a"]);
    expect(ids({ projects: ["p2"] })).toEqual(["b"]);
    expect(ids({ columns: ["in_progress"] })).toEqual(["a"]);
    expect(ids({ labels: ["l1"], projects: ["p2"] })).toEqual([]);
  });

  it("groups by state, team and owner, leaving out empty groups", () => {
    const names = {
      projects: [
        { id: "p1", name: "Launch" },
        { id: "p2", name: "Empty" },
      ],
      members: [
        { id: "u1", name: "Alice" },
        { id: "u2", name: "Bob" },
      ],
    };
    const epics = [
      epic({ id: "a", owner_ids: ["u1", "u2"], state_group: "completed" }),
      epic({ id: "b", owner_ids: ["gone"] }),
    ];
    const summary = (by: Parameters<typeof groupEpics>[1]) =>
      groupEpics(epics, by, names).map((group) => [group.label, group.epics.map((item) => item.id)]);
    expect(summary("none")).toEqual([["All epics", ["a", "b"]]]);
    expect(summary("state")).toEqual([
      ["To Do", ["b"]],
      ["Done", ["a"]],
    ]);
    expect(summary("team")).toEqual([["Launch", ["a", "b"]]]);
    expect(summary("owner")).toEqual([
      ["Alice", ["a"]],
      ["Bob", ["a"]],
      ["No owner", ["b"]],
    ]);
  });

  it("pages a list, keeping the page in range", () => {
    expect(pageOf([1, 2, 3, 4, 5], 2, 2)).toEqual({ items: [3, 4], page: 2, pages: 3 });
    expect(pageOf([1, 2], 9, 2)).toEqual({ items: [1, 2], page: 1, pages: 1 });
    expect(pageOf([], 1, 2)).toEqual({ items: [], page: 1, pages: 1 });
  });
});
