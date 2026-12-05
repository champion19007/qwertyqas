// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

/**
 * The practice project: a real project with sample work whose titles say what to try. People learn
 * by doing it in the app instead of asking how. It is an ordinary project, deleted from its
 * settings like any other.
 */
export const PRACTICE_NAME = "Practice project";
const PRACTICE_IDENTIFIER = "PRACTICE";

export const PRACTICE_WORK_ITEMS = [
  "Open me: read the description, then add a comment",
  "Assign me to yourself",
  "Set a due date on me",
  "Switch to the board and drag me to another column",
  "Give me a priority and a label",
  "Add me to the practice cycle",
  "Mark me done when you have tried everything above",
];

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type TDeps = {
  /** Projects the person can already see, to reuse a practice project rather than make a second. */
  projects: { id: string; name: string; identifier: string }[];
  createProject: (data: Record<string, unknown>) => Promise<{ id: string }>;
  createWorkItem: (projectId: string, data: { name: string; description_html: string }) => Promise<unknown>;
  createCycle: (projectId: string, data: { name: string; start_date: string; end_date: string }) => Promise<unknown>;
  createModule: (projectId: string, data: { name: string; description: string }) => Promise<unknown>;
  now?: () => number;
};

/** Creates the practice project (or finds the existing one) and returns its id. */
export async function createPracticeProject(deps: TDeps): Promise<string> {
  const existing = deps.projects.find((project) => project.name === PRACTICE_NAME);
  if (existing) return existing.id;

  // A workspace may already use PRACTICE as an identifier for something else.
  const taken = new Set(deps.projects.map((project) => project.identifier.toUpperCase()));
  let identifier = PRACTICE_IDENTIFIER;
  for (let n = 2; taken.has(identifier); n += 1) identifier = `PRACTICE${n}`;

  const project = await deps.createProject({
    name: PRACTICE_NAME,
    identifier,
    description: "Sample work to learn Friday by doing. Delete this project from its settings when you are done.",
    network: 2,
  });

  for (const name of PRACTICE_WORK_ITEMS) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time keeps them in this order (MOB-1, MOB-2…)
    await deps.createWorkItem(project.id, {
      name,
      description_html: `<p>This is a practice work item. ${name}.</p>`,
    });
  }
  const now = (deps.now ?? Date.now)();
  await deps.createCycle(project.id, {
    name: "Practice cycle",
    start_date: isoDay(now),
    end_date: isoDay(now + 13 * DAY),
  });
  await deps.createModule(project.id, {
    name: "Practice module",
    description: "A module groups the work for one feature. Add some of the practice work items to it.",
  });
  return project.id;
}
