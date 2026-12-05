/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Keeps the screen current on the edge backend. When the synced copy changes (someone else's
// edit, the server's answer to ours, a reconnect), the stores showing that data reload it;
// the reload is answered locally, so it is cheap. Edits the server refused after the UI had
// stopped waiting are reported here.

import { runInAction } from "mobx";
import { mutate } from "swr";
import { set } from "lodash-es";
import type { TEntity, TRejection } from "@plane/edge-sync";
import { ENotificationLoader, ENotificationQueryParamType } from "@plane/constants";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import type { RootStore } from "@/store/root.store";
import { showDesktopNotifications } from "./desktop-notifications";
import { edgeContext, onEdgeEvent } from "./index";
import { isAwaited, roleRefusal } from "./router";

const DEBOUNCE_MS = 150;

const PORTFOLIO_INPUTS: TEntity[] = ["project", "project_member", "state", "work_item", "label", "goal"];

/** The agile screens show work items with their states, cycles, labels and agile details. */
const AGILE_INPUTS: TEntity[] = [
  "agile_config",
  "agile_item",
  "agile_change",
  "vote",
  "agile_snapshot",
  "work_item",
  "state",
  "label",
  "cycle",
  "project_member",
];

/** Which reloads a set of changed entities needs; exported for tests. */
export const refreshPlan = (entities: Iterable<TEntity>) => {
  const changed = new Set(entities);
  return {
    projects: changed.has("project") || changed.has("project_member"),
    members: changed.has("project_member"),
    states: changed.has("state"),
    labels: changed.has("label"),
    workItems:
      changed.has("work_item") ||
      changed.has("state") ||
      changed.has("label") ||
      changed.has("cycle") ||
      changed.has("module"),
    comments: changed.has("comment"),
    activity: changed.has("work_item_activity"),
    relations: changed.has("work_item_relation"),
    links: changed.has("work_item_link"),
    checklist: changed.has("checklist_item"),
    attachments: changed.has("work_item_attachment"),
    estimates: changed.has("estimate") || changed.has("estimate_point"),
    intake: changed.has("intake_item"),
    // Progress counts change with the work items in them.
    cycles: changed.has("cycle") || changed.has("work_item"),
    modules: changed.has("module") || changed.has("work_item"),
    views: changed.has("view"),
    notifications: changed.has("notification"),
    // Goals list their work items and whether each is done.
    goals:
      changed.has("goal") ||
      changed.has("goal_metric") ||
      changed.has("idea") ||
      changed.has("work_item") ||
      changed.has("state"),
    costs: changed.has("budget") || changed.has("expense"),
    // The portfolio adds up work, goals and risks across projects.
    portfolio: PORTFOLIO_INPUTS.some((entity) => changed.has(entity)),
    // The configuration screen counts work items per state and lists the members.
    agile: AGILE_INPUTS.some((entity) => changed.has(entity)),
  };
};

const quietly = (promise: Promise<unknown> | undefined) => void promise?.catch(() => undefined);

/** Screens that load with SWR rather than a MobX store, by the first part of their SWR key. */
const SWR_SCREENS = {
  checklist: ["work-item-checklist"],
  goals: ["project-goals", "project-ideas", "goal-metrics", "idea-goal-options", "planning-work-items"],
  costs: ["project-cost-report", "project-expenses"],
  portfolio: ["portfolio-projects", "portfolio-workload"],
  agile: [
    "agile-config",
    "agile-backlog",
    "agile-cycles",
    "agile-item",
    "agile-epics",
    "agile-history",
    "agile-vote",
    "agile-report",
    "agile-timeline",
  ],
} as const;

const reloadSwr = (prefixes: readonly string[]) =>
  quietly(mutate((key) => Array.isArray(key) && prefixes.includes(String(key[0]))));

const refresh = (store: RootStore, slug: string, entities: Set<TEntity>) => {
  const { workspaceSlug } = store.router;
  if (workspaceSlug !== slug) return;
  // The open work item: its own page, the side panel ("peek") over a list, or the page opened by
  // reference (/browse/WEB-4), whose address has neither the work item's id nor its project's.
  const reference = store.router.query.workItem?.toString();
  const issueId =
    store.router.issueId ??
    store.issue.issueDetail.peekIssue?.issueId ??
    (reference ? store.issue.issues.getIssueIdByIdentifier(reference) : undefined);
  const projectId =
    store.router.projectId ?? (issueId ? store.issue.issues.getIssueById(issueId)?.project_id : undefined);
  const plan = refreshPlan(entities);
  if (plan.checklist) reloadSwr(SWR_SCREENS.checklist);
  if (plan.goals) reloadSwr(SWR_SCREENS.goals);
  if (plan.costs) reloadSwr(SWR_SCREENS.costs);
  if (plan.portfolio) reloadSwr(SWR_SCREENS.portfolio);
  if (plan.agile) reloadSwr(SWR_SCREENS.agile);
  if (plan.notifications) {
    quietly(showDesktopNotifications(edgeContext, slug));
    quietly(store.workspaceNotification.getUnreadNotificationsCount(slug));
    quietly(
      store.workspaceNotification.getNotifications(
        slug,
        ENotificationLoader.MUTATION_LOADER,
        ENotificationQueryParamType.CURRENT
      )
    );
  }
  if (plan.projects) {
    quietly(store.projectRoot.project.fetchProjects(slug));
    quietly(store.user.permission.fetchUserProjectPermissions(slug));
  }
  if (!projectId) return;
  if (plan.members) quietly(store.memberRoot.project.fetchProjectMembers(slug, projectId));
  if (plan.estimates) quietly(store.projectEstimate.getProjectEstimates(slug, projectId, "mutation-loader"));
  if (plan.intake) {
    // The list, and the project's pending count beside Intake in the sidebar.
    quietly(store.projectInbox.fetchInboxIssues(slug, projectId, "mutation-loading"));
    quietly(store.projectRoot.project.fetchProjects(slug));
  }
  if (plan.states) quietly(store.state.fetchProjectStates(slug, projectId));
  if (plan.labels) quietly(store.label.fetchProjectLabels(slug, projectId));
  const { cycleId, moduleId } = store.router;
  if (plan.cycles) quietly(store.cycle.fetchAllCycles(slug, projectId));
  if (plan.modules) quietly(store.module.fetchModules(slug, projectId));
  if (plan.views) quietly(store.projectView.fetchViews(slug, projectId));
  if (plan.workItems) {
    quietly(store.issue.projectIssues.fetchIssuesWithExistingPagination(slug, projectId, "mutation"));
    if (cycleId)
      quietly(store.issue.cycleIssues.fetchIssuesWithExistingPagination(slug, projectId, "mutation", cycleId));
    if (moduleId)
      quietly(store.issue.moduleIssues.fetchIssuesWithExistingPagination(slug, projectId, "mutation", moduleId));
    if (issueId) quietly(store.issue.issueDetail.fetchIssue(slug, projectId, issueId));
  }
  if (plan.activity && issueId) quietly(store.issue.issueDetail.fetchActivities(slug, projectId, issueId, "mutate"));
  if (plan.relations && issueId) quietly(store.issue.issueDetail.fetchRelations(slug, projectId, issueId));
  if (plan.links && issueId) quietly(store.issue.issueDetail.fetchLinks(slug, projectId, issueId));
  if (plan.attachments && issueId) quietly(store.issue.issueDetail.fetchAttachments(slug, projectId, issueId));
  // The work item's link and attachment counts decide whether those sections show.
  if ((plan.links || plan.attachments) && issueId)
    quietly(store.issue.issueDetail.fetchIssue(slug, projectId, issueId));
  if (plan.comments && issueId) {
    // Reload the whole thread so edits and deletions show, not only new comments.
    runInAction(() => set(store.issue.issueDetail.comment.comments, issueId, []));
    quietly(store.issue.issueDetail.fetchComments(slug, projectId, issueId, "mutate"));
  }
};

/** A refused change nobody was waiting for (an instant edit, or one made offline): it is undone, and said so. */
const reportLateRejection = (rejection: TRejection) => {
  if (isAwaited(rejection.op.id)) return;
  setToast({
    type: TOAST_TYPE.ERROR,
    title: "A change was not saved",
    message: `${roleRefusal(rejection.code) ?? `The server refused it (${rejection.code}).`} It has been undone.`,
  });
};

export const startEdgeLiveRefresh = (store: RootStore) => {
  let pending: { slug: string; entities: Set<TEntity> } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return onEdgeEvent((slug, event) => {
    if (event.type === "reject") reportLateRejection(event.rejection);
    if (event.type !== "change") return;
    if (pending && pending.slug !== slug) pending = undefined;
    pending ??= { slug, entities: new Set() };
    for (const entity of event.entities) pending.entities.add(entity);
    clearTimeout(timer);
    timer = setTimeout(() => {
      const batch = pending;
      pending = undefined;
      if (batch) refresh(store, batch.slug, batch.entities);
    }, DEBOUNCE_MS);
  });
};
