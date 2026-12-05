/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Flag } from "lucide-react";
import { useParams } from "next/navigation";
import { Breadcrumbs, Header } from "@plane/ui";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { AppHeader } from "@/components/core/app-header";
import { ContentWrapper } from "@/components/core/content-wrapper";
import { WorkspacePageHead } from "@/components/core/page-title";
import { EpicsPage } from "@/components/epics/epics-page";

export default function WorkspaceEpicsPage() {
  const { workspaceSlug } = useParams();
  return (
    <>
      <WorkspacePageHead title="Epics" />
      <AppHeader
        header={
          <Header>
            <Header.LeftItem>
              <Breadcrumbs>
                <Breadcrumbs.Item
                  component={<BreadcrumbLink label="Epics" icon={<Flag className="size-4 text-secondary" />} />}
                />
              </Breadcrumbs>
            </Header.LeftItem>
          </Header>
        }
      />
      <ContentWrapper>
        <EpicsPage workspaceSlug={workspaceSlug?.toString() ?? ""} />
      </ContentWrapper>
    </>
  );
}
