/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect } from "react";
import { observer } from "mobx-react";
import { useTranslation } from "@plane/i18n";
import { useProject } from "@/hooks/store/use-project";
import { useWorkspace } from "@/hooks/store/use-workspace";

type PageHeadTitleProps = {
  title?: string;
  description?: string;
};

export function PageHead(props: PageHeadTitleProps) {
  const { title } = props;

  useEffect(() => {
    if (title) {
      document.title = title ?? "Friday · Project management that stays out of your way";
    }
  }, [title]);

  return null;
}

/** Sets "<Project> - <screen>" as the tab title for the project screens this fork adds. */
export const ProjectPageHead = observer(function ProjectPageHead({
  projectId,
  titleKey,
}: {
  projectId: string;
  titleKey: string;
}) {
  const { t } = useTranslation();
  const { getPartialProjectById } = useProject();
  const name = getPartialProjectById(projectId)?.name;
  return <PageHead title={name ? `${name} - ${t(titleKey)}` : t(titleKey)} />;
});

/** Sets "<Workspace> - <screen>" as the tab title, as Plane's own workspace screens do. */
export const WorkspacePageHead = observer(function WorkspacePageHead({ title }: { title: string }) {
  const { currentWorkspace } = useWorkspace();
  const name = currentWorkspace?.name;
  return <PageHead title={name ? `${name} - ${title}` : title} />;
});
