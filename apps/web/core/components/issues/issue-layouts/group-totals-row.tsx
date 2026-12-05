// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { observer } from "mobx-react";
import { CircleCheck, FileText, SignalHigh } from "lucide-react";
import { EEstimateSystem } from "@plane/constants";
import type { TIssue } from "@plane/types";
import { useProjectEstimates } from "@/hooks/store/estimates/use-project-estimate";
import { useProjectState } from "@/hooks/store/use-project-state";
import { groupTotals, pointsOf } from "./group-totals";

/**
 * Shortcut's numbers on a list group or kanban column: work items, points (from each project's
 * points estimate) and done items. Points and done count the items loaded so far.
 */
export const GroupTotalsRow = observer(function GroupTotalsRow({
  count,
  issueIds,
  issuesMap,
}: {
  count: number;
  issueIds: string[];
  issuesMap: Record<string, TIssue | undefined>;
}) {
  const { getStateById } = useProjectState();
  const { currentActiveEstimateIdByProjectId, estimateById } = useProjectEstimates();
  const totals = groupTotals(
    issueIds.flatMap((id) => {
      const issue = issuesMap[id];
      if (!issue) return [];
      const estimateId = issue.project_id ? currentActiveEstimateIdByProjectId(issue.project_id) : undefined;
      const estimate = estimateId ? estimateById(estimateId) : undefined;
      const value =
        estimate?.type === EEstimateSystem.POINTS && issue.estimate_point
          ? estimate.estimatePointById(issue.estimate_point)?.value
          : undefined;
      return [{ done: getStateById(issue.state_id)?.group === "completed", points: pointsOf(value) }];
    })
  );
  return (
    <span className="flex flex-shrink-0 items-center gap-2.5 text-12 font-medium text-tertiary">
      <span className="flex items-center gap-1" title="Work items">
        <FileText className="size-3.5" />
        {count}
      </span>
      <span className="flex items-center gap-1" title="Points">
        <SignalHigh className="size-3.5" />
        {totals.points}
      </span>
      <span className="flex items-center gap-1" title="Done">
        <CircleCheck className="size-3.5" />
        {totals.done}
      </span>
    </span>
  );
});
