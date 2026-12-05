// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { describe, expect, it } from "vitest";
import { TOURS, tourForPath, workspacePath } from "./tours";

describe("tours", () => {
  it("finds the tour for each page from its address", () => {
    const at = (pathname: string) => tourForPath(workspacePath(pathname, "demo"))?.id;
    expect(at("/demo/")).toBe("welcome");
    expect(at("/demo")).toBe("welcome");
    expect(at("/demo/projects/p1/issues/")).toBe("work-items");
    expect(at("/demo/projects/p1/cycles")).toBe("cycles");
    expect(at("/demo/workspace-views/")).toBe("workspace-views");
    expect(at("/demo/epics")).toBe("epics");
    expect(at("/demo/status")).toBe("status");
    // A single work item, or a page inside a list, has no tour of its own.
    expect(at("/demo/projects/p1/issues/i1")).toBeUndefined();
    expect(at("/demo/projects/p1/pages/x1/")).toBeUndefined();
  });

  it("gives every tour a unique id and at least one step", () => {
    expect(new Set(TOURS.map((tour) => tour.id)).size).toBe(TOURS.length);
    for (const tour of TOURS) expect(tour.steps.length).toBeGreaterThan(0);
  });
});
