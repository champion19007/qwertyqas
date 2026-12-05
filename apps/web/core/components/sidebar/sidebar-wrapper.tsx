/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react";
// plane helpers
import { useOutsideClickDetector } from "@plane/hooks";
import { PreferencesIcon } from "@plane/propel/icons";
import { ScrollArea } from "@plane/propel/scrollarea";
import { CustomizeNavigationDialog } from "@/components/navigation/customize-navigation-dialog";
import { useAppTheme } from "@/hooks/store/use-app-theme";
import useSize from "@/hooks/use-window-size";
// plane web components
import { AppSidebarToggleButton } from "./sidebar-toggle-button";
import { IconButton } from "@plane/propel/icon-button";

type TSidebarWrapperProps = {
  title: string;
  children: React.ReactNode;
  /** Pinned below the scrolling list. */
  footer?: React.ReactNode;
};

export const SidebarWrapper = observer(function SidebarWrapper(props: TSidebarWrapperProps) {
  const { title, children, footer } = props;
  // state
  const [isCustomizeNavDialogOpen, setIsCustomizeNavDialogOpen] = useState(false);
  const { toggleSidebar, sidebarCollapsed } = useAppTheme();
  const windowSize = useSize();
  const ref = useRef<HTMLDivElement>(null);

  useOutsideClickDetector(ref, () => {
    if (sidebarCollapsed === false && window.innerWidth < 768) {
      toggleSidebar(true);
    }
  });

  useEffect(() => {
    // Collapse, not toggle: this wrapper is mounted twice (sidebar and its peek view), and two
    // toggles in one render would reopen the sidebar.
    if (windowSize[0] < 768 && !sidebarCollapsed) toggleSidebar(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowSize]);

  return (
    <>
      <CustomizeNavigationDialog isOpen={isCustomizeNavDialogOpen} onClose={() => setIsCustomizeNavDialogOpen(false)} />
      <div ref={ref} className="flex h-full w-full animate-fade-in flex-col">
        {/* The switcher sits right above in the top bar. The controls float in the corner and show on
            hover (or keyboard focus), so the menu starts right under the switcher. */}
        <span className="sr-only">{title}</span>
        <div className="absolute top-1.5 right-2 z-10 opacity-0 transition-opacity group-hover/sidebar:opacity-100 focus-within:opacity-100">
          <div className="flex items-center gap-1 rounded-md bg-canvas/90 p-0.5 backdrop-blur-xs">
            <div className="flex items-center gap-1">
              <IconButton
                size="base"
                variant="ghost"
                icon={PreferencesIcon}
                onClick={() => setIsCustomizeNavDialogOpen(true)}
                aria-label="Sidebar preferences"
              />
              <AppSidebarToggleButton />
            </div>
          </div>
        </div>

        <ScrollArea
          orientation="vertical"
          scrollType="hover"
          size="sm"
          rootClassName="min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto"
          viewportClassName="flex flex-col gap-4 overflow-x-hidden h-full w-full overflow-y-auto px-3 pt-2 pb-3"
        >
          {children}
        </ScrollArea>
        {footer}
      </div>
    </>
  );
});
