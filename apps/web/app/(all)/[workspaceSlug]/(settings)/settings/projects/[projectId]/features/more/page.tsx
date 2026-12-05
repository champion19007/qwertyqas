/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Switches for the optional modules. Each is off until a project admin turns it on; turning one
// off hides it again and keeps its data.

import { observer } from "mobx-react";
import type { IProject } from "@plane/types";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { SettingsContentWrapper } from "@/components/settings/content-wrapper";
import { SettingsHeading } from "@/components/settings/heading";
import { ProjectSettingsFeatureControlItem } from "@/components/settings/project/content/feature-control-item";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import type { Route } from "./+types/page";
import { FeaturesMoreProjectSettingsHeader } from "./header";

const MODULES: { property: keyof IProject; title: string; description: string }[] = [
  {
    property: "agile_view",
    title: "Agile planning",
    description:
      "Scrum and kanban: a backlog, sprints with story points, a board with WIP limits, reports and repository connections.",
  },
  {
    property: "planning_view",
    title: "Goals & ideas",
    description: "Set goals with measurable key results, and collect ideas before they become work items.",
  },
  {
    property: "boards_view",
    title: "Boards & canvases",
    description: "Freeform boards of cards, such as a risk register or a retrospective, linked to work items.",
  },
  {
    property: "costs_view",
    title: "Budget & costs",
    description: "A planned budget and recorded expenses, for project administrators only.",
  },
];

function FeaturesMoreSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { workspaceUserInfo, allowPermissions } = useUserPermissions();
  const { currentProjectDetails } = useProject();
  const canPerformProjectAdminActions = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.PROJECT);

  if (workspaceUserInfo && !canPerformProjectAdminActions) {
    return <NotAuthorizedView section="settings" isProjectView className="h-auto" />;
  }

  return (
    <SettingsContentWrapper header={<FeaturesMoreProjectSettingsHeader />}>
      <PageHead
        title={
          currentProjectDetails?.name
            ? `${currentProjectDetails.name} settings - Agile, goals, boards & costs`
            : undefined
        }
      />
      <section className="w-full">
        <SettingsHeading
          title="Agile, goals, boards & costs"
          description="Turn on only what this project needs. Each one is off until you switch it on, and switching it off hides it again without deleting anything."
        />
        <div className="mt-7 flex flex-col gap-3">
          {MODULES.map((module) => (
            <ProjectSettingsFeatureControlItem
              key={module.property}
              title={module.title}
              description={module.description}
              featureProperty={module.property}
              projectId={projectId}
              value={!!currentProjectDetails?.[module.property]}
              workspaceSlug={workspaceSlug}
            />
          ))}
        </div>
      </section>
    </SettingsContentWrapper>
  );
}

export default observer(FeaturesMoreSettingsPage);
