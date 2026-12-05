// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Board templates (Django: app/serializers/board.py BOARD_TEMPLATES). Shared so the server checks
// the template a board names and the web app lists them, from one copy.

export type TBoardField = {
  id: string;
  name: string;
  type: "text" | "number" | "date" | "select" | "checkbox";
  options?: string[];
};

export type TBoardTemplate = { name: string; description: string; fields: TBoardField[] };

const select = (id: string, name: string, options: string[]): TBoardField => ({ id, name, type: "select", options });

export const BOARD_TEMPLATES: Record<string, TBoardTemplate> = {
  lean_canvas: {
    name: "Lean canvas",
    description: "Test the problem, proposed solution and business assumptions.",
    fields: [
      select("section", "Section", [
        "Problem",
        "Customer segments",
        "Unique value proposition",
        "Solution",
        "Channels",
        "Revenue streams",
        "Cost structure",
        "Key metrics",
        "Unfair advantage",
      ]),
      { id: "validated", name: "Validated", type: "checkbox" },
    ],
  },
  kanban: {
    name: "Task board",
    description: "Review cards by status, priority and due date.",
    fields: [
      select("status", "Status", ["Inbox", "In progress", "Done"]),
      select("priority", "Priority", ["Low", "Medium", "High"]),
      { id: "due_date", name: "Due date", type: "date" },
    ],
  },
  retrospective: {
    name: "Retrospective",
    description: "Capture observations and turn the next improvement into a work item.",
    fields: [
      select("category", "Category", ["What worked", "What was difficult", "Try next"]),
      { id: "owner", name: "Owner", type: "text" },
      { id: "review_date", name: "Review date", type: "date" },
    ],
  },
  decisions: {
    name: "Decision log",
    description: "Record what was decided, why, and who owns it, so nobody has to ask again.",
    fields: [
      select("status", "Status", ["Proposed", "Decided", "Revisited"]),
      select("impact", "Impact", ["Low", "Medium", "High"]),
      { id: "owner", name: "Owner", type: "text" },
      { id: "decided_on", name: "Decided on", type: "date" },
    ],
  },
  risk: {
    name: "Risk register",
    description: "Assess risks and link mitigation work to delivery.",
    fields: [
      select("status", "Status", ["Identified", "Mitigating", "Closed"]),
      select("likelihood", "Likelihood", ["Low", "Medium", "High"]),
      select("impact", "Impact", ["Low", "Medium", "High"]),
      { id: "owner", name: "Owner", type: "text" },
      { id: "review_date", name: "Review date", type: "date" },
    ],
  },
  swot: {
    name: "SWOT analysis",
    description: "Review strengths, weaknesses, opportunities and threats together.",
    fields: [select("quadrant", "Quadrant", ["Strengths", "Weaknesses", "Opportunities", "Threats"])],
  },
  business_model: {
    name: "Business model canvas",
    description: "Organize the assumptions behind your product or service.",
    fields: [
      select("section", "Section", [
        "Customer segments",
        "Value proposition",
        "Channels",
        "Customer relationships",
        "Revenue streams",
        "Key activities",
        "Key resources",
        "Key partners",
        "Cost structure",
      ]),
      { id: "validated", name: "Validated", type: "checkbox" },
    ],
  },
  meeting: {
    name: "Meeting board",
    description: "Track agenda topics, decisions and action items.",
    fields: [
      select("category", "Category", ["Agenda", "Decision", "Action item", "Open question"]),
      { id: "owner", name: "Owner", type: "text" },
      { id: "due_date", name: "Due date", type: "date" },
    ],
  },
};
