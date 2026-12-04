/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React, { useCallback, useMemo, useState } from "react";
import { Activity, Bot, ChevronDown, Columns3, ListOrdered, MoreHorizontal, ReceiptText, Target } from "lucide-react";
import { useSearchParams } from "react-router";
import { observer } from "mobx-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { EUserPermissionsLevel, EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { CycleIcon, IntakeIcon, ModuleIcon, PageIcon, ViewsIcon, WorkItemsIcon } from "@plane/propel/icons";
import type { EUserProjectRoles } from "@plane/types";
// plane ui
import { SidebarNavItem } from "@/components/sidebar/sidebar-navigation";
import { useAppTheme } from "@/hooks/store/use-app-theme";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { SIDEBAR_AGILE_VIEWS, isHiddenInMode, projectNavPlacement } from "@/lib/workspace-mode";
import { agileViewLabel, agileViews, getAgileView } from "@/helpers/agile-navigation";

export type TNavigationItem = {
  name: string;
  href: string;
  icon: React.ElementType;
  access: EUserPermissions[] | EUserProjectRoles[];
  shouldRender: boolean;
  sortOrder: number;
  i18n_key: string;
  key: string;
};

type TProjectItemsProps = {
  workspaceSlug: string;
  projectId: string;
  additionalNavigationItems?: (workspaceSlug: string, projectId: string) => TNavigationItem[];
};

export const ProjectNavigation = observer(function ProjectNavigation(props: TProjectItemsProps) {
  const { workspaceSlug, projectId, additionalNavigationItems } = props;
  const { workItem: workItemIdentifierFromRoute } = useParams();
  const { t } = useTranslation();
  const { isExtendedProjectSidebarOpened, toggleExtendedProjectSidebar, toggleSidebar } = useAppTheme();
  const { getPartialProjectById } = useProject();
  const { allowPermissions } = useUserPermissions();
  const {
    issue: { getIssueIdByIdentifier, getIssueById },
  } = useIssueDetail();
  // pathname
  const pathname = usePathname();
  const [searchParams] = useSearchParams();
  const [agileExpanded, setAgileExpanded] = useState(false);
  const [agileCollapsed, setAgileCollapsed] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const agileActive = pathname.includes(`/${workspaceSlug}/projects/${projectId}/agile`);
  const currentAgileView = getAgileView(searchParams);
  const workItemId = workItemIdentifierFromRoute
    ? getIssueIdByIdentifier(workItemIdentifierFromRoute?.toString())
    : undefined;
  const workItem = workItemId ? getIssueById(workItemId) : undefined;
  const project = getPartialProjectById(projectId);
  const handleProjectClick = () => {
    if (window.innerWidth < 768) {
      toggleSidebar();
    }
    // close the extended sidebar if it is open
    if (isExtendedProjectSidebarOpened) {
      toggleExtendedProjectSidebar(false);
    }
  };

  const baseNavigation = useCallback(
    (slug: string, id: string): TNavigationItem[] => [
      {
        i18n_key: "sidebar.work_items",
        key: "work_items",
        name: "Work items",
        href: `/${slug}/projects/${id}/issues`,
        icon: WorkItemsIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: true,
        sortOrder: 1,
      },
      {
        i18n_key: "sidebar.cycles",
        key: "cycles",
        name: "Cycles",
        href: `/${slug}/projects/${id}/cycles`,
        icon: CycleIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        shouldRender: project?.cycle_view ?? false,
        sortOrder: 2,
      },
      {
        i18n_key: "sidebar.modules",
        key: "modules",
        name: "Modules",
        href: `/${slug}/projects/${id}/modules`,
        icon: ModuleIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        shouldRender: project?.module_view ?? false,
        sortOrder: 3,
      },
      {
        i18n_key: "sidebar.views",
        key: "views",
        name: "Views",
        href: `/${slug}/projects/${id}/views`,
        icon: ViewsIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: project?.issue_views_view ?? false,
        sortOrder: 4,
      },
      {
        i18n_key: "sidebar.pages",
        key: "pages",
        name: "Pages",
        href: `/${slug}/projects/${id}/pages`,
        icon: PageIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: project?.page_view ?? false,
        sortOrder: 5,
      },
      {
        i18n_key: "agile.planning.heading",
        key: "planning",
        name: "Goals & ideas",
        href: `/${slug}/projects/${id}/planning`,
        icon: Target,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        shouldRender: !!project?.planning_view,
        sortOrder: 7,
      },
      {
        i18n_key: "agile.workbench.agile_planning",
        key: "agile",
        name: "Agile planning",
        href: `/${slug}/projects/${id}/agile`,
        icon: ListOrdered,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        shouldRender: !!project?.agile_view,
        sortOrder: 7.5,
      },
      {
        i18n_key: "agile.boards.heading",
        key: "boards",
        name: "Boards & canvases",
        href: `/${slug}/projects/${id}/boards`,
        icon: Columns3,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        shouldRender: !!project?.boards_view,
        sortOrder: 8,
      },
      {
        i18n_key: "Status",
        key: "status",
        name: "Status",
        href: `/${slug}/status?project=${id}`,
        icon: Activity,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: true,
        sortOrder: 8.2,
      },
      {
        i18n_key: "Agent",
        key: "ai_agent",
        name: "Agent",
        href: `/${slug}/ai-agent?projectId=${id}`,
        icon: Bot,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: true,
        sortOrder: 8.5,
      },
      {
        i18n_key: "agile.costs.heading",
        key: "costs",
        name: "Budget & costs",
        href: `/${slug}/projects/${id}/costs`,
        icon: ReceiptText,
        access: [EUserPermissions.ADMIN],
        shouldRender: !!project?.costs_view,
        sortOrder: 9,
      },
      {
        i18n_key: "sidebar.intake",
        key: "intake",
        name: "Intake",
        href: `/${slug}/projects/${id}/intake`,
        icon: IntakeIcon,
        access: [EUserPermissions.ADMIN, EUserPermissions.MEMBER, EUserPermissions.GUEST],
        shouldRender: project?.inbox_view ?? false,
        sortOrder: 6,
      },
    ],
    [project]
  );

  // memoized navigation items and adding additional navigation items
  const mode = useWorkspace().currentWorkspace?.mode;
  const navigationItemsMemo = useMemo(() => {
    const navigationItems = (slug: string, id: string): TNavigationItem[] => {
      const all = baseNavigation(slug, id);
      const navItems = all.filter((item) => !isHiddenInMode(mode, item.key));

      if (additionalNavigationItems) {
        navItems.push(...additionalNavigationItems(slug, id));
      }

      return navItems;
    };

    // sort navigation items by sortOrder (a fresh array; toSorted needs ES2023, which web does not target)
    // oxlint-disable-next-line unicorn/no-array-sort
    const sortedNavigationItems = navigationItems(workspaceSlug, projectId).sort(
      (a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)
    );

    return sortedNavigationItems;
  }, [workspaceSlug, projectId, baseNavigation, additionalNavigationItems, mode]);

  const isActive = useCallback(
    (item: TNavigationItem) => {
      // work item condition
      const workItemCondition = workItemId && workItem && !workItem?.is_epic && workItem?.project_id === projectId;
      // epic condition
      const epicCondition = workItemId && workItem && workItem?.is_epic && workItem?.project_id === projectId;
      // is active
      const isWorkItemActive = item.key === "work_items" && workItemCondition;
      const isEpicActive = item.key === "epics" && epicCondition;
      const isProjectAgentActive =
        item.key === "ai_agent" &&
        pathname.includes(`/${workspaceSlug}/ai-agent`) &&
        searchParams.get("projectId") === projectId;
      const isProjectStatusActive =
        item.key === "status" &&
        pathname.includes(`/${workspaceSlug}/status`) &&
        searchParams.get("project") === projectId;
      // pathname condition
      const isPathnameActive = pathname.includes(item.href);
      // return
      return isWorkItemActive || isEpicActive || isProjectAgentActive || isProjectStatusActive || isPathnameActive;
    },
    [pathname, searchParams, workItem, workItemId, workspaceSlug, projectId]
  );

  if (!project) return null;

  const visibleItems = navigationItemsMemo.filter(
    (item) =>
      item.shouldRender && allowPermissions(item.access, EUserPermissionsLevel.PROJECT, workspaceSlug, project.id)
  );
  const mainItems = visibleItems.filter((item) => projectNavPlacement(mode, item.key) === "main");
  // Agile mode tucks the rarely used tools into "More"; it opens by itself on one of their pages.
  const moreItems = visibleItems.filter((item) => projectNavPlacement(mode, item.key) === "more");
  const moreOpen = moreExpanded || moreItems.some((item) => isActive(item));

  const renderItem = (item: TNavigationItem) => {
    const shouldShowCount = item.key === "intake" && (project.intake_count ?? 0) > 0;

    if (item.key === "agile") {
      const expanded = agileActive ? !agileCollapsed : agileExpanded;
      return (
        <div key={item.key}>
          <button
            type="button"
            className="w-full rounded focus-visible:outline-2 focus-visible:outline-accent-strong"
            aria-expanded={expanded}
            aria-label={t("agile.workbench.agile_view")}
            onClick={() => (agileActive ? setAgileCollapsed((value) => !value) : setAgileExpanded((value) => !value))}
          >
            {/* Open, the active view below carries the highlight: one at a time. */}
            <SidebarNavItem isActive={agileActive && !expanded}>
              <div className="flex w-full items-center justify-between gap-1.5 py-[1px]">
                <span className="flex items-center gap-1.5 text-11 font-medium">
                  <ListOrdered className="size-4 stroke-[1.5]" />
                  {t(item.i18n_key)}
                </span>
                <ChevronDown className={`size-3 transition-transform ${expanded ? "" : "-rotate-90"}`} />
              </div>
            </SidebarNavItem>
          </button>
          {expanded && (
            <nav aria-label={t("agile.workbench.agile_view")} className="ml-3 border-l border-subtle pl-2">
              {agileViews
                // The sidebar lists the views of its own; the page's tabs reach the rest.
                .filter((view) => SIDEBAR_AGILE_VIEWS.has(view.id) || (agileActive && currentAgileView === view.id))
                .map((view) => (
                  <Link
                    key={view.id}
                    href={`${item.href}?view=${view.id}`}
                    onClick={handleProjectClick}
                    aria-current={agileActive && currentAgileView === view.id ? "page" : undefined}
                  >
                    <SidebarNavItem isActive={agileActive && currentAgileView === view.id}>
                      <span className="py-0.5 text-11 font-medium">{agileViewLabel(view, t)}</span>
                    </SidebarNavItem>
                  </Link>
                ))}
            </nav>
          )}
        </div>
      );
    }

    return (
      <Link key={item.key} href={item.href} onClick={handleProjectClick}>
        <SidebarNavItem isActive={!!isActive(item)}>
          <div className="flex w-full items-center justify-between gap-1.5 py-[1px]">
            <div className="flex items-center gap-1.5">
              <item.icon className={`size-4 flex-shrink-0 ${item.name === "Intake" ? "stroke-1" : "stroke-[1.5]"}`} />
              <span className="text-11 font-medium">{t(item.i18n_key)}</span>
            </div>
            {shouldShowCount && <span className="text-11 font-medium text-tertiary">{project.intake_count}</span>}
          </div>
        </SidebarNavItem>
      </Link>
    );
  };

  return (
    <>
      {mainItems.map(renderItem)}
      {moreItems.length > 0 && (
        <div>
          <button
            type="button"
            className="w-full rounded focus-visible:outline-2 focus-visible:outline-accent-strong"
            aria-expanded={moreOpen}
            onClick={() => setMoreExpanded((value) => !value)}
          >
            <SidebarNavItem>
              <div className="flex w-full items-center justify-between gap-1.5 py-[1px]">
                <span className="flex items-center gap-1.5 text-11 font-medium text-tertiary">
                  <MoreHorizontal className="size-4 stroke-[1.5]" />
                  More
                </span>
                <ChevronDown className={`size-3 text-tertiary transition-transform ${moreOpen ? "" : "-rotate-90"}`} />
              </div>
            </SidebarNavItem>
          </button>
          {moreOpen && <div className="ml-3 border-l border-subtle pl-2">{moreItems.map(renderItem)}</div>}
        </div>
      )}
    </>
  );
});
