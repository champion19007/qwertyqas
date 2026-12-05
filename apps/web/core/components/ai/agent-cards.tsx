// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, Calendar, Check, Lock, Plus, ShieldAlert, Sparkles, Unlock } from "lucide-react";
import { Button } from "@plane/propel/button";
import { cn } from "@plane/utils";
import type { TAiAgentClarifyQuestion, TAiAgentExecutionResult, TAiAgentPlan, TAiPriority } from "@/edge/session";

const PRIORITY_OPTIONS: TAiPriority[] = ["urgent", "high", "medium", "low", "none"];

const priorityTone = (priority: string) => {
  switch (priority) {
    case "urgent":
      return "text-danger-primary";
    case "high":
      return "text-warning-primary";
    case "medium":
      return "text-accent-primary";
    default:
      return "text-tertiary";
  }
};

const renderInlineTokens = (text: string): React.ReactNode[] => {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(text);
  let keyIdx = 0;
  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={`b-${keyIdx}`} className="font-semibold text-primary">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code key={`c-${keyIdx}`} className="font-mono rounded bg-layer-1 px-1 py-0.5 text-12 text-primary">
          {token.slice(1, -1)}
        </code>
      );
    }
    keyIdx += 1;
    lastIndex = regex.lastIndex;
    match = regex.exec(text);
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
};

const uniqueKey = (raw: string, map: Map<string, number>) => {
  const count = (map.get(raw) ?? 0) + 1;
  map.set(raw, count);
  return `${raw.slice(0, 32)}:${count}`;
};

/** Clean, human-readable formatter for Agent prose (paragraphs, headings, lists, bold & code spans). */
export function AgentProse({ content, className }: { content: string; className?: string }) {
  const blocks = content
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const seenBlocks = new Map<string, number>();

  return (
    <div className={cn("space-y-2.5 text-13 leading-relaxed text-secondary", className)}>
      {blocks.map((block) => {
        const blockKey = uniqueKey(block, seenBlocks);
        const lines = block
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean);
        const seenLines = new Map<string, number>();
        if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0]!)) {
          return (
            <p key={blockKey} className="font-semibold text-primary">
              {lines[0]!.replace(/^#{1,3}\s+/, "")}
            </p>
          );
        }
        const isBulletList = lines.length > 0 && lines.every((l) => /^[-*•]\s+/.test(l));
        if (isBulletList) {
          return (
            <ul key={blockKey} className="list-disc space-y-1 pl-4">
              {lines.map((line) => (
                <li key={uniqueKey(line, seenLines)}>{renderInlineTokens(line.replace(/^[-*•]\s+/, ""))}</li>
              ))}
            </ul>
          );
        }
        return (
          <div key={blockKey} className="space-y-1">
            {lines.map((line) => (
              <p key={uniqueKey(line, seenLines)}>{renderInlineTokens(line)}</p>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/** Claude-style interactive clarifying questions card shown before building a tailored project plan. */
export function AgentClarifyCard({
  summary,
  reply,
  questions,
  submittedAnswer,
  onSubmitOptions,
}: {
  summary: string;
  reply: string;
  questions: TAiAgentClarifyQuestion[];
  submittedAnswer?: string;
  onSubmitOptions: (answerPrompt: string) => void;
}) {
  const [selections, setSelections] = useState<Record<string, string[]>>(() => {
    const initial: Record<string, string[]> = {};
    for (const q of questions) {
      if (!q.allowMultiple && q.options[0]) {
        initial[q.id] = [q.options[0].label];
      } else if (q.allowMultiple) {
        initial[q.id] = q.options.slice(0, 2).map((o) => o.label);
      } else {
        initial[q.id] = [];
      }
    }
    return initial;
  });
  const [customNote, setCustomNote] = useState("");

  const toggleOption = (q: TAiAgentClarifyQuestion, label: string) => {
    if (submittedAnswer) return;
    setSelections((prev) => {
      const current = prev[q.id] ?? [];
      if (!q.allowMultiple) {
        return { ...prev, [q.id]: [label] };
      }
      const exists = current.includes(label);
      return {
        ...prev,
        [q.id]: exists ? current.filter((item) => item !== label) : [...current, label],
      };
    });
  };

  const handleConfirm = () => {
    const chosenLabels = questions.flatMap((q) => selections[q.id] ?? []);
    const note = customNote.trim();
    const parts = [`Selected options: ${chosenLabels.join(", ")}`];
    if (note) parts.push(`Additional requirements: ${note}`);
    onSubmitOptions(parts.join(". "));
  };

  return (
    <div className="space-y-3.5 rounded-xl border border-subtle bg-surface-1 p-4 text-13">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-accent-primary" aria-hidden="true" />
        <p className="font-semibold text-primary">{summary}</p>
      </div>
      <AgentProse content={reply} />

      <div className="space-y-3">
        {questions.map((q) => {
          const picked = selections[q.id] ?? [];
          return (
            <div key={q.id} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-12 font-medium text-primary">{q.question}</p>
                <span className="text-11 text-tertiary">{q.allowMultiple ? "Multi-select" : "Pick one"}</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {q.options.map((opt) => {
                  const active = picked.includes(opt.label);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={Boolean(submittedAnswer)}
                      onClick={() => toggleOption(q, opt.label)}
                      className={cn(
                        "flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors",
                        active
                          ? "border-accent-primary bg-accent-primary/10 text-primary"
                          : "border-subtle bg-layer-1 text-secondary hover:border-strong hover:text-primary",
                        submittedAnswer && "cursor-default opacity-80"
                      )}
                    >
                      <span className="flex w-full items-center justify-between gap-2 text-12 font-medium">
                        <span>{opt.label}</span>
                        {active && <Check className="size-3.5 shrink-0 text-accent-primary" aria-hidden="true" />}
                      </span>
                      {opt.description && <span className="mt-0.5 text-11 text-tertiary">{opt.description}</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {!submittedAnswer ? (
        <div className="flex flex-col gap-2 border-t border-subtle pt-3 sm:flex-row sm:items-center">
          <input
            type="text"
            value={customNote}
            onChange={(e) => setCustomNote(e.target.value)}
            placeholder="Optional project name or extra note..."
            className="focus:border-accent-primary h-8 flex-1 rounded-lg border border-subtle bg-layer-1 px-2.5 text-12 text-primary outline-none"
          />
          <Button type="button" variant="primary" size="base" onClick={handleConfirm}>
            Build plan
          </Button>
        </div>
      ) : (
        <p className="border-t border-subtle pt-2 text-11 text-tertiary">{submittedAnswer}</p>
      )}
    </div>
  );
}

/** Interactive workspace execution plan card with inline project/cycle/item customization before Apply. */
export function AgentPlanCard({
  slug,
  summary,
  stepsExplained,
  plan,
  execution,
  applying,
  onChangePlan,
  onApply,
}: {
  slug: string;
  summary: string;
  stepsExplained?: string[];
  plan: TAiAgentPlan;
  execution?: TAiAgentExecutionResult;
  applying: boolean;
  onChangePlan: (nextPlan: TAiAgentPlan) => void;
  onApply: (finalPlan: TAiAgentPlan) => void;
}) {
  const [excludedItemRefs, setExcludedItemRefs] = useState<Record<string, boolean>>({});
  const [excludedRiskIdx, setExcludedRiskIdx] = useState<Record<number, boolean>>({});
  const [newTaskName, setNewTaskName] = useState("");
  const locked = Boolean(execution);

  const toggleItem = (ref: string) => {
    if (locked) return;
    setExcludedItemRefs((prev) => ({ ...prev, [ref]: !prev[ref] }));
  };

  const toggleVisibility = () => {
    if (locked || plan.project.mode !== "create") return;
    const nextNetwork: 0 | 2 = plan.project.network === 0 ? 2 : 0;
    onChangePlan({
      ...plan,
      project: { ...plan.project, network: nextNetwork },
    });
  };

  const toggleStarterCycle = () => {
    if (locked) return;
    if (plan.cycle) {
      onChangePlan({ ...plan, cycle: null });
    } else {
      const today = new Date().toISOString().slice(0, 10);
      const twoWeeks = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      onChangePlan({
        ...plan,
        cycle: { name: "Sprint 1", start_date: today, end_date: twoWeeks },
      });
    }
  };

  const updateProjectName = (name: string) => {
    if (locked || plan.project.mode !== "create") return;
    onChangePlan({ ...plan, project: { ...plan.project, name } });
  };

  const updateItemPriority = (ref: string, priority: TAiPriority) => {
    if (locked) return;
    const updatedItems = plan.items.map((item) => {
      if (item.ref !== ref) return item;
      return {
        ref: item.ref,
        name: item.name,
        description: item.description,
        description_html: item.description_html,
        priority,
        labels: item.labels,
        target_date: item.target_date,
      };
    });
    onChangePlan({ ...plan, items: updatedItems });
  };

  const addCustomTask = () => {
    const trimmed = newTaskName.trim();
    if (!trimmed || locked) return;
    const nextRef = `p${plan.items.length + 1}`;
    onChangePlan({
      ...plan,
      items: [
        ...plan.items,
        {
          ref: nextRef,
          name: trimmed,
          description: trimmed,
          description_html: `<p>${trimmed}</p>`,
          priority: "medium",
          labels: [],
          target_date: null,
        },
      ],
    });
    setNewTaskName("");
  };

  const activeItems = plan.items.filter((item) => !excludedItemRefs[item.ref]);
  const keptRefs = new Set(activeItems.map((i) => i.ref));
  const filteredPlan: TAiAgentPlan = {
    ...plan,
    items: activeItems,
    relations: plan.relations.filter((r) => keptRefs.has(r.itemRef) && keptRefs.has(r.relatedRef)),
    risks: plan.risks
      .filter((_, idx) => !excludedRiskIdx[idx])
      .map((risk) => ({
        title: risk.title,
        description: risk.description,
        likelihood: risk.likelihood,
        impact: risk.impact,
        status: risk.status,
        linkedItemRef: risk.linkedItemRef && keptRefs.has(risk.linkedItemRef) ? risk.linkedItemRef : null,
      })),
  };

  const isPrivate = plan.project.mode === "create" && plan.project.network === 0;

  return (
    <div className="space-y-3 rounded-xl border border-subtle bg-surface-1 p-4 text-13">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {plan.project.mode === "create" && !locked ? (
            <input
              type="text"
              value={plan.project.name}
              aria-label="Project name"
              onChange={(e) => updateProjectName(e.target.value)}
              className="focus:border-accent-primary max-w-[260px] min-w-0 rounded-md border border-subtle bg-layer-1 px-2 py-1 text-13 font-semibold text-primary outline-none"
            />
          ) : (
            <span className="font-semibold text-primary">{filteredPlan.project.name}</span>
          )}
          <span className="font-mono shrink-0 rounded bg-layer-1 px-1.5 py-0.5 text-11 text-tertiary">
            {filteredPlan.project.identifier}
          </span>
        </div>

        {!execution ? (
          <Button type="button" variant="primary" size="base" disabled={applying} onClick={() => onApply(filteredPlan)}>
            {applying ? "Applying..." : "Apply"}
          </Button>
        ) : (
          <span className="inline-flex items-center gap-1 text-12 font-medium text-success-primary">
            <Check className="size-3.5" aria-hidden="true" />
            Applied
          </span>
        )}
      </div>

      <p className="text-12 text-secondary">{summary}</p>

      {/* Inline creation options bar */}
      <div className="flex flex-wrap items-center gap-1.5">
        {plan.project.mode === "create" && (
          <button
            type="button"
            disabled={locked}
            onClick={toggleVisibility}
            className="inline-flex items-center gap-1 rounded-md border border-subtle bg-layer-1 px-2 py-1 text-11 text-secondary hover:text-primary disabled:opacity-70"
          >
            {isPrivate ? (
              <Lock className="size-3" aria-hidden="true" />
            ) : (
              <Unlock className="size-3" aria-hidden="true" />
            )}
            {isPrivate ? "Private" : "Workspace-wide"}
          </button>
        )}

        <button
          type="button"
          disabled={locked}
          onClick={toggleStarterCycle}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-11 transition-colors disabled:opacity-70",
            plan.cycle
              ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
              : "border-subtle bg-layer-1 text-tertiary hover:text-primary"
          )}
        >
          <Calendar className="size-3" aria-hidden="true" />
          {plan.cycle ? `${plan.cycle.name} included` : "+ Starter Cycle"}
        </button>
      </div>

      {plan.items.length > 0 && (
        <div className="space-y-1">
          {plan.items.map((item) => {
            const checked = !excludedItemRefs[item.ref];
            return (
              <div
                key={item.ref}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-layer-1",
                  !checked && "opacity-50"
                )}
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={() => toggleItem(item.ref)}
                    className="size-3.5 rounded border-strong"
                  />
                  <span className="font-mono text-11 text-tertiary">{item.ref}</span>
                  <span className="truncate text-primary">{item.name}</span>
                </label>
                {locked ? (
                  <span className={cn("shrink-0 text-11 capitalize", priorityTone(item.priority))}>
                    {item.priority}
                  </span>
                ) : (
                  <select
                    aria-label={`Priority for ${item.name}`}
                    value={item.priority}
                    onChange={(e) => updateItemPriority(item.ref, e.target.value as TAiPriority)}
                    className={cn(
                      "shrink-0 rounded border border-subtle bg-layer-1 px-1.5 py-0.5 text-11 capitalize outline-none",
                      priorityTone(item.priority)
                    )}
                  >
                    {PRIORITY_OPTIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!locked && (
        <div className="flex items-center gap-1.5 pt-0.5">
          <input
            type="text"
            value={newTaskName}
            onChange={(e) => setNewTaskName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCustomTask();
              }
            }}
            placeholder="Add another problem or task..."
            className="focus:border-accent-primary h-7 flex-1 rounded-md border border-subtle bg-layer-1 px-2 text-12 text-primary outline-none"
          />
          <button
            type="button"
            onClick={addCustomTask}
            disabled={!newTaskName.trim()}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-subtle bg-layer-1 px-2 text-11 font-medium text-secondary hover:text-primary disabled:opacity-40"
          >
            <Plus className="size-3" aria-hidden="true" />
            Add task
          </button>
        </div>
      )}

      {filteredPlan.relations.length > 0 && (
        <div className="space-y-1 border-t border-subtle pt-2 text-12 text-secondary">
          {filteredPlan.relations.map((rel) => (
            <div key={`${rel.type}:${rel.itemRef}:${rel.relatedRef}`} className="flex items-center gap-1.5">
              <span className="font-mono text-primary">{rel.itemRef}</span>
              <span className="text-tertiary">{rel.type === "blocked_by" ? "blocked by" : "relates to"}</span>
              <span className="font-mono text-primary">{rel.relatedRef}</span>
            </div>
          ))}
        </div>
      )}

      {plan.risks.length > 0 && (
        <div className="space-y-1 border-t border-subtle pt-2 text-12 text-secondary">
          {plan.risks.map((risk, idx) => {
            const included = !excludedRiskIdx[idx];
            return (
              <label
                key={risk.title}
                className={cn(
                  "flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-layer-1",
                  !included && "opacity-45"
                )}
              >
                <span className="flex items-center gap-1.5 text-primary">
                  {!locked && (
                    <input
                      type="checkbox"
                      checked={included}
                      onChange={() => setExcludedRiskIdx((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                      className="size-3 rounded border-strong"
                    />
                  )}
                  <ShieldAlert className="size-3.5 text-warning-primary" aria-hidden="true" />
                  <span>{risk.title}</span>
                </span>
                <span className="text-11 text-tertiary">
                  {risk.likelihood} / {risk.impact}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {(Boolean(plan.digitalPm?.enabled) || (plan.automations && plan.automations.length > 0)) && (
        <div className="space-y-1 border-t border-subtle pt-2 text-12 text-secondary">
          {plan.digitalPm?.enabled && (
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-primary">
                Digital PM Autopilot ({plan.digitalPm.cadence ?? "daily"})
              </span>
              <span className="text-11 text-accent-primary">Enabled</span>
            </div>
          )}
          {plan.automations?.map((rule) => (
            <div key={rule.name} className="flex items-center justify-between gap-2">
              <span className="text-primary">Automation: {rule.name}</span>
              <span className="text-11 text-tertiary">{rule.actions.length} actions</span>
            </div>
          ))}
        </div>
      )}

      {stepsExplained && stepsExplained.length > 0 && !execution && (
        <ul className="space-y-0.5 border-t border-subtle pt-2 text-11 text-tertiary">
          {stepsExplained.map((step) => (
            <li key={step}>• {step}</li>
          ))}
        </ul>
      )}

      {execution && (
        <div className="flex flex-wrap gap-3 border-t border-subtle pt-2.5 text-12">
          <Link
            href={`/${slug}/projects/${execution.project.id}/issues/`}
            className="inline-flex items-center gap-1 font-medium text-accent-primary hover:underline"
          >
            Open Work Items
            <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
          {execution.createdCycle && (
            <Link
              href={`/${slug}/projects/${execution.project.id}/cycles/`}
              className="inline-flex items-center gap-1 font-medium text-accent-primary hover:underline"
            >
              Open {execution.createdCycle.name}
              <ArrowRight className="size-3" aria-hidden="true" />
            </Link>
          )}
          <Link
            href={`/${slug}/settings/projects/${execution.project.id}/members/`}
            className="inline-flex items-center gap-1 font-medium text-accent-primary hover:underline"
          >
            Add Members
            <ArrowRight className="size-3" aria-hidden="true" />
          </Link>
        </div>
      )}
    </div>
  );
}
