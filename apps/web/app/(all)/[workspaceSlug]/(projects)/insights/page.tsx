/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useParams } from "next/navigation";
import { WorkspacePageHead } from "@/components/core/page-title";
import { InsightsPage } from "@/components/insights/insights-page";

export default function WorkspaceInsightsPage() {
  const { workspaceSlug } = useParams();
  return (
    <>
      <WorkspacePageHead title="Reports" />
      <InsightsPage workspaceSlug={workspaceSlug?.toString() ?? ""} />
    </>
  );
}
