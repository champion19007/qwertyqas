// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

/**
 * What's new: one entry per release, newest first. Add an entry whenever an update ships; the top
 * bar's "What's new" button shows a dot until each person has opened the newest one.
 * `id` is the release date (YYYY-MM-DD, with a suffix such as "-2" for a second release that day),
 * so ids sort in release order.
 */
export type TRelease = {
  id: string;
  date: string;
  title: string;
  items: string[];
};

/**
 * How many releases this person hasn't seen, for the dot on the button. `lastSeenId` is the newest
 * release id they opened on this device, or null if they never opened the panel.
 */
export const unseenCount = (releases: TRelease[], lastSeenId: string | null): number => {
  if (releases.length === 0) return 0;
  // A first visit gets a gentle nudge for the newest release, not the whole history.
  if (lastSeenId === null) return 1;
  // Ids are dates, so "newer than" still works if the release they last saw was removed.
  return releases.filter((release) => release.id > lastSeenId).length;
};

export const CHANGELOG: TRelease[] = [
  {
    id: "2026-12-04",
    date: "4 December 2026",
    title: "Faster and smoother, and a new name",
    items: [
      "Qwertyqas is now Friday, with a new logo: a road from start to done. It also plays in a new opening animation the first time you open Friday.",
      "Moving a card to another column, or changing its status anywhere, updates instantly. The board no longer greys out and redraws.",
      "The app opens much faster after an update: about 1 second instead of up to 13.",
      "Boards with many cards do far less work when anything changes.",
      "Simple and Agile modes: new workspaces ask whether your team works in sprints. Simple shows just work items, pages and the AI agent; Agile adds cycles, modules, the backlog and reports. Switch any time in Settings › General.",
    ],
  },
  {
    id: "2026-12-02",
    date: "2 December 2026",
    title: "AI that does the busywork",
    items: [
      "Describe a work item in one sentence and AI fills in the title, priority, assignee, labels and dates. You confirm before it's created.",
      "Intake requests arrive triaged: AI suggests labels, a priority and a likely duplicate.",
      'Filter by asking, for example "Priya\'s overdue bugs", instead of building filters by hand.',
      "Break a big work item into sub-items in one click.",
      "A weekly project recap and a cycle wrap-up, written for you.",
      "The AI agent page plans a project, cycle and work items from one command, shows the plan, then sets it up.",
      'Recurring work items: "every Monday: standup notes" creates itself.',
      "Reply to a comment in a thread.",
      "Search operators such as is:open and assignee:me.",
    ],
  },
  {
    id: "2026-11-30",
    date: "30 November 2026",
    title: "Fixes",
    items: ["The month and year menus in the date picker are readable in the dark theme."],
  },
  {
    id: "2026-11-29",
    date: "29 November 2026",
    title: "A new look, tutorials and GitHub sign-in",
    items: [
      "A brighter navy theme, with boards, work item pages and lists redesigned so everything fits on one screen.",
      "A first-run tour, a ? button on each page that explains it, and a practice project with sample data.",
      "Two-key shortcuts are held together (N + P). Prefer pressing them one after another? Turn on sticky keys in Settings › Preferences.",
      "Sign in with email and password, Google or GitHub, all on one screen.",
      "On phones, a tab bar at the bottom for Home, My work, Inbox and Projects.",
    ],
  },
];
