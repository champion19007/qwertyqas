// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import React, { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useSearchParams } from "react-router";
import { mutate } from "swr";
import {
  ArrowRight,
  ArrowUp,
  Bot,
  ChevronDown,
  GitFork,
  Loader2,
  Minimize2,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { Button } from "@plane/propel/button";
import { TOAST_TYPE, setToast } from "@plane/propel/toast";
import { CustomSelect } from "@plane/ui";
import { cn } from "@plane/utils";
import type { TAiAgentExecutionResult, TAiAgentPlan, TAiAgentResponse, TAiChatMessage } from "@/edge/session";
import { AgentClarifyCard, AgentPlanCard, AgentProse } from "@/components/ai/agent-cards";
import { useProject } from "@/hooks/store/use-project";
import { AIService } from "@/services/ai.service";

const aiService = new AIService();

const DEFAULT_TOKEN_LIMIT = 8000;
const DEFAULT_WARN_RATIO = 0.75;

type TAgentTurn = {
  id: string;
  prompt: string;
  response?: TAiAgentResponse;
  execution?: TAiAgentExecutionResult;
  error?: string;
  loading?: boolean;
  clarifySubmittedAnswer?: string;
};

type TSavedChat = {
  id: string;
  title: string;
  projectScopeId: string; // "auto" or workspace project ID
  updatedAt: number;
  compactedSummary?: string;
  tokensUsed?: number;
  tokenLimit?: number;
  turns: TAgentTurn[];
};

const QUICK_ROWS = [
  {
    label: "Set up a project interactively with options",
    prompt: "Help me set up a new project with options",
    tag: "Options",
  },
  {
    label: "Create project with problems, risks & blockers",
    prompt:
      "Create a Mobile App v2 project with problems for login crash, push delay, and offline sync; add App Store and API rate limit risks; and connect which problems block or relate to each other.",
    tag: "Template",
  },
  {
    label: "Explain how Friday features work",
    prompt:
      "I am new to Friday. Explain simply how Projects, Work Items, Dependencies, Risks, Cycles, and Intake work.",
    tag: "Guide",
  },
];

const SAMPLE_BLUEPRINT_PLAN: TAiAgentPlan = {
  project: {
    mode: "create",
    name: "Customer Onboarding Fix",
    identifier: "ONB",
    description: "Onboarding reliability fixes with linked dependencies and delivery risks.",
    network: 2,
  },
  cycle: {
    name: "Sprint 1",
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
  },
  labels: [
    { name: "Reliability", color: "#ef4444" },
    { name: "UX", color: "#3b82f6" },
  ],
  items: [
    {
      ref: "p1",
      name: "Fix OAuth session drop during email confirmation",
      description: "Users returning from verification links lose their active session.",
      description_html: "<p>Users returning from verification links lose their active session.</p>",
      priority: "urgent",
      labels: ["Reliability"],
      target_date: null,
    },
    {
      ref: "p2",
      name: "Preserve workspace draft after sign-up redirect",
      description: "Keep entered workspace name and settings across the OAuth handoff.",
      description_html: "<p>Keep entered workspace name and settings across the OAuth handoff.</p>",
      priority: "high",
      labels: ["UX"],
      target_date: null,
    },
    {
      ref: "p3",
      name: "Add onboarding progress checklist fallback",
      description: "Show next steps if invite emails are delayed.",
      description_html: "<p>Show next steps if invite emails are delayed.</p>",
      priority: "medium",
      labels: ["UX"],
      target_date: null,
    },
  ],
  relations: [
    {
      itemRef: "p2",
      relatedRef: "p1",
      type: "blocked_by",
      note: "Needs the OAuth session fix first.",
    },
    {
      itemRef: "p2",
      relatedRef: "p3",
      type: "relates_to",
      note: "Connected onboarding flow.",
    },
  ],
  risks: [
    {
      title: "Drop-off during verification spike",
      description: "Delayed mail or lost OAuth cookies can cause users to abandon sign-up.",
      likelihood: "Medium",
      impact: "High",
      status: "Identified",
      linkedItemRef: "p1",
    },
  ],
};

const formatAge = (ts: number) => {
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
};

const errorCopyForCode = (code: unknown, detail?: unknown): string => {
  if (typeof detail === "string" && detail.trim()) return detail;
  switch (code) {
    case "ai_unavailable":
      return "Qwen is offline in this environment. Built-in planning still works cleanly.";
    case "ai_rate_limited":
      return "Daily AI limit reached. Please try again later.";
    default:
      return "Could not run that command right now.";
  }
};

const serializeTurnForHistory = (turn: TAgentTurn): TAiChatMessage[] => {
  const out: TAiChatMessage[] = [{ role: "user", content: turn.prompt }];
  const res = turn.response;
  if (!res || !("mode" in res)) return out;
  if (res.mode === "plan") {
    const itemsList = res.plan.items.map((i) => `${i.ref}:${i.name}`).join(", ");
    const risksList = res.plan.risks.map((r) => r.title).join(", ");
    const appliedNote = turn.execution ? ` Applied to project ${turn.execution.project.name}.` : "";
    out.push({
      role: "assistant",
      content: `${res.summary}${itemsList ? ` Items: ${itemsList}.` : ""}${risksList ? ` Risks: ${risksList}.` : ""}${appliedNote}`,
    });
  } else if (res.mode === "clarify") {
    out.push({
      role: "assistant",
      content: `${res.summary}: ${res.questions.map((q) => q.question).join(" | ")}`,
    });
  } else if (res.mode === "guide" || res.mode === "refusal") {
    out.push({ role: "assistant", content: res.reply.slice(0, 600) });
  }
  return out;
};

const buildHistoryFromTurns = (turns: TAgentTurn[]): TAiChatMessage[] =>
  turns.filter((t) => !t.loading && !t.error).flatMap(serializeTurnForHistory);

const createEmptyChat = (projectScopeId = "auto", title = "New chat"): TSavedChat => ({
  id: crypto.randomUUID(),
  title,
  projectScopeId,
  updatedAt: Date.now(),
  turns: [],
});

const estimateLocalTokens = (turns: TAgentTurn[], summary?: string) => {
  const histChars = buildHistoryFromTurns(turns).reduce((s, m) => s + m.content.length + 16, 0);
  const sumChars = summary ? summary.length : 0;
  return Math.ceil((histChars + sumChars) / 4);
};

export const AiAgentWorkspace = observer(function AiAgentWorkspace() {
  const { workspaceSlug } = useParams();
  const slug = String(workspaceSlug ?? "");
  const [searchParams, setSearchParams] = useSearchParams();
  const routeProjectId = searchParams.get("projectId")?.trim() || "";
  const { workspaceProjectIds, getProjectById, fetchProjects } = useProject();

  const storageKey = `qwertyqas-agent-chats-v2:${slug}`;
  const [chats, setChats] = useState<TSavedChat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string>("");
  const [chatsMenuOpen, setChatsMenuOpen] = useState(false);
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [compactedExpanded, setCompactedExpanded] = useState(false);

  const [prompt, setPrompt] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("auto");
  const [submitting, setSubmitting] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [applyingTurnId, setApplyingTurnId] = useState<string | null>(null);
  const lastRouteProjectRef = useRef<string>("");

  const projects = useMemo(
    () =>
      (workspaceProjectIds ?? [])
        .map((id) => getProjectById(id))
        .filter((p): p is NonNullable<ReturnType<typeof getProjectById>> => Boolean(p)),
    [workspaceProjectIds, getProjectById]
  );

  // Load chats from localStorage (migrating v1 chats cleanly if present)
  useEffect(() => {
    if (!slug) return;
    lastRouteProjectRef.current = "";
    try {
      const rawV2 = localStorage.getItem(storageKey);
      if (rawV2) {
        const parsed = JSON.parse(rawV2) as TSavedChat[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setChats(parsed);
          setActiveChatId(parsed[0]!.id);
          setSelectedProjectId(parsed[0]!.projectScopeId || "auto");
          return;
        }
      }
      const rawV1 = localStorage.getItem(`qwertyqas-agent-chats:${slug}`);
      if (rawV1) {
        const parsedV1 = JSON.parse(rawV1) as Omit<TSavedChat, "projectScopeId">[];
        if (Array.isArray(parsedV1) && parsedV1.length > 0) {
          const migrated: TSavedChat[] = parsedV1.map((c) => Object.assign({}, c, { projectScopeId: "auto" }));
          setChats(migrated);
          setActiveChatId(migrated[0]!.id);
          return;
        }
      }
    } catch {
      // Ignore corrupt local history
    }
    const fresh = createEmptyChat("auto");
    setChats([fresh]);
    setActiveChatId(fresh.id);
  }, [slug, storageKey]);

  // Honor ?projectId= when navigated from a specific project's sidebar Agent link
  useEffect(() => {
    if (!routeProjectId || chats.length === 0 || lastRouteProjectRef.current === routeProjectId) return;
    lastRouteProjectRef.current = routeProjectId;
    setSelectedProjectId(routeProjectId);
    const matching = chats.find((c) => c.projectScopeId === routeProjectId);
    if (matching) {
      setActiveChatId(matching.id);
    } else {
      const fresh = createEmptyChat(routeProjectId);
      setChats((prev) => [fresh, ...prev]);
      setActiveChatId(fresh.id);
    }
  }, [routeProjectId, chats]);

  useEffect(() => {
    if (!slug || chats.length === 0) return;
    try {
      const compactChats = chats.slice(0, 30).map((c) =>
        Object.assign({}, c, {
          turns: c.turns.map((t) => Object.assign({}, t, { loading: undefined })),
        })
      );
      localStorage.setItem(storageKey, JSON.stringify(compactChats));
    } catch {
      // Ignore quota issues
    }
  }, [chats, slug, storageKey]);

  const activeChat = useMemo(() => chats.find((c) => c.id === activeChatId) ?? chats[0], [chats, activeChatId]);

  const groupedChats = useMemo(() => {
    const groups: { id: string; label: string; identifier?: string; items: TSavedChat[] }[] = [];
    const generalItems = chats.filter((c) => !c.projectScopeId || c.projectScopeId === "auto");
    groups.push({ id: "auto", label: "General", items: generalItems });
    for (const p of projects) {
      const projectItems = chats.filter((c) => c.projectScopeId === p.id);
      groups.push({ id: p.id, label: p.name, identifier: p.identifier, items: projectItems });
    }
    return groups;
  }, [chats, projects]);

  const updateChat = (chatId: string, updater: (chat: TSavedChat) => TSavedChat) => {
    setChats((prev) => prev.map((c) => (c.id === chatId ? updater(c) : c)));
  };

  const startNewChat = (scopeId = selectedProjectId || "auto") => {
    const fresh = createEmptyChat(scopeId);
    setChats((prev) => [fresh, ...prev]);
    setActiveChatId(fresh.id);
    setSelectedProjectId(scopeId);
    if (routeProjectId && scopeId !== routeProjectId) {
      setSearchParams(scopeId === "auto" ? {} : { projectId: scopeId });
    }
    setPrompt("");
    setChatsMenuOpen(false);
    setCompactedExpanded(false);
  };

  const selectChat = (chat: TSavedChat) => {
    setActiveChatId(chat.id);
    const nextScope = chat.projectScopeId || "auto";
    setSelectedProjectId(nextScope);
    if (routeProjectId && nextScope !== routeProjectId) {
      setSearchParams(nextScope === "auto" ? {} : { projectId: nextScope });
    }
    setChatsMenuOpen(false);
    setCompactedExpanded(false);
  };

  const deleteChat = (chatId: string) => {
    setChats((prev) => {
      const remaining = prev.filter((c) => c.id !== chatId);
      if (remaining.length === 0) {
        const fresh = createEmptyChat("auto");
        setActiveChatId(fresh.id);
        setSelectedProjectId("auto");
        return [fresh];
      }
      if (activeChatId === chatId) {
        setActiveChatId(remaining[0]!.id);
        setSelectedProjectId(remaining[0]!.projectScopeId || "auto");
      }
      return remaining;
    });
  };

  const handleScopeChange = (nextScopeId: string) => {
    setSelectedProjectId(nextScopeId);
    if (activeChat && activeChat.turns.length === 0) {
      updateChat(activeChat.id, (c) => ({ ...c, projectScopeId: nextScopeId }));
    }
    if (routeProjectId && nextScopeId !== routeProjectId) {
      setSearchParams({});
    }
  };

  const compactChat = async (chatId: string, silent = false) => {
    const target = chats.find((c) => c.id === chatId);
    if (!target || compacting) return;
    const history = buildHistoryFromTurns(target.turns);
    if (history.length < 3) {
      if (!silent) {
        setToast({ type: TOAST_TYPE.INFO, title: "Not enough turns yet to compact" });
      }
      return;
    }
    setCompacting(true);
    try {
      const res = await aiService.runAgent(slug, {
        compact: true,
        history,
        compactedSummary: target.compactedSummary,
        projectId: selectedProjectId !== "auto" ? selectedProjectId : undefined,
      });
      if ("compacted" in res && res.compacted) {
        const keptCount = Math.max(1, Math.floor(res.compacted.keptHistory.length / 2));
        updateChat(chatId, (c) => ({
          ...c,
          compactedSummary: res.compacted!.compactedSummary,
          turns: c.turns.slice(-keptCount),
          tokensUsed: "contextUsage" in res ? res.contextUsage?.tokensUsed : c.tokensUsed,
          tokenLimit: "contextUsage" in res ? res.contextUsage?.tokenLimit : c.tokenLimit,
          updatedAt: Date.now(),
        }));
        if (!silent) {
          setToast({
            type: TOAST_TYPE.SUCCESS,
            title: `Compacted ${res.compacted.summarizedCount} older messages`,
          });
        }
      }
    } catch (error) {
      const errObj = error as { error?: string; detail?: string };
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Compact failed",
        message: errorCopyForCode(errObj?.error, errObj?.detail),
      });
    } finally {
      setCompacting(false);
    }
  };

  const forkFromTurn = (turnIndex: number) => {
    if (!activeChat) return;
    const slicedTurns = activeChat.turns
      .slice(0, turnIndex + 1)
      .map((t) => Object.assign({}, t, { id: crypto.randomUUID(), loading: false }));
    const forked: TSavedChat = {
      id: crypto.randomUUID(),
      title: `${activeChat.title.slice(0, 32)} (Fork)`,
      projectScopeId: activeChat.projectScopeId,
      updatedAt: Date.now(),
      compactedSummary: activeChat.compactedSummary,
      tokensUsed: activeChat.tokensUsed,
      tokenLimit: activeChat.tokenLimit,
      turns: slicedTurns,
    };
    setChats((prev) => [forked, ...prev]);
    setActiveChatId(forked.id);
    setSelectedProjectId(forked.projectScopeId || "auto");
    setToast({ type: TOAST_TYPE.SUCCESS, title: "Forked thread from turn" });
  };

  const rewindToTurn = (turnIndex: number) => {
    if (!activeChat || submitting) return;
    const turn = activeChat.turns[turnIndex];
    if (!turn) return;
    const kept = activeChat.turns.slice(0, turnIndex);
    updateChat(activeChat.id, (c) => ({
      ...c,
      turns: kept,
      tokensUsed: estimateLocalTokens(kept, c.compactedSummary),
      updatedAt: Date.now(),
    }));
    setPrompt(turn.prompt);
  };

  const sendPrompt = async (
    overridePrompt?: string,
    options?: { clarifySourceTurnId?: string; autoCompact?: boolean }
  ) => {
    const command = (overridePrompt ?? prompt).trim();
    if (!command || !slug || submitting || !activeChat) return;

    if (command === "/compact") {
      if (!overridePrompt) setPrompt("");
      await compactChat(activeChat.id);
      return;
    }

    const turnId = crypto.randomUUID();
    const history = buildHistoryFromTurns(activeChat.turns);
    const scopeId = selectedProjectId !== "auto" ? selectedProjectId : activeChat.projectScopeId;
    const nextTitle = activeChat.turns.length === 0 ? command.slice(0, 44) : activeChat.title;

    updateChat(activeChat.id, (chat) => ({
      ...chat,
      title: nextTitle,
      projectScopeId: scopeId,
      updatedAt: Date.now(),
      turns: [
        ...chat.turns.map((t) =>
          t.id === options?.clarifySourceTurnId ? Object.assign({}, t, { clarifySubmittedAnswer: command }) : t
        ),
        { id: turnId, prompt: command, loading: true },
      ],
    }));

    if (!overridePrompt) setPrompt("");
    setSubmitting(true);

    try {
      const response = await aiService.runAgent(slug, {
        command,
        projectId: scopeId !== "auto" ? scopeId : undefined,
        history,
        compactedSummary: activeChat.compactedSummary,
        autoCompact: options?.autoCompact,
      });

      updateChat(activeChat.id, (chat) => {
        const nextCompacted =
          "compacted" in response && response.compacted ? response.compacted.compactedSummary : chat.compactedSummary;
        const baseTurns = "compacted" in response && response.compacted ? chat.turns.slice(-2) : chat.turns;
        return {
          ...chat,
          updatedAt: Date.now(),
          compactedSummary: nextCompacted,
          tokensUsed:
            "contextUsage" in response && response.contextUsage
              ? response.contextUsage.tokensUsed
              : "tokensUsed" in response
                ? response.tokensUsed
                : estimateLocalTokens(baseTurns, nextCompacted),
          tokenLimit:
            "contextUsage" in response && response.contextUsage
              ? response.contextUsage.tokenLimit
              : "tokenLimit" in response
                ? response.tokenLimit
                : (chat.tokenLimit ?? DEFAULT_TOKEN_LIMIT),
          turns: baseTurns.map((t) => (t.id === turnId ? Object.assign({}, t, { loading: false, response }) : t)),
        };
      });
    } catch (error) {
      const errObj = error as { error?: string; detail?: string };
      updateChat(activeChat.id, (chat) => ({
        ...chat,
        turns: chat.turns.map((t) =>
          t.id === turnId
            ? Object.assign({}, t, { loading: false, error: errorCopyForCode(errObj?.error, errObj?.detail) })
            : t
        ),
      }));
    } finally {
      setSubmitting(false);
    }
  };

  const updateTurnPlan = (turnId: string, nextPlan: TAiAgentPlan) => {
    if (!activeChat) return;
    updateChat(activeChat.id, (chat) => ({
      ...chat,
      turns: chat.turns.map((t) =>
        t.id === turnId && t.response && "mode" in t.response && t.response.mode === "plan"
          ? Object.assign({}, t, { response: Object.assign({}, t.response, { plan: nextPlan }) })
          : t
      ),
    }));
  };

  const applyTurnPlan = async (turn: TAgentTurn, finalPlan: TAiAgentPlan) => {
    if (!activeChat) return;
    setApplyingTurnId(turn.id);
    try {
      const res = await aiService.runAgent(slug, { apply: true, plan: finalPlan });
      if ("mode" in res && res.mode === "plan" && res.execution) {
        updateChat(activeChat.id, (chat) => ({
          ...chat,
          projectScopeId: chat.projectScopeId === "auto" ? res.execution!.project.id : chat.projectScopeId,
          updatedAt: Date.now(),
          turns: chat.turns.map((t) =>
            t.id === turn.id ? Object.assign({}, t, { response: res, execution: res.execution }) : t
          ),
        }));
        if (selectedProjectId === "auto") {
          setSelectedProjectId(res.execution.project.id);
        }
        await Promise.allSettled([fetchProjects(slug), mutate("WORKSPACE_PROJECTS")]);
        setToast({
          type: TOAST_TYPE.SUCCESS,
          title: res.execution.project.created ? "Project created" : "Workspace updated",
          message: `${res.execution.project.name}: ${res.execution.createdItems.length} items, ${res.execution.createdRisks.length} risks`,
        });
      }
    } catch (error) {
      const errObj = error as { error?: string; detail?: string };
      setToast({
        type: TOAST_TYPE.ERROR,
        title: "Could not apply plan",
        message: errorCopyForCode(errObj?.error, errObj?.detail),
      });
    } finally {
      setApplyingTurnId(null);
    }
  };

  const loadSampleInTurn = (turnId: string) => {
    if (!activeChat) return;
    updateChat(activeChat.id, (chat) => ({
      ...chat,
      turns: chat.turns.map((t) =>
        t.id === turnId
          ? Object.assign({}, t, {
              error: undefined,
              response: {
                mode: "plan" as const,
                summary:
                  "Ready to create Customer Onboarding Fix (ONB) with Sprint 1, 3 problems, 2 links, and 1 risk.",
                stepsExplained: ["Customize project visibility, Sprint 1 cycle, or priorities before applying."],
                plan: SAMPLE_BLUEPRINT_PLAN,
              },
            })
          : t
      ),
    }));
  };

  const turns = activeChat?.turns ?? [];
  const hasConversation = turns.length > 0 || Boolean(activeChat?.compactedSummary);
  const currentProjectLabel =
    selectedProjectId === "auto"
      ? "Auto project"
      : (projects.find((p) => p.id === selectedProjectId)?.name ?? "Project");

  const tokenLimit = activeChat?.tokenLimit ?? DEFAULT_TOKEN_LIMIT;
  const tokensUsed = activeChat?.tokensUsed ?? estimateLocalTokens(turns, activeChat?.compactedSummary);
  const contextPct = Math.min(100, Math.round((tokensUsed / Math.max(1, tokenLimit)) * 100));
  const warnContext = tokensUsed >= tokenLimit * DEFAULT_WARN_RATIO;

  const promptBox = (compact: boolean) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void sendPrompt();
      }}
      className="shadow-xs w-full rounded-xl border border-subtle bg-surface-1 p-3 transition-colors focus-within:border-strong"
    >
      <textarea
        rows={compact ? 2 : 3}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void sendPrompt();
          }
        }}
        placeholder="Ask Friday... (or type /compact when chat gets long)"
        aria-label="Ask Friday"
        className="w-full resize-none bg-transparent text-13 leading-relaxed text-primary outline-none placeholder:text-tertiary"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <CustomSelect
            value={selectedProjectId}
            onChange={handleScopeChange}
            customButton={
              <button
                type="button"
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-12 text-tertiary hover:bg-layer-1 hover:text-primary"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{currentProjectLabel}</span>
              </button>
            }
            optionsClassName="min-w-[210px]"
          >
            <CustomSelect.Option value="auto">Auto project</CustomSelect.Option>
            {projects.map((p) => (
              <CustomSelect.Option key={p.id} value={p.id}>
                {p.name} ({p.identifier})
              </CustomSelect.Option>
            ))}
          </CustomSelect>

          {!compact && (
            <button
              type="button"
              onClick={() => void sendPrompt("Help me set up a new project with options")}
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-12 text-tertiary hover:bg-layer-1 hover:text-primary"
            >
              <SlidersHorizontal className="size-3" aria-hidden="true" />
              <span>Options</span>
            </button>
          )}
        </div>

        <button
          type="submit"
          aria-label="Send command"
          disabled={submitting || !prompt.trim()}
          className="inline-flex size-7 items-center justify-center rounded-full bg-accent-primary text-on-color transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
        >
          {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
        </button>
      </div>
    </form>
  );

  return (
    <div className="flex h-full min-h-[calc(100vh-3rem)] flex-col bg-canvas text-primary">
      {/* Slim top bar with per-project grouped chat switcher, context gauge, and New chat */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 border-b border-subtle/60 px-4 py-2.5">
        <div className="relative flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setChatsMenuOpen((v) => !v)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-13 font-medium text-primary hover:bg-layer-1"
          >
            <Bot className="size-3.5 text-tertiary" aria-hidden="true" />
            <span className="max-w-[180px] truncate sm:max-w-[260px]">{activeChat?.title ?? "New chat"}</span>
            {activeChat && activeChat.projectScopeId !== "auto" && (
              <span className="hidden rounded bg-layer-1 px-1.5 py-0.5 text-11 text-tertiary sm:inline">
                {projects.find((p) => p.id === activeChat.projectScopeId)?.identifier ?? "PRJ"}
              </span>
            )}
            <ChevronDown className="size-3.5 text-tertiary" aria-hidden="true" />
          </button>

          {chatsMenuOpen && (
            <div className="shadow-lg absolute top-9 left-0 z-30 max-h-[420px] w-80 overflow-y-auto rounded-xl border border-subtle bg-surface-1 p-1.5">
              {groupedChats.map((group) => (
                <div key={group.id} className="mb-1.5 last:mb-0">
                  <div className="flex items-center justify-between px-2 py-1">
                    <span className="truncate text-11 font-medium text-tertiary">
                      {group.identifier ? `${group.label} (${group.identifier})` : group.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => startNewChat(group.id)}
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-11 text-accent-primary hover:bg-layer-1"
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      Chat
                    </button>
                  </div>
                  {group.items.length === 0 ? (
                    <p className="px-2 py-1 text-11 text-placeholder">No chats yet</p>
                  ) : (
                    group.items.map((chat) => (
                      <div
                        key={chat.id}
                        className={cn(
                          "group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-12",
                          chat.id === activeChat?.id ? "bg-layer-2 text-primary" : "text-secondary hover:bg-layer-1"
                        )}
                      >
                        {renamingChatId === chat.id ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (renameDraft.trim()) {
                                updateChat(chat.id, (c) => ({ ...c, title: renameDraft.trim().slice(0, 60) }));
                              }
                              setRenamingChatId(null);
                            }}
                            className="flex flex-1 items-center gap-1"
                          >
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              className="h-6 flex-1 rounded border border-subtle bg-layer-1 px-1.5 text-12 text-primary outline-none"
                            />
                            <button type="submit" className="text-11 text-accent-primary">
                              Save
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => selectChat(chat)}
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                            >
                              <span className="truncate">{chat.title}</span>
                              <span className="shrink-0 text-11 text-tertiary">{formatAge(chat.updatedAt)}</span>
                            </button>
                            <div className="flex shrink-0 items-center gap-0.5 opacity-70 group-hover:opacity-100">
                              <button
                                type="button"
                                aria-label={`Rename ${chat.title}`}
                                onClick={() => {
                                  setRenamingChatId(chat.id);
                                  setRenameDraft(chat.title);
                                }}
                                className="rounded p-1 text-tertiary hover:bg-layer-1 hover:text-primary"
                              >
                                <Pencil className="size-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${chat.title}`}
                                onClick={() => deleteChat(chat.id)}
                                className="rounded p-1 text-tertiary hover:bg-layer-1 hover:text-danger-primary"
                              >
                                <Trash2 className="size-3" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Context meter + Compact control */}
          <div className="flex items-center gap-2 rounded-md border border-subtle bg-layer-1 px-2 py-1 text-11">
            <span className="text-tertiary">Context</span>
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-surface-2">
              <div
                className={cn(
                  "h-full transition-all",
                  contextPct >= 95 ? "bg-danger-primary" : warnContext ? "bg-warning-primary" : "bg-accent-primary"
                )}
                style={{ width: `${Math.max(4, contextPct)}%` }}
              />
            </div>
            <span className={cn("font-mono", warnContext ? "text-warning-primary" : "text-secondary")}>
              {contextPct}%
            </span>
            {turns.length >= 2 && (
              <button
                type="button"
                disabled={compacting}
                onClick={() => void compactChat(activeChat!.id)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-accent-primary hover:bg-surface-1 disabled:opacity-50"
              >
                <Minimize2 className="size-3" aria-hidden="true" />
                {compacting ? "..." : "Compact"}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => startNewChat(selectedProjectId || "auto")}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-12 text-secondary hover:bg-layer-1 hover:text-primary"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">New chat</span>
          </button>
        </div>
      </div>

      {/* Start canvas (Linear-minimal) OR multi-turn conversation */}
      {!hasConversation ? (
        <div className="flex flex-1 flex-col items-center justify-center px-4 pb-16">
          <div className="w-full max-w-[660px] space-y-4">
            <div className="flex justify-center">
              <div className="flex size-10 items-center justify-center rounded-xl border border-subtle bg-surface-1 text-secondary">
                <Bot className="size-5" aria-hidden="true" />
              </div>
            </div>

            {promptBox(false)}

            <div className="divide-y divide-subtle/60 px-1">
              {QUICK_ROWS.map((row) => (
                <button
                  key={row.label}
                  type="button"
                  onClick={() => void sendPrompt(row.prompt)}
                  className="flex w-full items-center justify-between gap-4 py-2 text-left text-13 text-secondary transition-colors hover:text-primary"
                >
                  <span className="truncate">{row.label}</span>
                  <span className="shrink-0 text-12 text-tertiary">{row.tag}</span>
                </button>
              ))}
              {chats
                .filter((c) => c.turns.length > 0)
                .slice(0, 3)
                .map((chat) => (
                  <button
                    key={chat.id}
                    type="button"
                    onClick={() => selectChat(chat)}
                    className="flex w-full items-center justify-between gap-4 py-2 text-left text-13 text-secondary transition-colors hover:text-primary"
                  >
                    <span className="truncate">{chat.title}</span>
                    <span className="shrink-0 text-12 text-tertiary">{formatAge(chat.updatedAt)}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-between gap-5 px-4 py-4">
          <div className="space-y-5">
            {activeChat?.compactedSummary && (
              <div className="rounded-lg border border-subtle bg-layer-1 px-3 py-2 text-12">
                <button
                  type="button"
                  onClick={() => setCompactedExpanded((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left font-medium text-secondary hover:text-primary"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Minimize2 className="size-3 text-accent-primary" aria-hidden="true" />
                    Compacted earlier context in memory
                  </span>
                  <ChevronDown
                    className={cn("size-3.5 transition-transform", compactedExpanded && "rotate-180")}
                    aria-hidden="true"
                  />
                </button>
                {compactedExpanded && (
                  <p className="mt-2 border-t border-subtle pt-2 text-11 whitespace-pre-line text-tertiary">
                    {activeChat.compactedSummary}
                  </p>
                )}
              </div>
            )}

            {turns.map((turn, idx) => {
              const res = turn.response;
              return (
                <div key={turn.id} className="space-y-3">
                  {/* User prompt bubble with Fork & Rewind controls */}
                  <div className="flex flex-col items-end gap-1">
                    <div className="max-w-[85%] rounded-xl bg-layer-1 px-3.5 py-2 text-13 text-primary">
                      {turn.prompt}
                    </div>
                    {!turn.loading && (
                      <div className="flex items-center gap-2 pr-1 text-11 text-tertiary">
                        <button
                          type="button"
                          onClick={() => forkFromTurn(idx)}
                          className="inline-flex items-center gap-1 hover:text-primary"
                        >
                          <GitFork className="size-3" aria-hidden="true" />
                          Fork
                        </button>
                        <button
                          type="button"
                          onClick={() => rewindToTurn(idx)}
                          className="inline-flex items-center gap-1 hover:text-primary"
                        >
                          <RotateCcw className="size-3" aria-hidden="true" />
                          Rewind
                        </button>
                      </div>
                    )}
                  </div>

                  {turn.loading && (
                    <div className="flex items-center gap-2 text-13 text-tertiary">
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Thinking...
                    </div>
                  )}

                  {turn.error && (
                    <div className="space-y-2 rounded-xl border border-subtle bg-surface-1 p-3.5 text-13">
                      <p className="text-secondary">{turn.error}</p>
                      <button
                        type="button"
                        onClick={() => loadSampleInTurn(turn.id)}
                        className="text-12 font-medium text-accent-primary hover:underline"
                      >
                        Load sample project + risk plan instead
                      </button>
                    </div>
                  )}

                  {res && "mode" in res && res.mode === "compact_required" && (
                    <div className="border-warning-primary/40 space-y-2.5 rounded-xl border bg-surface-1 p-4 text-13">
                      <p className="font-semibold text-primary">{res.summary}</p>
                      <AgentProse content={res.reply} />
                      <Button
                        type="button"
                        variant="primary"
                        size="base"
                        disabled={submitting}
                        onClick={() => void sendPrompt(turn.prompt, { autoCompact: true })}
                      >
                        Compact context & retry
                      </Button>
                    </div>
                  )}

                  {res && "mode" in res && res.mode === "refusal" && (
                    <div className="rounded-xl border border-subtle bg-surface-1 px-4 py-3 text-13 text-secondary">
                      {res.reply}
                    </div>
                  )}

                  {res && "mode" in res && res.mode === "clarify" && (
                    <AgentClarifyCard
                      summary={res.summary}
                      reply={res.reply}
                      questions={res.questions}
                      submittedAnswer={turn.clarifySubmittedAnswer}
                      onSubmitOptions={(answer) => void sendPrompt(answer, { clarifySourceTurnId: turn.id })}
                    />
                  )}

                  {res && "mode" in res && res.mode === "guide" && (
                    <div className="space-y-3 rounded-xl border border-subtle bg-surface-1 p-4 text-13">
                      <p className="font-semibold text-primary">{res.summary}</p>
                      <AgentProse content={res.reply} />
                      {res.highlights.length > 0 && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {res.highlights.map((h) => (
                            <div key={h.title} className="rounded-lg bg-layer-1 p-2.5">
                              <p className="font-medium text-primary">{h.title}</p>
                              <p className="mt-0.5 text-12 text-secondary">{h.detail}</p>
                              {h.path && (
                                <Link
                                  href={`/${slug}${h.path}`}
                                  className="mt-1.5 inline-flex items-center gap-1 text-12 font-medium text-accent-primary hover:underline"
                                >
                                  Open
                                  <ArrowRight className="size-3" aria-hidden="true" />
                                </Link>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                      {res.suggestedCommands.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {res.suggestedCommands.map((cmd) => (
                            <button
                              key={cmd}
                              type="button"
                              onClick={() => void sendPrompt(cmd)}
                              className="rounded-md border border-subtle bg-layer-1 px-2.5 py-1 text-12 text-secondary hover:text-primary"
                            >
                              {cmd}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {res && "mode" in res && res.mode === "plan" && (
                    <AgentPlanCard
                      slug={slug}
                      summary={res.summary}
                      stepsExplained={res.stepsExplained}
                      plan={res.plan}
                      execution={turn.execution}
                      applying={applyingTurnId === turn.id}
                      onChangePlan={(nextPlan) => updateTurnPlan(turn.id, nextPlan)}
                      onApply={(finalPlan) => void applyTurnPlan(turn, finalPlan)}
                    />
                  )}
                </div>
              );
            })}
          </div>

          <div className="sticky bottom-3 bg-canvas pt-2">{promptBox(true)}</div>
        </div>
      )}
    </div>
  );
});
