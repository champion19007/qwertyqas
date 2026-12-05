/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { handleEdgeRequest, toEdgeRequest } from "./adapter";
import type { TEdgeContext } from "./router";
import { createTestEdge } from "./test-utils";

const call = async (context: TEdgeContext, method: string, url: string, body?: unknown) => {
  const [status, data] = await handleEdgeRequest(
    toEdgeRequest({ method, url, data: body === undefined ? undefined : JSON.stringify(body), params: undefined }),
    context
  );
  return { status, data: data as Record<string, unknown> };
};

type TItem = { id: string; version: number };

describe("epics on edge", () => {
  it("lists each epic with its stories, points and progress", async () => {
    const { context } = await createTestEdge();
    const project = await call(context, "POST", "/api/workspaces/acme/projects/", {
      name: "Launch",
      identifier: "LCH",
    });
    const base = `/api/workspaces/acme/projects/${String(project.data.id)}`;
    const agile = `${base}/agile`;
    await call(context, "PATCH", `${agile}/configuration/`, {
      version: 0,
      estimation_roles: [{ id: "dev", name: "Development" }],
    });
    const [epic] = (await call(context, "POST", `${agile}/backlog/`, { names: ["Checkout"], kind: "epic" }))
      .data as unknown as TItem[];
    const stories = (await call(context, "POST", `${agile}/backlog/`, { names: ["Cart", "Pay"], kind: "story" }))
      .data as unknown as TItem[];
    const done = (await call(context, "POST", `${base}/states/`, { name: "Done", group: "completed", color: "#0a0" }))
      .data;
    await call(context, "PATCH", `${agile}/items/${stories[0]!.id}/`, {
      version: 0,
      epic_ids: [epic!.id],
      role_points: { dev: 3 },
    });
    await call(context, "PATCH", `${agile}/items/${stories[1]!.id}/`, {
      version: 0,
      epic_ids: [epic!.id],
      role_points: { dev: 5 },
    });
    await call(context, "PATCH", `${base}/issues/${stories[0]!.id}/`, { state_id: done.id });

    const result = await call(context, "GET", "/api/workspaces/acme/epics/");
    expect(result.status).toBe(200);
    expect(result.data.projects).toEqual([{ id: project.data.id, name: "Launch", identifier: "LCH" }]);
    expect(result.data.epics).toEqual([
      expect.objectContaining({
        id: epic!.id,
        key: "LCH-1",
        name: "Checkout",
        state_group: "backlog",
        stories: 2,
        completed_stories: 1,
        points: 8,
        completed_points: 3,
      }),
    ]);
  });
});
