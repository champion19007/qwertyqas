// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { cn } from "@plane/utils";
import { WORKSPACE_MODE_OPTIONS, modeKind } from "@/lib/workspace-mode";
import type { TWorkspaceMode } from "@/lib/workspace-mode";

const ANSWER = { simple: "No, keep it simple", agile: "Yes, we use Agile" } as const;

/**
 * Asked when a workspace is created: does the team work in sprints? The answer sets the workspace
 * mode (Simple or Agile), which decides how much the sidebar shows. Changeable in Settings.
 */
export function SprintQuestion({
  value,
  onChange,
}: {
  value: TWorkspaceMode;
  onChange: (mode: TWorkspaceMode) => void;
}) {
  const kind = modeKind(value);
  return (
    // A plain labelled radio group: a <legend> is laid out outside the flex flow and squeezed the hint.
    <div role="radiogroup" aria-labelledby="sprint-question" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p id="sprint-question" className="text-13 font-medium text-primary">
          Does your team work in sprints?
        </p>
        <p className="text-12 leading-5 text-tertiary">
          Not sure? Keep it simple. You can switch any time in Settings.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {WORKSPACE_MODE_OPTIONS.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex cursor-pointer flex-col gap-1 rounded-lg border p-3 transition-colors",
              option.kind === kind
                ? "border-accent-strong bg-accent-subtle"
                : "border-subtle hover:bg-layer-transparent-hover"
            )}
          >
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name="workspace-mode"
                checked={option.kind === kind}
                onChange={() => onChange(option.value)}
              />
              <span className="text-13 font-semibold text-primary">{ANSWER[option.kind]}</span>
            </span>
            <span className="text-12 leading-5 text-secondary">{option.description}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
