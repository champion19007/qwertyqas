/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { setPromiseToast } from "@plane/propel/toast";
import type { IProject } from "@plane/types";
import { ToggleSwitch } from "@plane/ui";
// components
import { SettingsBoxedControlItem } from "@/components/settings/boxed-control-item";
// hooks
import { useProject } from "@/hooks/store/use-project";

/** Who each feature is for, shown under its description so a project admin can tell if they need it. */
const FOR_WHOM: Partial<Record<keyof IProject, string>> = {
  cycle_view: "Teams that work in fixed time boxes, such as two-week sprints.",
  page_view: "Every team: specs, meeting notes and decisions kept next to the work.",
  inbox_view: "Teams that take requests from other people and review them before they become work.",
  module_view: "Bigger projects split into parts, such as a release or a feature with many work items.",
  issue_views_view: "People who check the same filtered list often, such as the team's open bugs.",
  agile_view: "Scrum or kanban teams that estimate in story points and track velocity.",
  planning_view: "Leads who set goals for the quarter and collect ideas from the team.",
  boards_view: "Teams that run retrospectives, risk registers or decision logs.",
  costs_view: "Projects with a budget to track, such as client or funded work.",
};

type Props = {
  description?: React.ReactNode;
  disabled?: boolean;
  projectId: string;
  featureProperty: keyof IProject;
  title: React.ReactNode;
  value: boolean;
  workspaceSlug: string;
};

export const ProjectSettingsFeatureControlItem = observer(function ProjectSettingsFeatureControlItem(props: Props) {
  const { description, disabled, featureProperty, projectId, title, value, workspaceSlug } = props;
  // store hooks
  const { getProjectById, updateProject } = useProject();
  // derived values
  const currentProjectDetails = getProjectById(projectId);

  const handleSubmit = () => {
    if (!workspaceSlug || !projectId || !currentProjectDetails) return;

    // making the request to update the project feature
    const settingsPayload = {
      [featureProperty]: !currentProjectDetails?.[featureProperty],
    };
    const updateProjectPromise = updateProject(workspaceSlug, projectId, settingsPayload);

    setPromiseToast(updateProjectPromise, {
      loading: "Updating project feature...",
      success: {
        title: "Success!",
        message: () => "Project feature updated successfully.",
      },
      error: {
        title: "Error!",
        message: () => "Something went wrong while updating project feature. Please try again.",
      },
    });
    void updateProjectPromise.then(() => {
      return undefined;
    });
  };

  return (
    <SettingsBoxedControlItem
      title={title}
      description={
        FOR_WHOM[featureProperty] ? (
          <>
            {description}
            <span className="mt-1 block text-secondary">For: {FOR_WHOM[featureProperty]}</span>
          </>
        ) : (
          description
        )
      }
      control={<ToggleSwitch value={value} onChange={handleSubmit} disabled={disabled} size="sm" />}
    />
  );
});
