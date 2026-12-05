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
type TStatus = { items: { name: string }[]; epics: unknown[] };

describe("status on edge", () => {
  it("lists open and done stories with their type, epic and sub-tasks, leaving out epics and cancelled work", async () => {
    const { context } = await createTestEdge();
    const project = await call(context, "POST", "/api/workspaces/acme/projects/", {
      name: "Launch",
      identifier: "LCH",
    });
    const base = `/api/workspaces/acme/projects/${String(project.data.id)}`;
    const agile = `${base}/agile`;
    const [epic] = (await call(context, "POST", `${agile}/backlog/`, { names: ["Checkout"], kind: "epic" }))
      .data as unknown as TItem[];
    const [cart] = (await call(context, "POST", `${agile}/backlog/`, { names: ["Cart"], kind: "story" }))
      .data as unknown as TItem[];
    const [crash, dropped] = (
      await call(context, "POST", `${agile}/backlog/`, { names: ["Crash", "Dropped"], kind: "issue" })
    ).data as unknown as TItem[];
    const done = (await call(context, "POST", `${base}/states/`, { name: "Done", group: "completed", color: "#0a0" }))
      .data;
    const cancelled = (
      await call(context, "POST", `${base}/states/`, { name: "Cancelled", group: "cancelled", color: "#999" })
    ).data;
    await call(context, "PATCH", `${agile}/items/${cart!.id}/`, { version: 0, epic_ids: [epic!.id] });
    await call(context, "PATCH", `${base}/issues/${dropped!.id}/`, { state_id: cancelled.id });
    const sub = await call(context, "POST", `${base}/issues/`, { name: "Cart icon", parent_id: cart!.id });
    await call(context, "PATCH", `${base}/issues/${String(sub.data.id)}/`, { state_id: done.id });

    const result = await call(context, "GET", "/api/workspaces/acme/status/");
    expect(result.status).toBe(200);
    const data = result.data as unknown as TStatus;
    expect(data.epics).toEqual([{ id: epic!.id, name: "Checkout" }]);
    expect(data.items).toHaveLength(3);
    expect(data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: cart!.id,
          type: "feature",
          epic_ids: [epic!.id],
          subtasks_done: 1,
          subtasks_total: 1,
        }),
        expect.objectContaining({ id: crash!.id, type: "bug", state_group: "backlog" }),
        expect.objectContaining({ name: "Cart icon", type: "chore", state_group: "completed" }),
      ])
    );
  });
});
