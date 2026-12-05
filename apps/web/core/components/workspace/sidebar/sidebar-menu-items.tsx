/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React, { useMemo } from "react";
import { observer } from "mobx-react";
import { ChevronRight, Ellipsis } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
// plane imports
import {
  WORKSPACE_SIDEBAR_DYNAMIC_NAVIGATION_ITEMS_LINKS,
  WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS,
  WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS_LINKS,
} from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { WorkItemsIcon } from "@plane/propel/icons";
import { cn, joinUrlPath } from "@plane/utils";
// components
import { SIDEBAR_SECTION_LABEL, SidebarNavItem } from "@/components/sidebar/sidebar-navigation";
import useLocalStorage from "@/hooks/use-local-storage";
import { useLayoutMode } from "@/lib/layout-choice";
import { modeKind } from "@/lib/workspace-mode";
// store hooks
import { useAppTheme } from "@/hooks/store/use-app-theme";
import {
  usePersonalNavigationPreferences,
  useWorkspaceNavigationPreferences,
} from "@/hooks/use-navigation-preferences";
import { SidebarItemBase } from "./sidebar-item";
import { ALL_WORK_HREF, isAllWorkActive, isViewsActive } from "./sidebar-sections";

export const SidebarMenuItems = observer(function SidebarMenuItems() {
  // store hooks
  const { isExtendedSidebarOpened, toggleExtendedSidebar, toggleSidebar } = useAppTheme();
  const { workspaceSlug } = useParams();
  const pathname = usePathname();
  // Workspace-wide pages sit in one group, like Linear's "Workspace" and Asana's "Insights": shut
  // until opened in the Simple layout, open in Project manager, then as each person leaves it.
  const isProjectManager = modeKind(useLayoutMode()) === "agile";
  const { storedValue, setValue: setWorkspaceOpen } = useLocalStorage<boolean | null>(
    "qq-sidebar-workspace-open",
    null
  );
  const workspaceOpen = storedValue ?? isProjectManager;
  // hooks
  const { preferences: personalPreferences } = usePersonalNavigationPreferences();
  const { preferences: workspacePreferences, isWorkspaceItemPinned } = useWorkspaceNavigationPreferences();
  // translation
  const { t } = useTranslation();

  // Filter static navigation items based on personal preferences
  const filteredStaticNavigationItems = useMemo(() => {
    const items = [...WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS_LINKS];
    const personalItems: Array<(typeof items)[0] & { sort_order: number }> = [];

    // Add personal items based on preferences with their sort_order
    // Stickies and Drafts are hidden (lean plan, phase 1); their pages still open by address.
    if (personalPreferences.items.your_work?.enabled && WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS["your-work"]) {
      personalItems.push({
        ...WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS["your-work"],
        sort_order: personalPreferences.items.your_work.sort_order,
      });
    }

    // Sort personal items by sort_order
    personalItems.sort((a, b) => a.sort_order - b.sort_order);

    // Merge static items with sorted personal items
    return [...items, ...personalItems];
  }, [personalPreferences]);

  const sortedNavigationItems = useMemo(
    () =>
      // oxlint-disable-next-line oxc/no-map-spread
      WORKSPACE_SIDEBAR_DYNAMIC_NAVIGATION_ITEMS_LINKS.map((item) => {
        const preference = workspacePreferences.items[item.key];
        return {
          ...item,
          // Views shares its page with All work (Projects section), which owns its highlight.
          highlight: item.key === "views" ? isViewsActive : item.highlight,
          sort_order: preference ? preference.sort_order : 0,
        };
      }).sort((a, b) => a.sort_order - b.sort_order),
    [workspacePreferences]
  );

  // Top: Home and Your work. Then the Workspace group: All work, the Agent, the workspace pages in
  // their saved order, and Customize. Pinned and Projects follow (sidebar.tsx).
  return (
    <>
      <div data-tour="sidebar-nav" className="flex flex-col gap-0.5">
        {filteredStaticNavigationItems.map((item) => (
          <SidebarItemBase key={item.key} item={item} />
        ))}
      </div>
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          className="flex h-7 w-full items-center justify-between rounded-sm px-2 text-left"
          aria-expanded={workspaceOpen}
          onClick={() => setWorkspaceOpen(!workspaceOpen)}
        >
          <span className={SIDEBAR_SECTION_LABEL}>{t("Workspace")}</span>
          <ChevronRight
            className={cn("size-3 text-placeholder transition-transform", { "rotate-90": workspaceOpen })}
          />
        </button>
        {workspaceOpen && (
          <>
            <Link
              href={joinUrlPath(workspaceSlug?.toString() ?? "", ALL_WORK_HREF)}
              onClick={() => window.innerWidth < 768 && toggleSidebar()}
            >
              <SidebarNavItem isActive={isAllWorkActive(pathname)}>
                <span className="flex items-center gap-1.5 text-13 font-medium">
                  <WorkItemsIcon className="size-4 flex-shrink-0" />
                  {t("All work")}
                </span>
              </SidebarNavItem>
            </Link>
            <SidebarItemBase item={WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS["ai_agent"]} />
            {sortedNavigationItems.map((item) => (
              <SidebarItemBase key={item.key} item={item} />
            ))}
            {/* More holds what is unpinned. With everything pinned it is still the way to unpin
                and reorder, so it stays, named for that. */}
            <SidebarNavItem>
              <button
                type="button"
                onClick={() => toggleExtendedSidebar()}
                className="flex flex-grow items-center gap-1.5 text-13 font-medium text-tertiary"
                id="extended-sidebar-toggle"
                aria-label={t(isExtendedSidebarOpened ? "Hide more items" : "Show more items")}
              >
                <Ellipsis className="size-4 flex-shrink-0" />
                <span>
                  {t(
                    isExtendedSidebarOpened
                      ? "Hide"
                      : sortedNavigationItems.some((item) => !isWorkspaceItemPinned(item.key))
                        ? "More"
                        : "Customize"
                  )}
                </span>
              </button>
            </SidebarNavItem>
          </>
        )}
      </div>
    </>
  );
});
