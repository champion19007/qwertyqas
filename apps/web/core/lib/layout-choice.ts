// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useSyncExternalStore } from "react";
import { useUser } from "@/hooks/store/user";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { AGILE_MODE, SIMPLE_MODE, type TModeKind } from "./workspace-mode";

/**
 * Each person's own layout: Simple, or Project manager (the "agile" kind in workspace-mode.ts).
 * The welcome question sets it ("new to tools like this" → Simple, "know my way around" → Project
 * manager) and Settings › Preferences switches it. Until a person chooses, they see the workspace's
 * default mode. Kept in this browser per person, like the tutorial progress.
 */
const key = (userId: string) => `qq-layout:v1:${userId}`;

export const readLayout = (userId: string, storage: Pick<Storage, "getItem"> = localStorage): TModeKind | null => {
  try {
    const value = storage.getItem(key(userId));
    return value === "simple" || value === "agile" ? value : null;
  } catch {
    return null;
  }
};

/** The layout a welcome-question answer starts someone with. */
export const layoutFromExperience = (experience: "new" | "experienced"): TModeKind =>
  experience === "experienced" ? "agile" : "simple";

/** The mode the sidebar follows: the person's own choice, else the workspace default. */
export const effectiveMode = (choice: TModeKind | null, workspaceMode: unknown): unknown =>
  choice === "simple" ? SIMPLE_MODE : choice === "agile" ? AGILE_MODE : workspaceMode;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function setLayout(userId: string, layout: TModeKind, storage: Pick<Storage, "setItem"> = localStorage) {
  try {
    storage.setItem(key(userId), layout);
  } catch {
    // Storage refused (private window): nothing is kept, so the layout stays as it was.
  }
  listeners.forEach((listener) => listener());
}

/** This person's choice (null: not chosen yet), updating everywhere when it changes. */
export function useLayoutChoice(): TModeKind | null {
  const userId = useUser().data?.id;
  return useSyncExternalStore(
    subscribe,
    () => (userId ? readLayout(userId) : null),
    () => null
  );
}

/** The mode to lay the sidebars out by, for the signed-in person in the current workspace. */
export function useLayoutMode(): unknown {
  const choice = useLayoutChoice();
  const workspaceMode = useWorkspace().currentWorkspace?.mode;
  return effectiveMode(choice, workspaceMode);
}
