/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Link, Outlet, useLocation } from "react-router";
// plane imports
import { Header, Row } from "@plane/ui";
import { cn } from "@plane/utils";
// components
import { TabNavigationRoot } from "@/components/navigation/tab-navigation-root";
// hooks
import { useAppTheme } from "@/hooks/store/use-app-theme";
import { useProject } from "@/hooks/store/use-project";
import { useProjectNavigationPreferences } from "@/hooks/use-navigation-preferences";
// layouts
import { ProjectAuthWrapper } from "@/layouts/auth-layout/project-wrapper";
// local imports
import type { Route } from "./+types/layout";

function ProjectLayout({ params }: Route.ComponentProps) {
  // router
  const { workspaceSlug, projectId } = params;
  const { pathname } = useLocation();
  const { getPartialProjectById } = useProject();
  const project = getPartialProjectById(projectId);
  const feature = pathname.split(`/projects/${projectId}/`)[1]?.split("/")[0];
  const featureNames: Record<string, string> = {
    planning: "Goals & ideas",
    agile: "Agile planning",
    costs: "Budget & costs",
  };
  const featureTitle = feature ? featureNames[feature] : undefined;
  // store hooks
  const { sidebarCollapsed } = useAppTheme();
  // preferences
  const { preferences: projectPreferences } = useProjectNavigationPreferences();

  return (
    <>
      {projectPreferences.navigationMode === "TABBED" && (
        <div className="z-20">
          <Row className="flex h-header w-full items-center gap-2 border-b border-subtle bg-surface-1">
            <div className="flex h-full w-full items-center gap-2 divide-x divide-subtle">
              <div className="flex size-full flex-1 items-center gap-2">
                <Header className={cn("h-full", { "pl-1.5": !sidebarCollapsed })}>
                  <Header.LeftItem className="flex h-full max-w-full items-center gap-2">
                    <TabNavigationRoot workspaceSlug={workspaceSlug} projectId={projectId} />
                  </Header.LeftItem>
                </Header>
              </div>
            </div>
          </Row>
        </div>
      )}
      <ProjectAuthWrapper workspaceSlug={workspaceSlug} projectId={projectId}>
        {featureTitle ? (
          <div className="flex size-full min-h-0 min-w-0 flex-col">
            {projectPreferences.navigationMode !== "TABBED" && (
              <header className="flex h-header shrink-0 items-center gap-3 border-b border-subtle bg-surface-1 px-4">
                <nav aria-label="Project breadcrumb" className="flex min-w-0 items-center gap-2 text-13">
                  <Link
                    to={`/${workspaceSlug}/projects/${projectId}/issues/`}
                    className="truncate text-secondary hover:text-primary"
                  >
                    {project?.name ?? "Project"}
                  </Link>
                  <span aria-hidden="true" className="text-tertiary">
                    /
                  </span>
                  <span className="truncate font-medium text-primary">{featureTitle}</span>
                </nav>
              </header>
            )}
            <div className="min-h-0 min-w-0 flex-1">
              <Outlet />
            </div>
          </div>
        ) : (
          <Outlet />
        )}
      </ProjectAuthWrapper>
    </>
  );
}

export default observer(ProjectLayout);
