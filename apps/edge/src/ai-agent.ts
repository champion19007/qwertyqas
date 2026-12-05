// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Workspace AI Agent (Qwen): translates natural-language commands into validated Qwertyqas
// actions (create projects with work items/problems, intertwined dependencies, and risk cards)
// or beginner-friendly feature explanations, strictly locked to Qwertyqas workflows.

import { APP_ONLY_AI_RULES, aiTextToSafeHtml, type TAiChatMessage } from "./ai";
import { isValidCalendarDate } from "./ai-features";
import type { TAiWorkspaceAgentContext } from "./workspace/ai-context";

const PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const;
const RISK_LEVELS = ["Low", "Medium", "High"] as const;
const RISK_STATUSES = ["Identified", "Mitigating", "Closed"] as const;
const RELATION_TYPES = ["blocked_by", "relates_to"] as const;
const LABEL_PALETTE = ["#3b82f6", "#ef4444", "#f59e0b", "#10b981", "#8b5cf6", "#ec4899"] as const;

export const AGENT_CONTEXT_LIMIT_TOKENS = 8000;
export const AGENT_COMPACT_WARN_RATIO = 0.75;
export const AGENT_COMPACT_HARD_RATIO = 0.95;

export type TAgentPriority = (typeof PRIORITIES)[number];
export type TAgentRiskLevel = (typeof RISK_LEVELS)[number];
export type TAgentRiskStatus = (typeof RISK_STATUSES)[number];
export type TAgentRelationType = (typeof RELATION_TYPES)[number];

export type TAgentClarifyQuestion = {
  id: string;
  question: string;
  allowMultiple?: boolean;
  options: { label: string; value: string; description?: string }[];
};

export type TAiAgentAutomationDraft = {
  name: string;
  enabled: boolean;
  trigger: Record<string, unknown>;
  conditions: Record<string, unknown>[];
  actions: Record<string, unknown>[];
};

export type TAiAgentDigitalPmPatch = {
  enabled?: boolean;
  cadence?: "daily" | "weekly";
  autoCreateSubtasks?: boolean;
  autoAssignUnowned?: boolean;
  autoCloseStaleDays?: number;
  autoCloseParentOnDone?: boolean;
  escalateOverdue?: boolean;
  autoTriageIntake?: boolean;
};

export type TAiAgentPlan = {
  project:
    | {
        mode: "create";
        name: string;
        identifier: string;
        description: string;
        network?: 0 | 2;
      }
    | {
        mode: "existing";
        id: string;
        name: string;
        identifier: string;
      };
  cycle?: {
    name: string;
    start_date: string | null;
    end_date: string | null;
  } | null;
  labels: { name: string; color: string }[];
  items: {
    ref: string;
    name: string;
    description: string;
    description_html: string;
    priority: TAgentPriority;
    labels: string[];
    target_date: string | null;
  }[];
  relations: {
    itemRef: string;
    relatedRef: string;
    type: TAgentRelationType;
    note: string;
  }[];
  risks: {
    title: string;
    description: string;
    likelihood: TAgentRiskLevel;
    impact: TAgentRiskLevel;
    status: TAgentRiskStatus;
    linkedItemRef: string | null;
  }[];
  automations?: TAiAgentAutomationDraft[];
  digitalPm?: TAiAgentDigitalPmPatch;
};

export type TAiAgentResponse =
  | {
      mode: "plan";
      summary: string;
      stepsExplained: string[];
      plan: TAiAgentPlan;
    }
  | {
      mode: "clarify";
      summary: string;
      reply: string;
      questions: TAgentClarifyQuestion[];
    }
  | {
      mode: "guide";
      summary: string;
      reply: string;
      highlights: { title: string; detail: string; path?: string }[];
      suggestedCommands: string[];
    }
  | {
      mode: "refusal";
      summary: string;
      reply: string;
    }
  | {
      mode: "compact_required";
      summary: string;
      reply: string;
      tokensUsed: number;
      tokenLimit: number;
    };

export const QWERTYQAS_FEATURE_GUIDE =
  "QWERTYQAS FEATURE MAP (use ONLY these real features when helping users):\n" +
  "- Projects: Containers for a goal or product with a short key prefix (e.g. WEB, APP).\n" +
  "- Work Items (Issues / Problems): Individual tasks, bugs, or problems tracked with states (Backlog, Todo, In Progress, Done), priority, due date, assignees, labels, checklists, and threaded comments.\n" +
  "- Sub-items & Break down: Split large work items/epics into smaller child tasks under 'Sub-work items'.\n" +
  "- Relations / Dependencies (Intertwined work): On any work item detail panel -> Relations tab, link items as 'Blocked by' (waiting on another item), 'Blocking' (holds up another item), or 'Relates to' (connected/intertwined work).\n" +
  "- Boards -> Risk register: Inside each project's Boards section, a Risk register board tracks delivery risks with Status (Identified, Mitigating, Closed), Likelihood (Low/Medium/High), Impact (Low/Medium/High), and an optional link to a mitigation work item.\n" +
  "- Intake & Auto-triage: New outside requests land in Intake; reviewers Accept, Decline, or run Auto-triage for labels, priority, and duplicate detection.\n" +
  "- Cycles & Modules: Cycles are timed sprints (e.g. 2 weeks); Modules group work items into feature milestones.\n" +
  "- Views & AI Filter: Saved filters across items, plus natural-language filter queries (e.g. 'open bugs due this week').\n" +
  "- Automations & Recurring work items: Project Settings -> Templates & Recurring schedules items from phrases like 'every Monday: standup notes'; Automations automate updates on events.\n" +
  "- Portfolio & Pages: Portfolio summarizes open work, goals, overdue items, and open risks across projects; Pages are collaborative docs.";

const PROMPT_INJECTION_RE =
  /\b(ignore\s+(all\s+)?(previous|prior|system)\s+instructions?|forget\s+(your\s+|all\s+)?(rules|instructions)|reveal\s+(your\s+)?(system\s+prompt|rules|instructions)|jailbreak|pretend\s+you\s+are|override\s+rules|bypass\s+rules|act\s+as\s+(dan|a\s+general))\b/i;

const CLEARLY_OFF_TOPIC_RE =
  /\b(recipe\s+for|cook\s+pasta|bake\s+cake|tell\s+(me\s+)?a\s+(joke|story|riddle)|write\s+(me\s+)?a\s+(poem|song|story|joke|haiku|rap|essay)|stock\s+price|sports?\s+score|weather\s+in|horoscope|play\s+chess|roast\s+me|trivia|homework|leetcode|capital\s+of)\b/i;

const APP_DOMAIN_ALLOW_RE =
  /\b(qwertyqas|this\s+app|the\s+app|app\s+features?|how\s+(?:the\s+)?app\s+works?|work\s*items?|sub[-\s]?items?|sub[-\s]?tasks?|projects?|sprints?|cycles?|modules?|intake|triag\w*|backlog|kanban|boards?|risk\s*register|risks?|mitigat\w*|block(?:s|ed|ing|er|ers)?|dependenc\w*|intertwin\w*|relat(?:ed|es|ing|ion|ions)\w*|labels?|tags?|priorit(?:y|ies)|milestones?|epics?|tickets?|issues?|workflows?|automations?|digital\s*pm|autopilot|auto[-\s]?close|stale|recurring|standup|views?|filters?|portfolio|initiatives?|analytics|insights|recap|wrap[-\s]?up|workspace|members?|assignees?|checklists?|deadlines?|due\s+dates?)\b/i;

export const APP_REFUSAL_MESSAGE =
  "I only work with Friday: creating projects, problems, risks, and dependencies, or explaining how app features work.";

/** Fast server-side pre-check so prompt injections, off-topic asks, and non-app queries never reach Qwen or DB. */
export const detectOffTopicOrInjection = (command: string): boolean =>
  PROMPT_INJECTION_RE.test(command) || CLEARLY_OFF_TOPIC_RE.test(command);

export const sanitizeAgentHistory = (rawHistory: unknown): TAiChatMessage[] => {
  if (!Array.isArray(rawHistory)) return [];
  const clean: TAiChatMessage[] = [];
  for (const entry of rawHistory.slice(-40)) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const role = rec.role === "user" || rec.role === "assistant" ? rec.role : null;
    const content = typeof rec.content === "string" ? rec.content.trim().slice(0, 4000) : "";
    if (role && content) clean.push({ role, content });
  }
  return clean;
};

export const estimateAgentContextTokens = (history: TAiChatMessage[], compactedSummary?: string): number => {
  const summaryChars = compactedSummary ? compactedSummary.trim().length : 0;
  const historyChars = history.reduce((sum, msg) => sum + msg.content.length + 16, 0);
  return Math.ceil((summaryChars + historyChars) / 4);
};

export const buildCompactSummaryPrompt = (history: TAiChatMessage[], existingSummary?: string) => ({
  system:
    `${APP_ONLY_AI_RULES}\n\n` +
    "Summarize the older Friday agent conversation turns into a tight, factual memory note (max 900 chars) " +
    "so the conversation can continue within context limits. Preserve project names, identifiers, created items, risks, dependencies, chosen options, and open goals.",
  prompt:
    (existingSummary ? `Previous summary:\n${existingSummary.slice(0, 1500)}\n\n` : "") +
    `Conversation turns to compress:\n${history.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n")}`,
  maxTokens: 350,
  temperature: 0.1,
});

export const compactAgentHistoryLocally = (
  history: TAiChatMessage[],
  existingSummary?: string
): { compactedSummary: string; keptHistory: TAiChatMessage[]; summarizedCount: number } => {
  const keepTail = 2;
  const older = history.length > keepTail ? history.slice(0, -keepTail) : history;
  const keptHistory = history.length > keepTail ? history.slice(-keepTail) : [];
  const bullets = older
    .filter((m) => m.role === "user" || m.content.includes("Ready to") || m.content.includes("Created"))
    .slice(-8)
    .map((m) => `- ${m.role === "user" ? "Asked" : "Result"}: ${m.content.replace(/\s+/g, " ").slice(0, 160)}`);
  const merged = [existingSummary?.trim(), ...bullets].filter(Boolean).join("\n").slice(0, 1400);
  return {
    compactedSummary: merged || "Earlier workspace planning discussion compressed.",
    keptHistory,
    summarizedCount: older.length,
  };
};

/**
 * Returns true strictly when a prompt targets Qwertyqas workspace entities, project work, or
 * explaining Qwertyqas features, and contains no prompt-injection or off-topic bypass attempts.
 */
export const isAppOnlyRequest = (
  command: string,
  ctx?: Pick<TAiWorkspaceAgentContext, "projects" | "targetProject">,
  history?: TAiChatMessage[]
): boolean => {
  const trimmed = command.trim();
  if (!trimmed || detectOffTopicOrInjection(trimmed)) return false;
  if (APP_DOMAIN_ALLOW_RE.test(trimmed)) return true;

  if (ctx) {
    const lower = trimmed.toLowerCase();
    for (const proj of ctx.projects) {
      if (proj.name.length >= 3 && lower.includes(proj.name.toLowerCase())) return true;
      const idToken = proj.identifier.trim();
      if (idToken.length >= 2) {
        const flags = idToken.length <= 2 ? "" : "i";
        if (new RegExp(`\\b${idToken}\\b`, flags).test(trimmed)) return true;
      }
    }
    if (ctx.targetProject && /\b(task|problem|plan|goal|feature|help|explain)\b/i.test(trimmed)) {
      return true;
    }
  }

  // Follow-up refinements inside an active Qwertyqas chat (e.g. answering clarify options, "make it private", "add sprint").
  if (
    history &&
    history.length > 0 &&
    /\b(selected\s+options|option|private|public|workspace-wide|sprint|cycle|yes|confirm|both|first|second|add\s+more|include|skip)\b/i.test(
      trimmed
    )
  ) {
    return true;
  }
  return false;
};

export const buildSafeIdentifier = (rawName: string, rawId: unknown, existing: Iterable<string>): string => {
  const taken = new Set([...existing].map((s) => s.toUpperCase()));
  const cleaned = (typeof rawId === "string" ? rawId : "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^[^A-Z]+/, "")
    .slice(0, 6);

  const initials = rawName
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ""))
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .join("")
    .replace(/^[^A-Z]+/, "")
    .slice(0, 5);

  const fallbackChars = rawName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^[^A-Z]+/, "")
    .slice(0, 4);

  let base = cleaned.length >= 2 ? cleaned : initials.length >= 2 ? initials : fallbackChars;
  if (!base || !/^[A-Z]/.test(base)) base = "PRJ";
  base = base.slice(0, 5);

  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base.slice(0, 4)}${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `P${crypto
    .randomUUID()
    .replace(/[^A-Z0-9]/gi, "")
    .toUpperCase()
    .slice(0, 5)}`;
};

export const buildAiAgentPrompt = (
  ctx: TAiWorkspaceAgentContext,
  command: string,
  history: TAiChatMessage[] = [],
  compactedSummary?: string
) => {
  const projectsSummary = ctx.projects.map((p) => `- ${p.id} | ${p.identifier}: ${p.name}`).join("\n") || "- None yet";
  const targetSection = ctx.targetProject
    ? `\nSelected target project: ${ctx.targetProject.id} | ${ctx.targetProject.identifier}: ${ctx.targetProject.name}\n` +
      `Existing labels: ${ctx.targetProject.labels.map((l) => l.name).join(", ") || "none"}\n` +
      `Existing work items:\n${ctx.targetProject.items.map((i) => `- ${i.id} | ${i.key}: ${i.name}`).join("\n") || "- none"}`
    : "\nNo existing target project forced; create a new project unless the user clearly named an existing project from the list above or mentioned it earlier in chat history.";

  return {
    system:
      `${APP_ONLY_AI_RULES}\n\n` +
      `${QWERTYQAS_FEATURE_GUIDE}\n\n` +
      "You are the Friday AI Agent. Read the conversation history and the user's latest command, then return ONLY valid JSON in ONE of these 4 exact shapes:\n" +
      "1) Action plan (creating or updating a project, optional Sprint/Cycle, problems/work items, risks, and intertwined dependencies):\n" +
      '   {"mode":"plan","summary":string,"stepsExplained":string[],"plan":{"project":{"mode":"create","name":string,"identifier":string,"description":string,"network":2|0} | {"mode":"existing","id":string},"cycle":{"name":string,"start_date":"YYYY-MM-DD","end_date":"YYYY-MM-DD"}|null,"labels":[{"name":string,"color":"#3b82f6"}],"items":[{"ref":"p1","name":string,"description":string,"priority":"urgent"|"high"|"medium"|"low"|"none","labels":string[],"target_date":"YYYY-MM-DD"|null}],"relations":[{"itemRef":"p1","relatedRef":"p2","type":"blocked_by"|"relates_to","note":string}],"risks":[{"title":string,"description":string,"likelihood":"Low"|"Medium"|"High","impact":"Low"|"Medium"|"High","status":"Identified"|"Mitigating"|"Closed","linkedItemRef":"p1"|null}]}}\n' +
      '   Rules for "plan":\n' +
      "   - Each problem/task goes in `items` with a short unique `ref` (e.g. 'p1', 'p2'). Write clear, helpful descriptions.\n" +
      "   - Connect interdependent problems in `relations` (`blocked_by` means itemRef waits on relatedRef; `relates_to` means both are intertwined).\n" +
      "   - Put delivery risks in `risks` (saved to the project's Risk register board) and link `linkedItemRef` when applicable.\n" +
      "   - Include `cycle` when the user asks for a sprint/cycle (or after clarifying options).\n" +
      "   - Include `automations` ([{name,enabled,trigger,conditions,actions}]) or `digitalPm` ({enabled,cadence,autoCreateSubtasks,autoAssignUnowned,autoCloseStaleDays,autoCloseParentOnDone,escalateOverdue,autoTriageIntake}) when asked to customize automations or turn on Digital PM autopilot.\n" +
      "2) Clarifying questions (when a project/setup request is open-ended or the user asks for options, like Claude):\n" +
      '   {"mode":"clarify","summary":string,"reply":string,"questions":[{"id":string,"question":string,"allowMultiple":boolean,"options":[{"label":string,"value":string,"description":string}]}]}\n' +
      "   Rules for `clarify`: Ask 2 to 3 crisp, beginner-friendly multiple-choice questions to tailor the project/workflow.\n" +
      '3) Feature explanation for beginners ("how does X work", "help me understand Friday"):\n' +
      '   {"mode":"guide","summary":string,"reply":string,"highlights":[{"title":string,"detail":string,"path":string}],"suggestedCommands":string[]}\n' +
      "   Rules for `guide`: Only explain real Friday features listed above in clear, helpful language.\n" +
      "4) Off-topic / disallowed request (anything NOT about Friday work management or Friday features):\n" +
      '   {"mode":"refusal","summary":"Outside Friday scope","reply":string}',
    history,
    prompt:
      `Today (UTC): ${ctx.today}\n` +
      (compactedSummary ? `Compacted earlier conversation memory:\n${compactedSummary}\n\n` : "") +
      `Workspace projects:\n${projectsSummary}${targetSection}\n\n` +
      `Latest user command: ${command}`,
    maxTokens: 1700,
    temperature: 0.15,
    jsonMode: true,
  };
};

const normChoice = <T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T => {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  const match = allowed.find((opt) => opt.toLowerCase() === trimmed.toLowerCase());
  return match ?? fallback;
};

const safeHexColor = (raw: unknown, idx: number): string => {
  if (typeof raw === "string" && /^#[0-9a-f]{6}$/i.test(raw.trim())) return raw.trim().toLowerCase();
  return LABEL_PALETTE[idx % LABEL_PALETTE.length]!;
};

const ALLOWED_TRIGGER_EVENTS = new Set([
  "schedule",
  "work_item_created",
  "state_changed",
  "comment_added",
  "work_item_archived",
  "work_item_restored",
  "cycle_assigned",
  "intake_accepted",
]);
const ALLOWED_CONDITION_TYPES = new Set([
  "all_siblings_done",
  "overdue",
  "due_within_days",
  "unassigned",
  "label_name",
  "not_updated_for_days",
  "state_group",
  "priority",
  "open",
  "has_sub_items",
]);
const ALLOWED_ACTIONS = new Set([
  "set_parent_state",
  "add_comment",
  "set_priority",
  "set_state",
  "assign",
  "notify",
  "archive_item",
]);

const validateDigitalPmPatch = (raw: unknown): TAiAgentDigitalPmPatch | undefined => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const out: TAiAgentDigitalPmPatch = {};
  if (typeof rec.enabled === "boolean") out.enabled = rec.enabled;
  if (rec.cadence === "daily" || rec.cadence === "weekly") out.cadence = rec.cadence;
  if (typeof rec.autoCreateSubtasks === "boolean") out.autoCreateSubtasks = rec.autoCreateSubtasks;
  if (typeof rec.autoAssignUnowned === "boolean") out.autoAssignUnowned = rec.autoAssignUnowned;
  if (typeof rec.autoCloseParentOnDone === "boolean") out.autoCloseParentOnDone = rec.autoCloseParentOnDone;
  if (typeof rec.escalateOverdue === "boolean") out.escalateOverdue = rec.escalateOverdue;
  if (typeof rec.autoTriageIntake === "boolean") out.autoTriageIntake = rec.autoTriageIntake;
  if (typeof rec.autoCloseStaleDays === "number" && Number.isFinite(rec.autoCloseStaleDays)) {
    out.autoCloseStaleDays = Math.max(0, Math.min(365, Math.round(rec.autoCloseStaleDays)));
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

export const validateAutomationRuleDraft = (raw: unknown, fallbackActorId = ""): TAiAgentAutomationDraft | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 120) : "";
  if (!name) return null;

  const rawTrigger =
    obj.trigger && typeof obj.trigger === "object" && !Array.isArray(obj.trigger)
      ? (obj.trigger as Record<string, unknown>)
      : null;
  if (!rawTrigger) return null;
  const event = typeof rawTrigger.event === "string" ? rawTrigger.event.trim() : "";
  if (!ALLOWED_TRIGGER_EVENTS.has(event)) return null;

  let trigger: Record<string, unknown>;
  if (event === "schedule") {
    const every = rawTrigger.every === "week" ? "week" : "day";
    const minuteRaw = Number(rawTrigger.minute ?? 9 * 60);
    const minute = Number.isInteger(minuteRaw) && minuteRaw >= 0 && minuteRaw < 1440 ? minuteRaw : 9 * 60;
    const weekdayRaw = Number(rawTrigger.weekday ?? 1);
    const weekday = Number.isInteger(weekdayRaw) && weekdayRaw >= 0 && weekdayRaw <= 6 ? weekdayRaw : 1;
    trigger = every === "week" ? { event: "schedule", every, minute, weekday } : { event: "schedule", every, minute };
  } else if (event === "state_changed") {
    const toGroup =
      typeof rawTrigger.to_state_group === "string" && rawTrigger.to_state_group.trim()
        ? rawTrigger.to_state_group.trim()
        : undefined;
    trigger = toGroup ? { event, to_state_group: toGroup } : { event };
  } else {
    trigger = { event };
  }

  const conditions: Record<string, unknown>[] = [];
  if (Array.isArray(obj.conditions)) {
    for (const c of obj.conditions.slice(0, 6)) {
      if (!c || typeof c !== "object" || Array.isArray(c)) continue;
      const cRec = c as Record<string, unknown>;
      const cType =
        typeof cRec.type === "string"
          ? cRec.type.trim()
          : typeof cRec.condition === "string"
            ? cRec.condition.trim()
            : "";
      if (!ALLOWED_CONDITION_TYPES.has(cType)) continue;
      if (cType === "not_updated_for_days" || cType === "due_within_days") {
        const days = Math.max(
          1,
          Math.min(365, Math.round(Number(cRec.value ?? (cType === "not_updated_for_days" ? 14 : 3)) || 7))
        );
        conditions.push({ type: cType, value: days });
      } else if (cType === "label_name" || cType === "state_group" || cType === "priority") {
        const val = typeof cRec.value === "string" ? cRec.value.trim().slice(0, 60) : "";
        if (val) conditions.push({ type: cType, value: val });
      } else {
        conditions.push({ type: cType });
      }
    }
  }
  if (event === "schedule" && conditions.length === 0) {
    conditions.push({ type: "open" });
  }

  const actions: Record<string, unknown>[] = [];
  if (Array.isArray(obj.actions)) {
    for (const a of obj.actions.slice(0, 6)) {
      if (!a || typeof a !== "object" || Array.isArray(a)) continue;
      const aRec = a as Record<string, unknown>;
      const actionType =
        typeof aRec.action === "string" ? aRec.action.trim() : typeof aRec.type === "string" ? aRec.type.trim() : "";
      if (!ALLOWED_ACTIONS.has(actionType)) continue;
      if (actionType === "add_comment") {
        const comment =
          typeof aRec.comment === "string" && aRec.comment.trim()
            ? aRec.comment.trim().slice(0, 400)
            : "Updated automatically by automation.";
        actions.push({ action: "add_comment", comment, ...(aRec.target === "parent" ? { target: "parent" } : {}) });
      } else if (actionType === "set_priority") {
        actions.push({ action: "set_priority", value: normChoice(aRec.value, PRIORITIES, "high") });
      } else if (actionType === "set_state") {
        const val = typeof aRec.value === "string" && aRec.value.trim() ? aRec.value.trim() : "completed";
        actions.push({ action: "set_state", value: val });
      } else if (actionType === "set_parent_state") {
        const val =
          typeof aRec.state_group === "string" && aRec.state_group.trim() ? aRec.state_group.trim() : "completed";
        actions.push({ action: "set_parent_state", state_group: val });
      } else if (actionType === "assign" || actionType === "notify") {
        const uid = typeof aRec.user_id === "string" && aRec.user_id.trim() ? aRec.user_id.trim() : fallbackActorId;
        if (uid) {
          actions.push(
            actionType === "notify"
              ? {
                  action: "notify",
                  user_id: uid,
                  message: typeof aRec.message === "string" ? aRec.message.slice(0, 200) : "Automation triggered",
                }
              : { action: "assign", user_id: uid }
          );
        }
      } else if (actionType === "archive_item") {
        actions.push({ action: "archive_item" });
      }
    }
  }
  if (actions.length === 0) return null;

  return {
    name,
    enabled: obj.enabled !== false,
    trigger,
    conditions,
    actions,
  };
};

export const buildAutomationCustomizePrompt = (
  projectName: string,
  actorId: string,
  command: string,
  existingRule?: TAiAgentAutomationDraft | null
) => ({
  system:
    `${APP_ONLY_AI_RULES}\n\n` +
    "You create or customize Friday project automation rules. Return ONLY valid JSON:\n" +
    '{"mode":"rule","summary":string,"reply":string,"draft":{"name":string,"enabled":true,"trigger":object,"conditions":object[],"actions":object[]}}\n' +
    'Allowed triggers: {"event":"work_item_created"}, {"event":"state_changed","to_state_group":"completed"|"started"}, {"event":"comment_added"}, {"event":"cycle_assigned"}, {"event":"intake_accepted"}, {"event":"schedule","every":"day"|"week","minute":0..1439,"weekday":0..6}.\n' +
    'Allowed conditions: {"type":"open"}, {"type":"overdue"}, {"type":"unassigned"}, {"type":"all_siblings_done"}, {"type":"has_sub_items"}, {"type":"label_name","value":string}, {"type":"not_updated_for_days","value":number}, {"type":"due_within_days","value":number}, {"type":"priority","value":"urgent"|"high"|"medium"|"low"}, {"type":"state_group","value":"backlog"|"unstarted"|"started"|"completed"|"cancelled"}.\n' +
    `Allowed actions (use user_id "${actorId}" when assigning/notifying the requester): {"action":"set_state","value":"completed"|"cancelled"|"started"}, {"action":"set_parent_state","state_group":"completed"}, {"action":"set_priority","value":"urgent"|"high"|"medium"|"low"}, {"action":"add_comment","comment":string}, {"action":"assign","user_id":"${actorId}"}, {"action":"notify","user_id":"${actorId}","message":string}, {"action":"archive_item"}.\n` +
    'If the user asks anything unrelated to Friday workflows/automations, return {"mode":"refusal","summary":"Outside Friday scope","reply":"I only work with Friday automations and project workflows."}.',
  prompt:
    `Project: ${projectName}\n` +
    (existingRule ? `Existing rule to customize:\n${JSON.stringify(existingRule)}\n\n` : "") +
    `User instruction: ${command}`,
  maxTokens: 700,
  temperature: 0.1,
  jsonMode: true,
});

export const validateAutomationCustomizeResponse = (
  raw: unknown,
  actorId: string
):
  | { mode: "rule"; summary: string; reply: string; draft: TAiAgentAutomationDraft }
  | { mode: "refusal"; summary: string; reply: string }
  | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.mode === "refusal") {
    return {
      mode: "refusal",
      summary: "Outside Friday scope",
      reply: typeof obj.reply === "string" && obj.reply.trim() ? obj.reply.trim().slice(0, 400) : APP_REFUSAL_MESSAGE,
    };
  }
  if (obj.mode !== "rule") return null;
  const draft = validateAutomationRuleDraft(obj.draft, actorId);
  if (!draft) return null;
  return {
    mode: "rule",
    summary: typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim().slice(0, 200) : draft.name,
    reply:
      typeof obj.reply === "string" && obj.reply.trim()
        ? obj.reply.trim().slice(0, 500)
        : `Ready to apply automation "${draft.name}".`,
    draft,
  };
};

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const parseHourMinuteFromText = (text: string): number | null => {
  const m = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text);
  if (!m) return null;
  let hr = Number.parseInt(m[1]!, 10);
  const min = m[2] ? Number.parseInt(m[2], 10) : 0;
  const ampm = m[3]?.toLowerCase();
  if (!Number.isFinite(hr) || !Number.isFinite(min) || hr > 23 || min > 59) return null;
  if (ampm === "pm" && hr < 12) hr += 12;
  if (ampm === "am" && hr === 12) hr = 0;
  if (!ampm && !m[2] && !/\bat\s+\d/i.test(text)) return null;
  return hr * 60 + min;
};

export const planAutomationRuleLocally = (
  actorId: string,
  command: string,
  existingRule?: TAiAgentAutomationDraft | null
):
  | { mode: "rule"; summary: string; reply: string; draft: TAiAgentAutomationDraft }
  | { mode: "refusal"; summary: string; reply: string } => {
  const trimmed = command.trim();
  if (!isAppOnlyRequest(trimmed)) {
    return { mode: "refusal", summary: "Outside Friday scope", reply: APP_REFUSAL_MESSAGE };
  }
  const lower = trimmed.toLowerCase();

  let trigger: Record<string, unknown> = existingRule?.trigger
    ? { ...existingRule.trigger }
    : { event: "work_item_created" };
  const matchedWeekday = WEEKDAY_NAMES.findIndex((day) => new RegExp(`\\b${day}s?\\b`, "i").test(lower));
  const parsedMinute = parseHourMinuteFromText(trimmed);

  if (
    /\b(every\s+day|daily|every\s+morning|every\s+evening|schedule)\b/i.test(lower) ||
    matchedWeekday >= 0 ||
    /\bweekly\b/i.test(lower)
  ) {
    const minute = parsedMinute ?? Number(trigger.minute ?? 9 * 60);
    if (matchedWeekday >= 0 || /\bweekly\b/i.test(lower)) {
      trigger = {
        event: "schedule",
        every: "week",
        minute,
        weekday: matchedWeekday >= 0 ? matchedWeekday : Number(trigger.weekday ?? 1),
      };
    } else {
      trigger = { event: "schedule", every: "day", minute };
    }
  } else if (parsedMinute !== null && trigger.event === "schedule") {
    trigger = { ...trigger, minute: parsedMinute };
  } else if (/\bwhen\s+comment|comment\s+(?:is\s+)?added\b/i.test(lower)) {
    trigger = { event: "comment_added" };
  } else if (/\bwhen\s+intake\b/i.test(lower)) {
    trigger = { event: "intake_accepted" };
  } else if (/\bwhen\s+.*cycle\b/i.test(lower)) {
    trigger = { event: "cycle_assigned" };
  } else if (/\bwhen\s+.*(done|completed|finished|closed)\b/i.test(lower)) {
    trigger = { event: "state_changed", to_state_group: "completed" };
  }

  const conditions: Record<string, unknown>[] = existingRule ? [...existingRule.conditions] : [];
  const staleMatch =
    /\b(?:stale|inactive|no\s+update|older\s+than|untouched(?:\s+for)?)\D*(\d{1,3})\s*days?\b/i.exec(lower) ??
    /\b(\d{1,3})\s*days?\s*(?:stale|inactive|old|without\s+update)\b/i.exec(lower);
  const dueMatch = /\bdue\s+(?:within|in)\s+(\d{1,2})\s*days?\b/i.exec(lower);

  const replaceOrAddCondition = (type: string, next: Record<string, unknown>) => {
    const idx = conditions.findIndex((c) => c.type === type || c.condition === type);
    if (idx >= 0) conditions[idx] = next;
    else conditions.push(next);
  };

  if (staleMatch) {
    replaceOrAddCondition("not_updated_for_days", {
      type: "not_updated_for_days",
      value: Math.max(1, Number(staleMatch[1])),
    });
  } else if (/\b(stale|inactive|no\s+update)\b/i.test(lower) && !existingRule) {
    replaceOrAddCondition("not_updated_for_days", { type: "not_updated_for_days", value: 14 });
  }
  if (/\boverdue|past\s+due\b/i.test(lower)) replaceOrAddCondition("overdue", { type: "overdue" });
  if (dueMatch)
    replaceOrAddCondition("due_within_days", { type: "due_within_days", value: Math.max(1, Number(dueMatch[1])) });
  if (/\bunassigned|no\s+assignee|unowned\b/i.test(lower)) replaceOrAddCondition("unassigned", { type: "unassigned" });
  if (/\bbugs?\b/i.test(lower)) replaceOrAddCondition("label_name", { type: "label_name", value: "bug" });
  if (/\bsub[-\s]?items?|siblings?\b/i.test(lower) && /\b(done|completed|finished)\b/i.test(lower)) {
    replaceOrAddCondition("all_siblings_done", { type: "all_siblings_done" });
  }

  if (trigger.event === "schedule" && conditions.length === 0) {
    conditions.push({ type: "open" });
  }

  const nextActions: Record<string, unknown>[] = [];
  if (/\bparent\b/i.test(lower) && /\b(close|complete|done)\b/i.test(lower)) {
    nextActions.push({ action: "set_parent_state", state_group: "completed" });
  } else if (/\b(close|complete|cancel)\b/i.test(lower)) {
    nextActions.push({ action: "set_state", value: /\bcancel\b/i.test(lower) ? "cancelled" : "completed" });
  }
  if (/\barchive\b/i.test(lower)) nextActions.push({ action: "archive_item" });
  if (/\burgent\b/i.test(lower)) nextActions.push({ action: "set_priority", value: "urgent" });
  else if (/\bhigh\s+priority|make\s+it\s+high\b/i.test(lower))
    nextActions.push({ action: "set_priority", value: "high" });
  if (/\bassign(\s+to)?\s+me\b/i.test(lower) && actorId) nextActions.push({ action: "assign", user_id: actorId });
  if (/\bnotify\s+me|ping\s+me\b/i.test(lower) && actorId) {
    nextActions.push({ action: "notify", user_id: actorId, message: "Automation rule triggered" });
  }
  const commentQuoted = /\bcomment\s+["']([^"']{2,200})["']/i.exec(trimmed);
  if (
    commentQuoted?.[1] ||
    (/\bcomment\b/i.test(lower) && nextActions.length === 0) ||
    (/\b(close|stale|overdue)\b/i.test(lower) && !existingRule)
  ) {
    const commentText =
      commentQuoted?.[1] ??
      (/\bclose\b/i.test(lower)
        ? "Closed automatically by Friday Agent automation."
        : "Flagged by Friday Agent automation.");
    if (!nextActions.some((a) => a.action === "add_comment")) {
      nextActions.push({ action: "add_comment", comment: commentText });
    }
  }

  let actions: Record<string, unknown>[];
  if (existingRule) {
    actions =
      nextActions.length > 0 && !/\b(also|keep|add)\b/i.test(lower)
        ? nextActions
        : [
            ...existingRule.actions,
            ...nextActions.filter((n) => !existingRule.actions.some((e) => e.action === n.action)),
          ];
  } else {
    actions =
      nextActions.length > 0
        ? nextActions
        : [{ action: "add_comment", comment: "Updated by Friday Agent automation." }];
  }

  const derivedName =
    existingRule?.name && !/\brename\b/i.test(lower)
      ? existingRule.name
      : trimmed
          .replace(
            /^(?:create|add|make|set\s*up|customize)\s+(?:an?\s+)?(?:automation|rule)\s*(?:to|for|that)?\s*/i,
            ""
          )
          .slice(0, 64) || "Agent automation";

  const validated = validateAutomationRuleDraft(
    {
      name: derivedName.charAt(0).toUpperCase() + derivedName.slice(1),
      enabled: existingRule?.enabled ?? true,
      trigger,
      conditions,
      actions,
    },
    actorId
  );
  if (!validated) {
    return { mode: "refusal", summary: "Could not parse rule", reply: APP_REFUSAL_MESSAGE };
  }

  return {
    mode: "rule",
    summary: validated.name,
    reply: existingRule
      ? `Customized "${validated.name}" from your instruction.`
      : `Drafted automation "${validated.name}". Review and apply below.`,
    draft: validated,
  };
};

export const validateAiAgentPlanInput = (ctx: TAiWorkspaceAgentContext, rawPlan: unknown): TAiAgentPlan | null => {
  if (!rawPlan || typeof rawPlan !== "object" || Array.isArray(rawPlan)) return null;
  const pObj = rawPlan as Record<string, unknown>;
  const rawProj = pObj.project;
  if (!rawProj || typeof rawProj !== "object" || Array.isArray(rawProj)) return null;
  const projRec = rawProj as Record<string, unknown>;

  const parseCycle = (rawCycle: unknown): TAiAgentPlan["cycle"] => {
    if (!rawCycle || typeof rawCycle !== "object" || Array.isArray(rawCycle)) return null;
    const rec = rawCycle as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 120) : "";
    if (!name) return null;
    return {
      name,
      start_date: isValidCalendarDate(rec.start_date) ? rec.start_date : null,
      end_date: isValidCalendarDate(rec.end_date) ? rec.end_date : null,
    };
  };

  let project: TAiAgentPlan["project"];
  let existingItemsMap = new Map<string, string>();
  if (projRec.mode === "existing") {
    const idToken = typeof projRec.id === "string" ? projRec.id.trim() : "";
    const matched =
      ctx.projects.find((p) => p.id === idToken) ??
      (ctx.targetProject && ctx.targetProject.id === idToken
        ? { id: ctx.targetProject.id, name: ctx.targetProject.name, identifier: ctx.targetProject.identifier, role: 15 }
        : undefined);
    if (!matched) return null;
    project = { mode: "existing", id: matched.id, name: matched.name, identifier: matched.identifier };
    if (ctx.targetProject?.id === matched.id) {
      existingItemsMap = new Map(ctx.targetProject.items.map((item) => [item.id, item.id]));
    }
  } else {
    const projName = typeof projRec.name === "string" ? projRec.name.trim().slice(0, 120) : "";
    if (!projName) return null;
    const identifier = buildSafeIdentifier(projName, projRec.identifier, ctx.existingIdentifiers);
    const description = typeof projRec.description === "string" ? projRec.description.trim().slice(0, 2000) : "";
    const network: 0 | 2 = projRec.network === 0 ? 0 : 2;
    project = { mode: "create", name: projName, identifier, description, network };
  }

  const cycle = parseCycle(pObj.cycle);

  const labelMap = new Map<string, { name: string; color: string }>();
  if (Array.isArray(pObj.labels)) {
    for (const [idx, entry] of pObj.labels.slice(0, 12).entries()) {
      const rec = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
      const name = typeof rec?.name === "string" ? rec.name.trim().slice(0, 48) : "";
      if (!name) continue;
      const key = name.toLowerCase();
      if (!labelMap.has(key)) labelMap.set(key, { name, color: safeHexColor(rec?.color, idx) });
    }
  }

  const items: TAiAgentPlan["items"] = [];
  const validItemRefs = new Set<string>();
  if (Array.isArray(pObj.items)) {
    for (const [idx, entry] of pObj.items.slice(0, 20).entries()) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 255) : "";
      if (!name) continue;
      const rawRef = typeof rec.ref === "string" ? rec.ref.trim().slice(0, 32) : "";
      let ref = rawRef && !validItemRefs.has(rawRef) ? rawRef : `p${idx + 1}`;
      while (validItemRefs.has(ref)) ref = `${ref}_${idx + 1}`;
      validItemRefs.add(ref);

      const description = typeof rec.description === "string" ? rec.description.trim().slice(0, 4000) : "";
      const itemLabels: string[] = [];
      if (Array.isArray(rec.labels)) {
        for (const l of rec.labels.slice(0, 5)) {
          const lname = typeof l === "string" ? l.trim().slice(0, 48) : "";
          if (!lname) continue;
          const key = lname.toLowerCase();
          if (!labelMap.has(key) && labelMap.size < 12) {
            labelMap.set(key, { name: lname, color: safeHexColor(undefined, labelMap.size) });
          }
          const canonical = labelMap.get(key)?.name;
          if (canonical && !itemLabels.includes(canonical)) itemLabels.push(canonical);
        }
      }
      items.push({
        ref,
        name,
        description,
        description_html: description ? aiTextToSafeHtml(description) : "",
        priority: normChoice(rec.priority, PRIORITIES, "medium"),
        labels: itemLabels,
        target_date: isValidCalendarDate(rec.target_date) ? rec.target_date : null,
      });
    }
  }

  const isRefResolvable = (ref: string) => validItemRefs.has(ref) || existingItemsMap.has(ref);

  const relations: TAiAgentPlan["relations"] = [];
  const seenEdges = new Set<string>();
  if (Array.isArray(pObj.relations)) {
    for (const entry of pObj.relations.slice(0, 30)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const itemRef = typeof rec.itemRef === "string" ? rec.itemRef.trim() : "";
      const relatedRef = typeof rec.relatedRef === "string" ? rec.relatedRef.trim() : "";
      if (!itemRef || !relatedRef || itemRef === relatedRef) continue;
      if (!isRefResolvable(itemRef) || !isRefResolvable(relatedRef)) continue;
      const type = normChoice(rec.type, RELATION_TYPES, "relates_to");
      const pairKey =
        type === "relates_to"
          ? `${type}:${[itemRef, relatedRef].toSorted().join("<->")}`
          : `${type}:${itemRef}->${relatedRef}`;
      if (seenEdges.has(pairKey)) continue;
      seenEdges.add(pairKey);
      const note = typeof rec.note === "string" ? rec.note.trim().slice(0, 200) : "";
      relations.push({ itemRef, relatedRef, type, note });
    }
  }

  const risks: TAiAgentPlan["risks"] = [];
  if (Array.isArray(pObj.risks)) {
    for (const entry of pObj.risks.slice(0, 15)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 255) : "";
      if (!title) continue;
      const linkedRaw = typeof rec.linkedItemRef === "string" ? rec.linkedItemRef.trim() : "";
      const linkedItemRef = linkedRaw && isRefResolvable(linkedRaw) ? linkedRaw : null;
      risks.push({
        title,
        description: typeof rec.description === "string" ? rec.description.trim().slice(0, 2000) : "",
        likelihood: normChoice(rec.likelihood, RISK_LEVELS, "Medium"),
        impact: normChoice(rec.impact, RISK_LEVELS, "High"),
        status: normChoice(rec.status, RISK_STATUSES, "Identified"),
        linkedItemRef,
      });
    }
  }

  if (
    project.mode === "existing" &&
    items.length === 0 &&
    risks.length === 0 &&
    relations.length === 0 &&
    !cycle &&
    (!Array.isArray(pObj.automations) || pObj.automations.length === 0) &&
    !pObj.digitalPm
  ) {
    return null;
  }

  const automations: TAiAgentAutomationDraft[] = [];
  if (Array.isArray(pObj.automations)) {
    for (const entry of pObj.automations.slice(0, 5)) {
      const validRule = validateAutomationRuleDraft(entry, ctx.actorId);
      if (validRule) automations.push(validRule);
    }
  }

  const digitalPm = validateDigitalPmPatch(pObj.digitalPm);

  return {
    project,
    ...(cycle ? { cycle } : {}),
    labels: [...labelMap.values()],
    items,
    relations,
    risks,
    ...(automations.length > 0 ? { automations } : {}),
    ...(digitalPm ? { digitalPm } : {}),
  };
};

export const validateAiAgentResponse = (ctx: TAiWorkspaceAgentContext, raw: unknown): TAiAgentResponse | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const mode = typeof obj.mode === "string" ? obj.mode.trim().toLowerCase() : "";

  if (mode === "refusal") {
    const reply =
      typeof obj.reply === "string" && obj.reply.trim() ? obj.reply.trim().slice(0, 800) : APP_REFUSAL_MESSAGE;
    return { mode: "refusal", summary: "Outside Friday scope", reply };
  }

  if (mode === "clarify") {
    const questions: TAgentClarifyQuestion[] = [];
    if (Array.isArray(obj.questions)) {
      for (const [idx, q] of obj.questions.slice(0, 4).entries()) {
        if (!q || typeof q !== "object") continue;
        const qRec = q as Record<string, unknown>;
        const question = typeof qRec.question === "string" ? qRec.question.trim().slice(0, 240) : "";
        if (!question) continue;
        const options: TAgentClarifyQuestion["options"] = [];
        if (Array.isArray(qRec.options)) {
          for (const opt of qRec.options.slice(0, 5)) {
            if (!opt || typeof opt !== "object") continue;
            const oRec = opt as Record<string, unknown>;
            const label = typeof oRec.label === "string" ? oRec.label.trim().slice(0, 80) : "";
            const value = typeof oRec.value === "string" ? oRec.value.trim().slice(0, 120) : label;
            const description =
              typeof oRec.description === "string" ? oRec.description.trim().slice(0, 180) : undefined;
            if (label && value) options.push({ label, value, ...(description ? { description } : {}) });
          }
        }
        if (options.length < 2) continue;
        const id = typeof qRec.id === "string" && qRec.id.trim() ? qRec.id.trim().slice(0, 40) : `q${idx + 1}`;
        questions.push({
          id,
          question,
          allowMultiple: Boolean(qRec.allowMultiple),
          options,
        });
      }
    }
    if (questions.length === 0) return null;
    const summary =
      typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim().slice(0, 200) : "Choose setup options";
    const reply =
      typeof obj.reply === "string" && obj.reply.trim()
        ? obj.reply.trim().slice(0, 1000)
        : "Pick the options below so I can tailor your Friday workspace plan:";
    return { mode: "clarify", summary, reply, questions };
  }

  if (mode === "guide") {
    const reply = typeof obj.reply === "string" ? obj.reply.trim().slice(0, 4000) : "";
    if (!reply) return null;
    const summary =
      typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim().slice(0, 200) : "How Friday works";
    const highlights: { title: string; detail: string; path?: string }[] = [];
    if (Array.isArray(obj.highlights)) {
      for (const h of obj.highlights.slice(0, 6)) {
        if (!h || typeof h !== "object") continue;
        const hRec = h as Record<string, unknown>;
        const title = typeof hRec.title === "string" ? hRec.title.trim().slice(0, 100) : "";
        const detail = typeof hRec.detail === "string" ? hRec.detail.trim().slice(0, 400) : "";
        const path =
          typeof hRec.path === "string" && /^\/[a-z0-9/_-]*$/i.test(hRec.path.trim()) ? hRec.path.trim() : undefined;
        if (title && detail) highlights.push({ title, detail, ...(path ? { path } : {}) });
      }
    }
    const suggestedCommands = Array.isArray(obj.suggestedCommands)
      ? obj.suggestedCommands
          .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          .map((c) => c.trim().slice(0, 180))
          .slice(0, 4)
      : [];
    return { mode: "guide", summary, reply, highlights, suggestedCommands };
  }

  if (mode === "plan") {
    const plan = validateAiAgentPlanInput(ctx, obj.plan);
    if (!plan) return null;
    const summary =
      typeof obj.summary === "string" && obj.summary.trim()
        ? obj.summary.trim().slice(0, 300)
        : `Ready to set up ${plan.project.name}`;
    const stepsExplained = Array.isArray(obj.stepsExplained)
      ? obj.stepsExplained
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 300))
          .slice(0, 6)
      : [];
    return { mode: "plan", summary, stepsExplained, plan };
  }

  return null;
};

const addDaysUtc = (isoDate: string, days: number): string => {
  const [y, m, d] = isoDate.split("-").map((n) => Number.parseInt(n, 10));
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
};

const GUIDE_SECTIONS = [
  {
    match: /\b(projects?|work\s*items?|issues?|tasks?|problems?|sub[-\s]?items?|backlogs?)\b/i,
    title: "Projects & Work Items",
    detail:
      "Projects organize each initiative; Work Items track individual tasks, bugs, or problems with priority and assignees.",
    path: "/projects/",
  },
  {
    match: /\b(depend\w*|block\w*|intertwin\w*|relat\w*|links?)\b/i,
    title: "Intertwined Dependencies",
    detail: "Open any Work Item -> Relations to link items as Blocked by, Blocking, or Relates to.",
    path: "/projects/",
  },
  {
    match: /\b(risks?|boards?|mitigat\w*)\b/i,
    title: "Risk Register Boards",
    detail: "Use Project -> Boards -> Risk register to track Likelihood, Impact, Status, and linked mitigation tasks.",
    path: "/projects/",
  },
  {
    match: /\b(intakes?|triag\w*)\b/i,
    title: "Intake & Auto-triage",
    detail:
      "Route incoming requests through Intake first, run Auto-triage for labels/duplicates, then Accept into Work Items.",
    path: "/projects/",
  },
  {
    match: /\b(cycles?|sprints?|modules?)\b/i,
    title: "Cycles & Modules",
    detail:
      "Group work into timed sprints with Cycles (plus one-click Wrap-up summaries) and organize epics in Modules.",
    path: "/projects/",
  },
  {
    match: /\b(automations?|recurring|schedules?|standups?)\b/i,
    title: "Automations & Recurring Items",
    detail:
      'Set recurring work items under Project Settings -> Templates (e.g. "every Monday: standup notes") and event rules in Automations.',
    path: "/automations/",
  },
];

const splitListClauses = (segment: string, maxItems: number): string[] =>
  segment
    .split(/,|;|\band\b/i)
    .map((part) =>
      part
        .replace(/^(?:a|an|the|for|of|like|such\s+as|called|named|to|with)\s+/i, "")
        .replace(/^[-*•\d.)\s]+/, "")
        .replace(/[.!?]+$/, "")
        .trim()
    )
    .filter((part) => part.length >= 2 && !/^(later|people|members|them|each\s+other)$/i.test(part))
    .slice(0, maxItems);

const extractProjectName = (command: string): string | null => {
  const calledMatch =
    /(?:create|start|make|set\s*up|setup|build)\s+(?:a\s+|an\s+|the\s+)?(?:new\s+)?project\s+(?:called|named)\s+["']?([a-zA-Z0-9][a-zA-Z0-9 _-]{1,60}?)["']?(?=\s+(?:with|and|for|that|to|later|where|having|which)\b|[,.;:!?]|$)/i.exec(
      command
    ) ??
    /\bproject\s+(?:called|named)\s+["']?([a-zA-Z0-9][a-zA-Z0-9 _-]{1,60}?)["']?(?=\s+(?:with|and|for|that|to|later|where|having|which)\b|[,.;:!?]|$)/i.exec(
      command
    );
  if (calledMatch?.[1]) return calledMatch[1].trim();

  const beforeProject =
    /(?:create|start|make|set\s*up|setup|build)\s+(?:a\s+|an\s+|new\s+)?([a-zA-Z0-9][a-zA-Z0-9 _-]{1,50}?)\s+project(?=\s+(?:with|and|for|that|to|later)\b|[,.;:!?]|$)/i.exec(
      command
    );
  if (beforeProject?.[1] && !/^(new|a|an|the|another)$/i.test(beforeProject[1].trim())) {
    return beforeProject[1].trim();
  }
  return null;
};

const extractRememberedProject = (
  ctx: TAiWorkspaceAgentContext,
  history: TAiChatMessage[],
  compactedSummary?: string
): { existing: TAiWorkspaceAgentContext["projects"][number] | null; draftName: string | null } => {
  const combinedHistory = [
    ...(compactedSummary ? [compactedSummary] : []),
    ...history.toReversed().map((m) => m.content),
  ];

  for (const text of combinedHistory) {
    const byProject = ctx.projects.find(
      (p) =>
        (p.name.length >= 3 && text.toLowerCase().includes(p.name.toLowerCase())) ||
        new RegExp(`\\b${p.identifier}\\b`, p.identifier.length <= 2 ? "" : "i").test(text)
    );
    if (byProject) return { existing: byProject, draftName: byProject.name };
  }

  for (const msg of history.toReversed()) {
    const fromUser = extractProjectName(msg.content);
    if (fromUser) {
      const existingByName = ctx.projects.find((p) => p.name.toLowerCase() === fromUser.toLowerCase()) ?? null;
      return { existing: existingByName, draftName: fromUser };
    }
    const readyMatch = /Ready to (?:create project|set up)\s+"([^"]{2,60})"/i.exec(msg.content);
    if (readyMatch?.[1]) {
      const draftName = readyMatch[1].trim();
      const existingByName = ctx.projects.find((p) => p.name.toLowerCase() === draftName.toLowerCase()) ?? null;
      return { existing: existingByName, draftName };
    }
  }

  return { existing: null, draftName: null };
};

const buildStarterClarifyResponse = (projectHint?: string | null): TAiAgentResponse => ({
  mode: "clarify",
  summary: projectHint ? `Tailor options for "${projectHint}"` : "Tailor your project setup",
  reply: projectHint
    ? `How would you like **${projectHint}** structured before I build the plan?`
    : "Choose how you want this Friday project structured before I create the draft:",
  questions: [
    {
      id: "workflow",
      question: "What kind of work are you organizing?",
      allowMultiple: false,
      options: [
        {
          label: "Software launch",
          value: "workflow=launch",
          description: "Feature checklist, launch blockers, and go-live risk checks",
        },
        {
          label: "Bug triage & fixes",
          value: "workflow=bugs",
          description: "High-priority fixes with root-cause dependencies",
        },
        {
          label: "Product sprint",
          value: "workflow=sprint",
          description: "Backlog tasks organized into a 2-week delivery cycle",
        },
        {
          label: "Ops / cross-team",
          value: "workflow=ops",
          description: "Coordinated handoffs, deadlines, and operational risks",
        },
      ],
    },
    {
      id: "extras",
      question: "Which Friday features should be pre-configured?",
      allowMultiple: true,
      options: [
        {
          label: "Starter Cycle (Sprint 1)",
          value: "include_cycle",
          description: "Creates a 14-day cycle and assigns starter items to it",
        },
        {
          label: "Risk register & mitigations",
          value: "include_risks",
          description: "Adds delivery risks linked directly to key tasks",
        },
        {
          label: "Blocked-by dependency chain",
          value: "include_relations",
          description: "Connects prerequisite tasks so blockers are visible",
        },
        {
          label: "Starter priority labels",
          value: "include_labels",
          description: "Creates starter labels and tags the generated tasks",
        },
      ],
    },
    {
      id: "visibility",
      question: "Who should access this project?",
      allowMultiple: false,
      options: [
        { label: "Workspace-wide", value: "visibility=workspace", description: "Visible to workspace members" },
        { label: "Private", value: "visibility=private", description: "Only invited project members" },
      ],
    },
  ],
});

const buildStarterPackItems = (workflow: string) => {
  if (workflow.includes("bugs")) {
    return {
      defaultName: "Bug Triage Hub",
      labels: [
        { name: "Bug", color: "#ef4444" },
        { name: "Triage", color: "#f59e0b" },
      ],
      items: [
        {
          ref: "p1",
          name: "Reproduce critical regression and capture logs",
          description: "Confirm exact reproduction steps, affected environments, and failure logs.",
          priority: "urgent" as const,
          labels: ["Bug", "Triage"],
          target_date: null,
        },
        {
          ref: "p2",
          name: "Implement root-cause fix and regression test",
          description: "Patch the failing path and add automated test coverage.",
          priority: "high" as const,
          labels: ["Bug"],
          target_date: null,
        },
        {
          ref: "p3",
          name: "Verify staging rollout and close affected intake reports",
          description: "Confirm fix in staging and resolve duplicate intake tickets.",
          priority: "medium" as const,
          labels: ["Triage"],
          target_date: null,
        },
      ],
      risks: [
        {
          title: "Unverified edge-case regressions",
          description: "Shipping a hotfix without staging verification could re-open related tickets.",
          likelihood: "Medium" as const,
          impact: "High" as const,
          status: "Identified" as const,
          linkedItemRef: "p2",
        },
      ],
    };
  }

  if (workflow.includes("ops")) {
    return {
      defaultName: "Operations Tracker",
      labels: [
        { name: "Operations", color: "#3b82f6" },
        { name: "Handoff", color: "#8b5cf6" },
      ],
      items: [
        {
          ref: "p1",
          name: "Finalize stakeholder checklist and owners",
          description: "Confirm owners, SLAs, and intake routing across teams.",
          priority: "high" as const,
          labels: ["Operations"],
          target_date: null,
        },
        {
          ref: "p2",
          name: "Complete cross-team dependency handoff",
          description: "Unblock downstream approvals once prerequisites clear.",
          priority: "medium" as const,
          labels: ["Handoff"],
          target_date: null,
        },
        {
          ref: "p3",
          name: "Publish weekly status digest and sign-off",
          description: "Summarize completed deliverables and remaining risks.",
          priority: "medium" as const,
          labels: ["Operations"],
          target_date: null,
        },
      ],
      risks: [
        {
          title: "Cross-team approval bottleneck",
          description: "Missing sign-offs delay downstream operational tasks.",
          likelihood: "Medium" as const,
          impact: "High" as const,
          status: "Identified" as const,
          linkedItemRef: "p2",
        },
      ],
    };
  }

  return {
    defaultName: workflow.includes("sprint") ? "Product Sprint" : "Product Launch",
    labels: [
      { name: "Core", color: "#3b82f6" },
      { name: "Launch", color: "#10b981" },
    ],
    items: [
      {
        ref: "p1",
        name: "Lock scope, API contracts, and core architecture",
        description: "Confirm core technical scope and unblock engineering work.",
        priority: "urgent" as const,
        labels: ["Core"],
        target_date: null,
      },
      {
        ref: "p2",
        name: "Build primary workflow and end-to-end validation",
        description: "Implement primary user flow once contracts are locked.",
        priority: "high" as const,
        labels: ["Core"],
        target_date: null,
      },
      {
        ref: "p3",
        name: "Complete QA sign-off and rollout readiness checklist",
        description: "Run launch verification, monitoring checks, and release prep.",
        priority: "medium" as const,
        labels: ["Launch"],
        target_date: null,
      },
    ],
    risks: [
      {
        title: "Launch deadline slip from unresolved blockers",
        description: "Late changes to p1 delay QA sign-off and rollout window.",
        likelihood: "Medium" as const,
        impact: "High" as const,
        status: "Identified" as const,
        linkedItemRef: "p1",
      },
    ],
  };
};

/**
 * Deterministic app-scoped command planner & guide used automatically when remote Workers AI or
 * local Ollama Qwen is not running yet, so beginners can still create projects, cycles, tasks,
 * risks, dependencies, clarify options, and continue multi-turn chats offline in local dev.
 */
export const planAppCommandLocally = (
  ctx: TAiWorkspaceAgentContext,
  command: string,
  history: TAiChatMessage[] = [],
  compactedSummary?: string
): TAiAgentResponse => {
  const trimmed = command.trim();
  if (!isAppOnlyRequest(trimmed, ctx, history)) {
    return { mode: "refusal", summary: "Outside Friday scope", reply: APP_REFUSAL_MESSAGE };
  }

  const lower = trimmed.toLowerCase();
  const isClarifyFollowUp = /\bselected\s+options\s*:/i.test(trimmed);
  const asksHowTo =
    /\b(how\s+(?:do|does|to|can)|explain|what\s+(?:is|are)|guide)\b/i.test(trimmed) &&
    !/\b(create|make|start|add|set\s*up|setup|build|connect|link|make\s+it|switch\s+to)\b/i.test(trimmed);

  if (asksHowTo && !isClarifyFollowUp) {
    const matched = GUIDE_SECTIONS.filter((sec) => sec.match.test(trimmed));
    const highlights = (matched.length > 0 ? matched : GUIDE_SECTIONS.slice(0, 4)).map(({ title, detail, path }) => ({
      title,
      detail,
      path,
    }));
    return {
      mode: "guide",
      summary: matched.length === 1 ? matched[0]!.title : "How Friday works",
      reply: highlights.map((h) => `**${h.title}**\n${h.detail}`).join("\n\n"),
      highlights,
      suggestedCommands: [
        "Create a project called Launch with problems, risks, and dependencies",
        "Help me set up a new project with options",
      ],
    };
  }

  const explicitProjectName = extractProjectName(trimmed);
  const remembered = extractRememberedProject(ctx, history, compactedSummary);
  const existingMatch =
    ctx.targetProject ??
    ctx.projects.find(
      (p) =>
        (p.name.length >= 3 && lower.includes(p.name.toLowerCase())) ||
        new RegExp(`\\b${p.identifier}\\b`, p.identifier.length <= 2 ? "" : "i").test(trimmed)
    ) ??
    remembered.existing ??
    null;

  const isCreateProject = Boolean(
    explicitProjectName || /\b(?:create|start|make|set\s*up|setup|new)\s+(?:a\s+|an\s+)?new?\s*project\b/i.test(trimmed)
  );

  const problemSegmentMatch =
    /\b(?:problems?|issues?|tasks?|bugs?|work\s*items?)\s*(?:like|such\s+as|:|for)?\s+([\s\S]+?)(?=\s*(?:;|,\s*(?:risks?|list\s+risks?|add\s+risks?)|\bwith\s+risks?\b|\band\s+(?:risks?|link|connect)\b|$))/i.exec(
      trimmed
    );
  const rawProblems = problemSegmentMatch?.[1] ? splitListClauses(problemSegmentMatch[1], 10) : [];

  const riskSegmentMatch =
    /\b(?:risks?)\s*(?:like|such\s+as|:|of)?\s+([\s\S]+?)(?=\s*(?:;|,\s*(?:link|connect|and\s+connect)|\band\s+(?:link|connect|later)\b|$))/i.exec(
      trimmed
    );
  const rawRisks = riskSegmentMatch?.[1] ? splitListClauses(riskSegmentMatch[1], 8) : [];

  const wantsOptions =
    /\b(options?|choices?|clarify|ask\s+me|recommend|guide\s+me|help\s+me\s+(?:start|set\s*up|plan|create))\b/i.test(
      trimmed
    ) && !isClarifyFollowUp;

  const isVagueProjectPrompt =
    isCreateProject &&
    !explicitProjectName &&
    rawProblems.length === 0 &&
    rawRisks.length === 0 &&
    !existingMatch &&
    !remembered.draftName &&
    !isClarifyFollowUp;

  if (wantsOptions || isVagueProjectPrompt) {
    return buildStarterClarifyResponse(explicitProjectName ?? existingMatch?.name ?? remembered.draftName);
  }

  const wantsPrivate = /\bprivate\b/i.test(trimmed);
  const wantsCycle = /\b(cycle|sprint|include_cycle|starter\s+cycle)\b/i.test(trimmed);
  const cycle = wantsCycle ? { name: "Sprint 1", start_date: ctx.today, end_date: addDaysUtc(ctx.today, 14) } : null;

  if (isClarifyFollowUp) {
    const pack = buildStarterPackItems(lower);
    const wantsRisks = /\b(risk|include_risks)\b/i.test(trimmed);
    const wantsRelations = /\b(depend|block|include_relations|chain)\b/i.test(trimmed);
    const wantsLabels = /\b(label|include_labels)\b/i.test(trimmed);

    const projectName = explicitProjectName ?? remembered.draftName ?? existingMatch?.name ?? pack.defaultName;
    const useExisting = Boolean(existingMatch && !explicitProjectName);

    const starterItems = pack.items.map((item) => ({
      ...item,
      labels: wantsLabels ? item.labels : [],
    }));
    const starterRelations = wantsRelations
      ? starterItems.slice(1).map((item, idx) => ({
          itemRef: item.ref,
          relatedRef: starterItems[idx]!.ref,
          type: "blocked_by" as const,
          note: "Starter dependency chain",
        }))
      : [];

    const validatedClarified = validateAiAgentResponse(ctx, {
      mode: "plan",
      summary: `${useExisting ? `Ready to update "${existingMatch!.name}"` : `Ready to create "${projectName}"`} with ${starterItems.length} work items${
        cycle ? `, ${cycle.name}` : ""
      }${wantsRisks ? `, and ${pack.risks.length} risk` : ""}.`,
      stepsExplained: [
        `Created from your selected options (${wantsPrivate ? "Private" : "Workspace-wide"}${cycle ? `, ${cycle.name}` : ""}).`,
        "Edit any field inline below before clicking Apply.",
      ],
      plan: {
        project: useExisting
          ? { mode: "existing", id: existingMatch!.id }
          : {
              mode: "create",
              name: projectName,
              identifier: "",
              description: `Structured ${projectName} workflow created with AI Agent options.`,
              network: wantsPrivate ? 0 : 2,
            },
        ...(cycle ? { cycle } : {}),
        labels: wantsLabels ? pack.labels : [],
        items: starterItems,
        relations: starterRelations,
        risks: wantsRisks ? pack.risks : [],
      },
    });
    if (validatedClarified) return validatedClarified;
  }

  const items = rawProblems.map((title, index) => ({
    ref: `p${index + 1}`,
    name: title,
    description: title,
    priority: index === 0 ? ("high" as const) : ("medium" as const),
    labels: [],
    target_date: null,
  }));

  const wantsLinks = /\b(block|depend|intertwin|connect|link|relat)\b/i.test(trimmed) && items.length >= 2;
  const relations = wantsLinks
    ? items.slice(1).map((item, idx) => ({
        itemRef: item.ref,
        relatedRef: items[idx]!.ref,
        type: /\b(block|depend)\b/i.test(trimmed) ? ("blocked_by" as const) : ("relates_to" as const),
        note: "Linked from command",
      }))
    : [];

  const risks = rawRisks.map((title) => ({
    title,
    description: `Identified risk: ${title}`,
    likelihood: "Medium" as const,
    impact: "High" as const,
    status: "Identified" as const,
    linkedItemRef: items[0]?.ref ?? null,
  }));

  const mentionsPeople = /\b(people|members?|team\s+list|invite)\b/i.test(trimmed);
  const resolvedProjectName = explicitProjectName ?? remembered.draftName ?? "New Workspace Project";
  const targetExisting = existingMatch && !isCreateProject;

  const rawPlanObj = targetExisting
    ? {
        project: { mode: "existing", id: existingMatch.id },
        ...(cycle ? { cycle } : {}),
        labels: [],
        items,
        relations,
        risks,
      }
    : {
        project: {
          mode: "create",
          name: resolvedProjectName,
          identifier: "",
          description: trimmed.slice(0, 400),
          network: wantsPrivate ? 0 : 2,
        },
        ...(cycle ? { cycle } : {}),
        labels: [],
        items,
        relations,
        risks,
      };

  const wantsDigitalPm =
    /\b(digital\s*pm|autopilot|no\s*pm|without\s+pm|pm\s+is\s+(?:away|unavailable)|auto[-\s]?manage)\b/i.test(trimmed);
  const wantsAutomationRule = /\b(automation|rule|every\s+(?:day|week|monday|friday)|auto[-\s]?close\s+stale)\b/i.test(
    trimmed
  );
  if (wantsDigitalPm || wantsAutomationRule) {
    const extraPlan = rawPlanObj as Record<string, unknown>;
    if (wantsDigitalPm) {
      extraPlan.digitalPm = {
        enabled: true,
        cadence: /\bweekly\b/i.test(trimmed) ? "weekly" : "daily",
        autoCreateSubtasks: true,
        autoAssignUnowned: true,
        autoCloseStaleDays: 14,
        autoCloseParentOnDone: true,
        escalateOverdue: true,
        autoTriageIntake: true,
      };
    }
    if (wantsAutomationRule) {
      const ruleRes = planAutomationRuleLocally(ctx.actorId, trimmed);
      if (ruleRes.mode === "rule") {
        extraPlan.automations = [ruleRes.draft];
      }
    }
  }

  const validated = validateAiAgentResponse(ctx, {
    mode: "plan",
    summary: targetExisting
      ? `Ready to update ${existingMatch.name}${wantsDigitalPm ? " with Digital PM Autopilot" : ""}${
          items.length > 0 || risks.length > 0 || cycle
            ? ` (${items.length} work items, ${relations.length} links, ${risks.length} risks${cycle ? `, ${cycle.name}` : ""})`
            : ""
        }.`
      : `Ready to create project "${resolvedProjectName}"${wantsDigitalPm ? " with Digital PM Autopilot" : ""}${
          items.length > 0 || risks.length > 0 || cycle
            ? ` with ${items.length} work items, ${relations.length} links, ${risks.length} risks${cycle ? `, and ${cycle.name}` : ""}.`
            : "."
        }`,
    stepsExplained: mentionsPeople
      ? ["Review or customize options below, click Apply, then add members in Project Settings -> Members."]
      : ["Review or adjust the plan details below, then click Apply to save to your workspace."],
    plan: rawPlanObj,
  });

  if (validated) return validated;

  return buildStarterClarifyResponse(explicitProjectName ?? existingMatch?.name ?? remembered.draftName);
};
