// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Settings, UserPlus } from "lucide-react";
// plane imports
import { EUserPermissions, EUserPermissionsLevel, WORKSPACE_SETTINGS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import type { IWorkspaceBulkInviteFormData } from "@plane/types";
import { joinUrlPath } from "@plane/utils";
// components
import { SidebarNavItem } from "@/components/sidebar/sidebar-navigation";
import { SendWorkspaceInvitationModal } from "@/components/workspace/members";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useUserPermissions } from "@/hooks/store/user";

const ROW = "flex items-center gap-1.5 text-13 font-medium";

/** Pinned to the bottom of the sidebar: Settings (integrations live inside) and, for admins, Invite members. */
export const SidebarFooter = observer(function SidebarFooter() {
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const { t } = useTranslation();
  const { workspaceSlug } = useParams();
  const slug = workspaceSlug?.toString() ?? "";
  const { allowPermissions } = useUserPermissions();
  const {
    workspace: { inviteMembersToWorkspace },
  } = useMember();

  const links = [{ ...WORKSPACE_SETTINGS.general, label: "Settings", icon: Settings }].filter((link) =>
    allowPermissions(link.access, EUserPermissionsLevel.WORKSPACE, slug)
  );
  const canInvite = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE, slug);

  // Same outcome as Settings > Members: an invitation stands even when its email could not go out.
  const invite = async (data: IWorkspaceBulkInviteFormData) => {
    try {
      const response = (await inviteMembersToWorkspace(slug, data)) as unknown as
        | { message?: string; email_not_sent?: boolean }
        | undefined;
      setIsInviteOpen(false);
      setToast({
        type: response?.email_not_sent ? TOAST_TYPE.WARNING : TOAST_TYPE.SUCCESS,
        title: response?.email_not_sent ? "Invited, but not emailed" : "Success!",
        message: response?.email_not_sent
          ? (response.message ?? "")
          : t("workspace_settings.settings.members.invitations_sent_successfully"),
      });
    } catch (error) {
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Error!",
        message: (error as { error?: string })?.error ?? t("something_went_wrong_please_try_again"),
      });
      throw error;
    }
  };

  if (links.length === 0 && !canInvite) return null;

  return (
    <div className="flex flex-col gap-0.5 px-3 py-2">
      {links.map((link) => (
        <Link key={link.key} href={joinUrlPath(slug, link.href)}>
          <SidebarNavItem>
            <span className={ROW}>
              <link.icon className="size-4 flex-shrink-0" />
              {link.label}
            </span>
          </SidebarNavItem>
        </Link>
      ))}
      {canInvite && (
        <>
          <SendWorkspaceInvitationModal
            isOpen={isInviteOpen}
            onClose={() => setIsInviteOpen(false)}
            onSubmit={invite}
          />
          <button type="button" onClick={() => setIsInviteOpen(true)}>
            <SidebarNavItem>
              <span className={ROW}>
                <UserPlus className="size-4 flex-shrink-0" />
                Invite members
              </span>
            </SidebarNavItem>
          </button>
        </>
      )}
    </div>
  );
});
