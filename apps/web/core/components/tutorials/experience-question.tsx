// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { Dialog } from "@headlessui/react";
import { Compass, Rocket } from "lucide-react";
import { EModalWidth, ModalCore } from "@plane/ui";
import type { TExperience } from "./progress";

const ANSWERS: { value: TExperience; icon: typeof Compass; title: string; detail: string }[] = [
  {
    value: "new",
    icon: Compass,
    title: "No, this is new to me",
    detail:
      "You start with the Simple layout (work items, pages, intake and the AI agent) and a short tour on each page.",
  },
  {
    value: "experienced",
    icon: Rocket,
    title: "Yes, I know my way around",
    detail:
      "You get the Project manager layout: sprints, epics, backlog, goals, budget, status, reports and more. No tours.",
  },
];

/**
 * Asked once per person, on their first visit to a workspace: have they used a tool like this
 * before? The answer picks their layout (lib/layout-choice.ts) and whether the page tours start by
 * themselves (TutorialHost).
 */
export function ExperienceQuestion({ onAnswer }: { onAnswer: (experience: TExperience) => void }) {
  return (
    // Closing without an answer counts as "new": the tours can be skipped at any step.
    <ModalCore isOpen handleClose={() => onAnswer("new")} width={EModalWidth.XL}>
      <div className="flex flex-col gap-5 p-6">
        <div className="flex flex-col gap-1">
          <Dialog.Title className="text-18 font-semibold text-primary">Welcome to Friday</Dialog.Title>
          <p className="text-13 text-secondary">
            Have you used a tool like Jira, Linear, Asana or Trello before? We will set up your layout and help to
            match.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          {ANSWERS.map(({ value, icon: Icon, title, detail }) => (
            <button
              key={value}
              type="button"
              onClick={() => onAnswer(value)}
              className="flex items-start gap-3 rounded-lg border border-subtle p-3 text-left transition-colors hover:border-accent-strong hover:bg-accent-subtle focus-visible:outline-2 focus-visible:outline-accent-strong"
            >
              <Icon className="mt-0.5 size-5 shrink-0 text-accent-primary" />
              <span className="flex flex-col gap-0.5">
                <span className="text-14 font-semibold text-primary">{title}</span>
                <span className="text-12 leading-5 text-secondary">{detail}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="text-12 text-tertiary">
          Switch layouts any time in Settings › Preferences, and restart the tours from Help.
        </p>
      </div>
    </ModalCore>
  );
}
