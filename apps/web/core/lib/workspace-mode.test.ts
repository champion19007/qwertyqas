/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import {
  SIDEBAR_AGILE_VIEWS,
  isHiddenInMode,
  isWorkspaceItemShown,
  modeKind,
  projectNavPlacement,
  workspaceModeOf,
} from "./workspace-mode";

const ALL = [
  "work_items",
  "cycles",
  "modules",
  "views",
  "pages",
  "intake",
  "agile",
  "planning",
  "boards",
  "costs",
  "status",
  "ai_agent",
];
const placed = (mode: string, where: string) => ALL.filter((key) => projectNavPlacement(mode, key) === where);

describe("workspace mode", () => {
  it("reads the stored values as Simple or Agile; the old default behaves as Agile", () => {
    expect(modeKind("startup")).toBe("simple");
    expect(modeKind("enterprise")).toBe("agile");
    expect(modeKind("combined")).toBe("agile");
    expect(modeKind(undefined)).toBe("agile");
    expect(workspaceModeOf("huge")).toBe("combined");
  });

  it("shows only the essentials in Simple mode", () => {
    expect(placed("startup", "main")).toEqual(["work_items", "pages", "intake", "ai_agent"]);
    expect(placed("startup", "more")).toEqual([]);
    expect(isHiddenInMode("startup", "cycles")).toBe(true);
    expect(isHiddenInMode("startup", "costs")).toBe(true);
  });

  it("shows every PM tool in the Project manager layout, with only Boards under More", () => {
    expect(placed("enterprise", "main")).toEqual([
      "work_items",
      "cycles",
      "modules",
      "views",
      "pages",
      "intake",
      "agile",
      "planning",
      "costs",
      "status",
      "ai_agent",
    ]);
    expect(placed("enterprise", "more")).toEqual(["boards"]);
    expect(isHiddenInMode("startup", "planning")).toBe(true);
    expect(placed("enterprise", "hidden")).toEqual([]);
  });

  it("keeps items a mode does not know about", () => {
    expect(projectNavPlacement("startup", "plugin_thing")).toBe("main");
  });

  it("lists only the agile views that repeat nothing else in the sidebar", () => {
    expect([...SIDEBAR_AGILE_VIEWS]).toEqual(["backlog", "reports"]);
  });

  it("keeps the PM workspace pages out of the Simple layout only", () => {
    expect(isWorkspaceItemShown("startup", "initiatives")).toBe(false);
    expect(isWorkspaceItemShown("startup", "views")).toBe(false);
    expect(isWorkspaceItemShown("startup", "epics")).toBe(false);
    expect(isWorkspaceItemShown("startup", "status")).toBe(false);
    expect(isWorkspaceItemShown("startup", "insights")).toBe(false);
    expect(isWorkspaceItemShown("startup", "automations")).toBe(false);
    expect(isWorkspaceItemShown("enterprise", "insights")).toBe(true);
    expect(isWorkspaceItemShown("startup", "home")).toBe(true);
    expect(isWorkspaceItemShown("enterprise", "initiatives")).toBe(true);
  });
});
