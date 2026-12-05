// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { observer } from "mobx-react";
import { cn } from "@plane/utils";
import { useUser } from "@/hooks/store/user";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { setLayout, useLayoutChoice } from "@/lib/layout-choice";
import { modeKind, type TModeKind } from "@/lib/workspace-mode";

const LAYOUTS: { kind: TModeKind; title: string; body: string; tools: string[] }[] = [
  {
    kind: "simple",
    title: "Simple",
    body: "For people new to tools like this. A short sidebar and nothing to learn first.",
    tools: ["Work items (list and board)", "Pages", "Intake", "AI agent"],
  },
  {
    kind: "agile",
    title: "Project manager",
    body: "Everything a PM uses every day, in the sidebar.",
    tools: [
      "Sprints (cycles) and epics (modules)",
      "Backlog and agile reports",
      "Goals & ideas, Budget & costs",
      "Views, Status and Epics pages",
      "Reports with burndown, velocity and Gantt",
      "Automations and Initiatives",
    ],
  },
];

/** Settings › Preferences: this person's layout, Simple or Project manager. */
export const LayoutSetting = observer(function LayoutSetting() {
  const userId = useUser().data?.id;
  const choice = useLayoutChoice();
  const { currentWorkspace } = useWorkspace();
  // Before choosing, people see the workspace default; show that as selected.
  const current = choice ?? modeKind(currentWorkspace?.mode);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-h6-medium text-primary">Layout</legend>
      <p className="text-13 text-secondary">
        Choose what your sidebar shows. Switch any time; nothing is deleted and every page stays reachable.
        {!choice && " You are on your workspace's default until you pick one."}
      </p>
      <div role="radiogroup" aria-label="Layout" className="grid max-w-[640px] grid-cols-1 gap-2 sm:grid-cols-2">
        {LAYOUTS.map((layout) => (
          <label
            key={layout.kind}
            className={cn(
              "flex cursor-pointer flex-col gap-2 rounded-lg border p-3 transition-colors",
              current === layout.kind ? "border-accent-strong bg-accent-subtle" : "border-subtle hover:bg-layer-1-hover"
            )}
          >
            <span className="flex items-center gap-2">
              <input
                type="radio"
                name="layout"
                checked={current === layout.kind}
                disabled={!userId}
                onChange={() => userId && setLayout(userId, layout.kind)}
              />
              <span className="text-13 font-bold text-primary">{layout.title}</span>
            </span>
            <span className="text-12 leading-5 text-secondary">{layout.body}</span>
            <ul className="flex list-disc flex-col gap-0.5 pl-5 text-12 text-tertiary">
              {layout.tools.map((tool) => (
                <li key={tool}>{tool}</li>
              ))}
            </ul>
          </label>
        ))}
      </div>
    </fieldset>
  );
});
