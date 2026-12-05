/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import useSWR from "swr";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { isEdgeBackend } from "@/edge/config";

type TJoinable = { workspaces: { id: string; slug: string; name: string }[]; emailProved: boolean };

/** Workspace invites: workspaces that approved this person's email domain, to join without an invite. */
export function JoinByDomain() {
  const joinable = useSWR(isEdgeBackend ? "joinable-workspaces" : null, async () => {
    const response = await fetch("/api/users/me/joinable-workspaces", { credentials: "same-origin" });
    return (await response.json()) as TJoinable;
  });
  const [joining, setJoining] = useState("");

  const join = async (slug: string) => {
    setJoining(slug);
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(slug)}/join`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(String(response.status));
      // A full load, so the workspace list and its local copy start fresh.
      window.location.assign(`/${slug}`);
    } catch {
      setToast({ type: TOAST_TYPE.ERROR, title: "Could not join", message: "Please try again." });
      setJoining("");
    }
  };

  const data = joinable.data;
  if (!data || data.workspaces.length === 0) return null;
  return (
    <div className="flex w-full max-w-md flex-col gap-3 rounded-md border border-subtle p-4">
      <h4 className="text-14 font-medium">Your company is on Friday</h4>
      {!data.emailProved && (
        <p className="text-12 text-secondary">
          To join, sign out and sign in again with an email link (or Google). That proves the address is yours.
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {data.workspaces.map((workspace) => (
          <li key={workspace.id} className="flex items-center justify-between gap-3">
            <span className="text-13">{workspace.name}</span>
            <Button
              variant="primary"
              size="sm"
              disabled={!data.emailProved || joining !== ""}
              loading={joining === workspace.slug}
              onClick={() => void join(workspace.slug)}
            >
              Join
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
