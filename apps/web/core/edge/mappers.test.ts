/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { edgeAuthRedirect } from "./auth";
import { refreshPlan } from "./live-refresh";
import { toComment, toFields, toWorkItem, WORK_ITEM_FIELDS } from "./mappers";

describe("edge mappers", () => {
  it("turns stored rows into the UI's work items", () => {
    const item = toWorkItem({
      id: "w1",
      sequence_id: 4,
      name: "A",
      label_ids: '["l1","l2"]',
      assignee_ids: "not json",
      parent_id: null,
      created_at: 1_700_000_000,
      updated_at: 1_700_000_060,
      sort_order: 2,
      project_id: "p1",
      priority: "high",
      created_by: "u1",
    });
    expect(item).toMatchObject({
      label_ids: ["l1", "l2"],
      assignee_ids: [],
      created_at: "2023-11-14T22:13:20.000Z",
      updated_at: "2023-11-14T22:14:20.000Z",
      module_ids: [],
      cycle_id: null,
    });
  });

  it("maps request bodies to sync fields and names what edge cannot store", () => {
    const { fields, unsupported } = toFields(
      { name: "A", state_id: "", parent_id: "", estimate_point: "", target_date: "2026-01-02", is_draft: true },
      WORK_ITEM_FIELDS
    );
    expect(fields).toEqual({ name: "A", parent_id: null, estimate_point: null, target_date: "2026-01-02" });
    expect(unsupported).toEqual(["is_draft"]);
  });

  it("marks a comment as edited only when it changed after creation", () => {
    const row = {
      id: "c1",
      project_id: "p1",
      work_item_id: "w1",
      body_html: "<p>a <b>b</b></p>",
      created_by: "u1",
      created_at: 10,
      updated_at: 10,
    };
    expect(toComment(row, { workspaceId: "ws" })).toMatchObject({ edited_at: undefined, comment_stripped: "a b" });
    expect(toComment({ ...row, updated_at: 20 }, { workspaceId: "ws" }).edited_at).toBe("1970-01-01T00:00:20.000Z");
  });
});

describe("edge sign-in redirects", () => {
  it("goes to the next page only when it is on this site", () => {
    expect(edgeAuthRedirect("sign-in", "a@b.c", "/acme/projects", undefined)).toBe("/acme/projects");
    expect(edgeAuthRedirect("sign-in", "a@b.c", "//evil.example", undefined)).toBe("/");
    expect(edgeAuthRedirect("sign-in", "a@b.c", "https://evil.example", undefined)).toBe("/");
  });

  it("returns to the form with an error code it understands", () => {
    expect(edgeAuthRedirect("sign-in", "a@b.c", undefined, "invalid_credentials")).toBe(
      "/?error_code=5065&email=a%40b.c"
    );
    expect(edgeAuthRedirect("sign-up", "a@b.c", "/x", "email_taken")).toBe(
      "/sign-up?error_code=5030&email=a%40b.c&next_path=%2Fx"
    );
    expect(edgeAuthRedirect("sign-up", "a@b.c", undefined, "something_new")).toBe(
      "/sign-up?error_code=5035&email=a%40b.c"
    );
  });
});

describe("live refresh", () => {
  it("reloads only what changed", () => {
    expect(refreshPlan(["comment"])).toEqual({
      projects: false,
      members: false,
      states: false,
      labels: false,
      workItems: false,
      comments: true,
      activity: false,
      relations: false,
      links: false,
      checklist: false,
      attachments: false,
      estimates: false,
      intake: false,
      cycles: false,
      modules: false,
      views: false,
      notifications: false,
      goals: false,
      costs: false,
      portfolio: false,
      agile: false,
    });
    expect(refreshPlan(["agile_config"])).toMatchObject({ agile: true, goals: false });
    expect(refreshPlan(["goal"])).toMatchObject({ portfolio: true, goals: true });
    expect(refreshPlan(["checklist_item"])).toMatchObject({ checklist: true, workItems: false });
    expect(refreshPlan(["goal_metric"])).toMatchObject({ goals: true, costs: false });
    expect(refreshPlan(["expense"])).toMatchObject({ costs: true, workItems: false });
    expect(refreshPlan(["project_member"])).toMatchObject({ projects: true, members: true, workItems: false });
    // A renamed state or label shows on the work items that use it.
    expect(refreshPlan(["state"])).toMatchObject({ states: true, workItems: true });
  });
});
