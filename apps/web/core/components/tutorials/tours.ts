// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

/**
 * The guided tours. A step points at an element marked `data-tour="<target>"`; a step without a
 * target (or whose element is not on the page) shows in the middle of the screen. `about` is what
 * the page's ? button says.
 */
export type TTourStep = { target?: string; title: string; body: string };
export type TTour = {
  id: string;
  name: string;
  about: string;
  /** Pathname inside a workspace, after `/<slug>`, e.g. "/projects/<id>/issues/". */
  match: RegExp;
  steps: TTourStep[];
  /** Offer the practice project at the end of this tour. */
  offerPractice?: boolean;
};

const replay: TTourStep = {
  target: "help-button",
  title: "See this again any time",
  body: "Press the ? at the top right of the page to read what it does, replay this tour or practise with sample data.",
};

const pageTour = (id: string, name: string, match: RegExp, about: string, extra: TTourStep[] = []): TTour => ({
  id,
  name,
  about,
  match,
  steps: [{ target: "page-header", title: name, body: about }, ...extra, replay],
});

export const TOURS: TTour[] = [
  {
    id: "welcome",
    name: "Welcome tour",
    about: "Home shows your day: your open work, checklist items, what is due soon and recent activity.",
    match: /^\/?$/,
    offerPractice: true,
    steps: [
      {
        title: "Welcome to Friday",
        body: "A two-minute tour of where everything is. You can skip this tour, or skip all tutorials, at any step.",
      },
      {
        target: "sidebar-nav",
        title: "Your places",
        body: "Home is your day at a glance and Your work lists what is assigned to you. The Workspace group below holds All work, the Agent and the pages that span every project.",
      },
      {
        target: "projects",
        title: "Projects",
        body: "Each project shows its everyday tools; the rest wait under More. Pin what you use most and it appears in Pinned.",
      },
      {
        target: "create",
        title: "Create anything",
        body: "This button creates what fits the page you are on. The arrow lists everything else: projects, cycles, modules, pages and views.",
      },
      {
        target: "search",
        title: "Search and commands",
        body: "Find any work item, project or page, or run a command. Press Ctrl K (⌘K on a Mac) from anywhere.",
      },
      {
        target: "inbox",
        title: "Inbox",
        body: "Mentions, assignments and replies on things you follow arrive here.",
      },
      {
        target: "help-button",
        title: "Help on every page",
        body: "The ? at the top right of each page explains it and replays its tour. Help › Restart tutorials starts them all again.",
      },
      {
        title: "Learn by doing",
        body: "Create a practice project with sample work items. Each one tells you what to try, and the project's pages show a short tour the first time you open them. Delete it from project settings when you are done.",
      },
    ],
  },
  pageTour(
    "work-items",
    "Work items",
    /^\/projects\/[^/]+\/issues\/?$/,
    "Everything to be done in this project. Each row is a work item: open one to see its details, comments and history.",
    [
      {
        target: "layouts",
        title: "Five ways to look",
        body: "List, board, calendar, spreadsheet and timeline. Each list group and board column shows its work items, points and how many are done. On the board, drag a card to another column to change its state.",
      },
      {
        target: "create",
        title: "Add work",
        body: "Create a work item here, or press C anywhere in the project.",
      },
    ]
  ),
  pageTour(
    "cycles",
    "Cycles",
    /^\/projects\/[^/]+\/cycles\/?$/,
    "Cycles are short, time-boxed rounds of work, like sprints. Plan what fits, then watch progress until the end date.",
    [
      {
        target: "create",
        title: "Start a cycle",
        body: "Give it dates, then add work items to it from the list or the board.",
      },
    ]
  ),
  pageTour(
    "modules",
    "Modules",
    /^\/projects\/[^/]+\/modules\/?$/,
    "Modules group the work that delivers one feature or goal, however many cycles it takes.",
    [
      {
        target: "create",
        title: "Create a module",
        body: "Name the feature, set a lead and dates, then add work items to it.",
      },
    ]
  ),
  pageTour(
    "project-views",
    "Views",
    /^\/projects\/[^/]+\/views\/?$/,
    "Views are saved filters for this project, such as 'Bugs due this week', so you can get back to a list in one click."
  ),
  pageTour(
    "pages",
    "Pages",
    /^\/projects\/[^/]+\/pages\/?$/,
    "Pages are documents: specs, meeting notes, decisions. Start from a template to get headings and prompts to fill in."
  ),
  pageTour(
    "intake",
    "Intake",
    /^\/projects\/[^/]+\/intake\/?$/,
    "Requests from outside the team wait here until someone accepts, declines or snoozes them."
  ),
  pageTour(
    "initiatives",
    "Initiatives",
    /^\/initiatives\/?$/,
    "Initiatives are big goals that span projects. Each groups modules, has an owner and a target date, and gets regular health updates."
  ),
  pageTour(
    "epics",
    "Epics",
    /^\/epics\/?$/,
    "Large pieces of work across your projects. Switch between Kanban, Column and Table views at the top right; each epic shows how many of its stories are done, its points, target date and owners."
  ),
  pageTour(
    "status",
    "Status",
    /^\/status\/?$/,
    "Who is working on what: each person's stories by workflow state. Pick Swimlanes, Columns or Compact, filter by workflow, epic, state, label, type or priority, colour cards by type, team or priority, and export the stories as CSV."
  ),
  pageTour(
    "insights",
    "Reports",
    /^\/insights\/?$/,
    "Charts of how work moves: created and completed, velocity, burndown, cumulative flow and a Gantt chart of sprints. Use Charts to switch more on or off; the same list is in Settings › Preferences."
  ),
  pageTour(
    "automations",
    "Automations",
    /^\/automations\/?$/,
    "Rules that do routine chores for you, such as nudging overdue work or triaging new bugs. Start from a recipe or build your own."
  ),
  pageTour(
    "workspace-views",
    "Views",
    /^\/workspace-views\/?$/,
    "Lists of work items across all your projects: built-in ones, and filters people saved."
  ),
];

/** The tour for a pathname, given without the leading `/<workspace slug>`. */
export const tourForPath = (path: string) => TOURS.find((tour) => tour.match.test(path));

/** Strips `/<slug>` from a full pathname. */
export const workspacePath = (pathname: string, slug: string) =>
  pathname.startsWith(`/${slug}`) ? pathname.slice(slug.length + 1) || "/" : pathname;
