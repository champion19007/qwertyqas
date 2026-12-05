/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Columns3 } from "lucide-react";
import { useParams } from "next/navigation";
import { Breadcrumbs, Header } from "@plane/ui";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { AppHeader } from "@/components/core/app-header";
import { ContentWrapper } from "@/components/core/content-wrapper";
import { WorkspacePageHead } from "@/components/core/page-title";
import { StatusPage } from "@/components/status/status-page";

export default function WorkspaceStatusPage() {
  const { workspaceSlug } = useParams();
  return (
    <>
      <WorkspacePageHead title="Status" />
      <AppHeader
        header={
          <Header>
            <Header.LeftItem>
              <Breadcrumbs>
                <Breadcrumbs.Item
                  component={<BreadcrumbLink label="Status" icon={<Columns3 className="size-4 text-secondary" />} />}
                />
              </Breadcrumbs>
            </Header.LeftItem>
          </Header>
        }
      />
      <ContentWrapper>
        <StatusPage workspaceSlug={workspaceSlug?.toString() ?? ""} />
      </ContentWrapper>
    </>
  );
}
