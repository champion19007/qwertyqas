/**
 * Copyright (c) 2026-present Qwertyqas contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Background Screen Prefetcher:
// After sign-in and workspace authentication, pre-warms stores and router caches
// during idle time for high-priority projects (favorites or active projects),
// enabling sub-millisecond instant screen transitions.

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { EIssuesStoreType } from "@plane/types";
import { useCycle } from "@/hooks/store/use-cycle";
import { useIssues } from "@/hooks/store/use-issues";
import { useLabel } from "@/hooks/store/use-label";
import { useModule } from "@/hooks/store/use-module";
import { EPageStoreType, usePageStore } from "@/hooks/store/use-page-store";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useProjectView } from "@/hooks/store/use-project-view";

const prefetchedProjects = new Set<string>();

const quietly = (promise: Promise<unknown> | undefined) => void promise?.catch(() => undefined);

export const useBackgroundPrefetch = (workspaceSlug: string | undefined) => {
  const router = useRouter();
  const { workspaceProjectIds, getPartialProjectById } = useProject();
  const { fetchAllCycles } = useCycle();
  const { fetchModules } = useModule();
  const { fetchViews } = useProjectView();
  const { fetchProjectStates } = useProjectState();
  const { fetchProjectLabels } = useLabel();
  const projectPageStore = usePageStore(EPageStoreType.PROJECT);
  const { issues: projectIssueStore } = useIssues(EIssuesStoreType.PROJECT);

  const prefetchingRef = useRef(false);

  useEffect(() => {
    if (!workspaceSlug || !workspaceProjectIds || workspaceProjectIds.length === 0) return;
    if (prefetchingRef.current) return;

    // Pick up to 3 priority projects (first active projects in workspace)
    const priorityProjectIds = workspaceProjectIds.slice(0, 3);
    const unPrefetched = priorityProjectIds.filter((id) => !prefetchedProjects.has(`${workspaceSlug}:${id}`));
    if (unPrefetched.length === 0) return;

    prefetchingRef.current = true;

    // Use requestIdleCallback if available, fallback to setTimeout
    const scheduleIdle =
      typeof window !== "undefined" && "requestIdleCallback" in window
        ? (cb: () => void) =>
            (
              window as unknown as {
                requestIdleCallback: (fn: () => void, opts?: { timeout: number }) => number;
              }
            ).requestIdleCallback(cb, { timeout: 2000 })
        : (cb: () => void) => window.setTimeout(cb, 300);

    const cancelSchedule = scheduleIdle(() => {
      // Warm router routes
      try {
        router.prefetch(`/${workspaceSlug}/projects`);
        router.prefetch(`/${workspaceSlug}/workspace-views/all-issues`);
        router.prefetch(`/${workspaceSlug}/workspace-views/assigned`);
        router.prefetch(`/${workspaceSlug}/settings`);
      } catch {
        // Router prefetch failure is non-blocking
      }

      // Warm stores for un-prefetched priority projects sequentially in background
      for (const projectId of unPrefetched) {
        prefetchedProjects.add(`${workspaceSlug}:${projectId}`);
        const project = getPartialProjectById(projectId);

        quietly(fetchProjectStates(workspaceSlug, projectId));
        quietly(fetchProjectLabels(workspaceSlug, projectId));

        if (project?.cycle_view) {
          quietly(fetchAllCycles(workspaceSlug, projectId));
          try {
            router.prefetch(`/${workspaceSlug}/projects/${projectId}/cycles`);
          } catch {
            // Ignored
          }
        }

        if (project?.module_view) {
          quietly(fetchModules(workspaceSlug, projectId));
          try {
            router.prefetch(`/${workspaceSlug}/projects/${projectId}/modules`);
          } catch {
            // Ignored
          }
        }

        if (project?.issue_views_view) {
          quietly(fetchViews(workspaceSlug, projectId));
          try {
            router.prefetch(`/${workspaceSlug}/projects/${projectId}/views`);
          } catch {
            // Ignored
          }
        }

        if (project?.page_view) {
          quietly(projectPageStore.fetchPagesList(workspaceSlug, projectId));
          try {
            router.prefetch(`/${workspaceSlug}/projects/${projectId}/pages`);
          } catch {
            // Ignored
          }
        }

        // Prefetch first page of work items and secondary views (intake, planning)
        quietly(projectIssueStore.fetchIssuesWithExistingPagination(workspaceSlug, projectId, "mutation"));
        try {
          router.prefetch(`/${workspaceSlug}/projects/${projectId}/issues`);
          if (project?.inbox_view) router.prefetch(`/${workspaceSlug}/projects/${projectId}/inbox`);
          if (project?.planning_view) router.prefetch(`/${workspaceSlug}/projects/${projectId}/planning`);
        } catch {
          // Ignored
        }
      }
    });

    const timerId = typeof cancelSchedule === "number" ? cancelSchedule : undefined;
    return () => {
      if (timerId !== undefined) {
        if (typeof window !== "undefined" && "cancelIdleCallback" in window) {
          try {
            (window as unknown as { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(timerId);
          } catch {
            clearTimeout(timerId);
          }
        } else {
          clearTimeout(timerId);
        }
      }
    };
  }, [
    workspaceSlug,
    workspaceProjectIds,
    getPartialProjectById,
    fetchAllCycles,
    fetchModules,
    fetchViews,
    fetchProjectStates,
    fetchProjectLabels,
    projectPageStore,
    projectIssueStore,
    router,
  ]);
};
