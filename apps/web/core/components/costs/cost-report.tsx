// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import { useState } from "react";
import { cn } from "@plane/utils";
import { ChartCard, Dash, TableToggle } from "@/components/insights/sprint-cards";
import { formatProjectAmount as amount } from "@/helpers/project-money";
import type { ProjectBudget, ProjectExpense } from "@/services/costs.service";
import { categoryPlan, cumulativeSpend, fromCents, largestExpenses, type TBudgetHealth } from "./cost-breakdown";

const STATUS = {
  over: { label: "Over budget", tone: "text-danger-primary", bar: "bg-danger-primary" },
  at_risk: { label: "At risk", tone: "text-warning-primary", bar: "bg-warning-primary" },
  on_track: { label: "On track", tone: "text-success-primary", bar: "bg-accent-primary" },
  no_spend: { label: "No spending yet", tone: "text-secondary", bar: "bg-accent-primary" },
} as const;

/** The headline numbers: budget, spent, remaining, and the forecast (or monthly burn without an end date). */
export function HealthCards({ budget, health }: { budget: ProjectBudget; health: TBudgetHealth }) {
  const money = (cents: number) => amount(budget.currency, fromCents(cents));
  const status = STATUS[health.status];
  const remaining = health.plannedCents - health.spentCents;
  const cards: [string, string, string?][] = [
    [
      "Budget",
      money(health.plannedCents),
      budget.end_date ? `${budget.start_date ?? "…"} to ${budget.end_date}` : undefined,
    ],
    ["Spent", money(health.spentCents), `${health.usedPct}% of the budget`],
    [
      remaining < 0 ? "Over by" : "Remaining",
      money(Math.abs(remaining)),
      health.runOutDate ? `Runs out about ${health.runOutDate} at this pace` : undefined,
    ],
    health.forecastCents !== null
      ? [
          "Forecast at end",
          money(health.forecastCents),
          health.forecastCents > health.plannedCents
            ? `${money(health.forecastCents - health.plannedCents)} over at this pace`
            : `${money(health.plannedCents - health.forecastCents)} to spare at this pace`,
        ]
      : ["Monthly burn", money(health.monthlyBurnCents), "Average per 30 days so far"],
  ];
  return (
    <section aria-label="Budget health" className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(([label, value, note]) => (
          <div key={label} className="min-w-0 rounded-lg border border-subtle bg-surface-1 p-4">
            <h2 className="text-12 text-secondary">{label}</h2>
            <p className="mt-1 text-20 font-semibold break-words text-primary tabular-nums">{value}</p>
            {note && <p className="mt-1 text-12 text-tertiary">{note}</p>}
          </div>
        ))}
      </div>
      {health.plannedCents > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-13">
            <span className={cn("font-semibold", status.tone)}>{status.label}</span>
            <span className="text-secondary">
              {health.usedPct}% spent
              {health.elapsedPct !== null && ` · ${health.elapsedPct}% of the period gone`}
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={health.usedPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Budget spent"
            className="relative h-2.5 overflow-hidden rounded-full bg-layer-2"
          >
            <div
              className={cn("h-full rounded-full", status.bar)}
              style={{ width: `${Math.min(health.usedPct, 100)}%` }}
            />
            {health.elapsedPct !== null && (
              // Where spend would be if it kept pace with time.
              <span
                className="bg-primary absolute top-0 h-full w-0.5"
                style={{ left: `${health.elapsedPct}%` }}
                title={`${health.elapsedPct}% of the period gone`}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Math.floor(Date.parse(day) / DAY_MS);

/** Cumulative spend against the budget, with the planned straight line and the forecast to the end date. */
export function SpendChart({
  budget,
  expenses,
  health,
  today,
}: {
  budget: ProjectBudget;
  expenses: ProjectExpense[];
  health: TBudgetHealth;
  today: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const points = cumulativeSpend(expenses);
  const start = budget.start_date ?? points[0]?.day ?? today;
  const lastDay = points.at(-1)?.day ?? today;
  const end = budget.end_date ?? (lastDay > today ? lastDay : today);
  const now = today > end ? end : today;
  const span = Math.max(1, dayNumber(end) - dayNumber(start));
  const top = Math.max(1, health.plannedCents, health.forecastCents ?? 0, health.spentCents) * 1.1;
  const x = (day: string) => 50 + (Math.min(Math.max(dayNumber(day) - dayNumber(start), 0), span) / span) * 660;
  const y = (cents: number) => 190 - (cents / top) * 165;
  const money = (cents: number) => amount(budget.currency, fromCents(cents));
  // A step line: flat until each day with spending, then up.
  const steps = points.reduce<string[]>(
    (line, point, index) => [
      ...line,
      `${x(point.day)},${y(index === 0 ? 0 : points[index - 1]!.cents)}`,
      `${x(point.day)},${y(point.cents)}`,
    ],
    [`${x(start)},${y(0)}`]
  );
  steps.push(`${x(now)},${y(health.spentCents)}`);
  return (
    <ChartCard
      title="Spend over time"
      note={
        <>
          Cumulative spend <b className="text-primary">{money(health.spentCents)}</b> of{" "}
          <b className="text-primary">{money(health.plannedCents)}</b>
        </>
      }
    >
      {points.length === 0 ? (
        <p className="py-6 text-center text-12 text-secondary">No expenses yet.</p>
      ) : asTable ? (
        <table className="text-left text-12">
          <thead className="text-secondary">
            <tr>
              <th className="font-normal py-1 pr-4">Date</th>
              <th className="font-normal py-1">Spent to date</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.day}>
                <td className="py-0.5 pr-4">{point.day}</td>
                <td className="py-0.5 tabular-nums">{money(point.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <svg
          className="h-auto w-full text-secondary"
          viewBox="0 0 750 240"
          role="img"
          aria-label={`Cumulative spend over ${points.length} days with expenses`}
        >
          {[0, 0.5, 1].map((fraction) => (
            <g key={fraction}>
              <line
                x1="50"
                x2="710"
                y1={190 - fraction * 165}
                y2={190 - fraction * 165}
                stroke="currentColor"
                opacity=".15"
              />
              <text x="44" y={194 - fraction * 165} textAnchor="end" fill="currentColor" fontSize="11">
                {Math.round((top * fraction) / 100).toLocaleString()}
              </text>
            </g>
          ))}
          {health.plannedCents > 0 && (
            <g>
              <line
                x1="50"
                x2="710"
                y1={y(health.plannedCents)}
                y2={y(health.plannedCents)}
                className="text-danger-primary"
                stroke="currentColor"
                strokeWidth="1.5"
                opacity=".7"
              />
              <text x="710" y={y(health.plannedCents) - 6} textAnchor="end" fill="currentColor" fontSize="11">
                Budget {money(health.plannedCents)}
              </text>
            </g>
          )}
          {budget.start_date && budget.end_date && (
            <line
              x1={x(budget.start_date)}
              y1={y(0)}
              x2={x(budget.end_date)}
              y2={y(health.plannedCents)}
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="6 5"
              opacity=".6"
            />
          )}
          {health.forecastCents !== null && now < end && (
            <line
              x1={x(now)}
              y1={y(health.spentCents)}
              x2={x(end)}
              y2={y(health.forecastCents)}
              stroke="var(--bg-accent-primary)"
              strokeWidth="2"
              strokeDasharray="3 4"
            />
          )}
          <polyline points={steps.join(" ")} fill="none" stroke="var(--bg-accent-primary)" strokeWidth="2.5" />
          {points.map((point) => (
            <circle
              key={point.day}
              cx={x(point.day)}
              cy={y(point.cents)}
              r="3.5"
              fill="var(--bg-accent-primary)"
              stroke="var(--bg-surface-1)"
              strokeWidth="2"
            >
              <title>
                {point.day}: {money(point.cents)} spent to date
              </title>
            </circle>
          ))}
          <text x="50" y="222" fill="currentColor" fontSize="11">
            {start}
          </text>
          <text x="710" y="222" textAnchor="end" fill="currentColor" fontSize="11">
            {end}
          </text>
        </svg>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-12 text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent-primary" aria-hidden="true" /> Spent to date
        </span>
        {budget.start_date && budget.end_date && (
          <span className="flex items-center gap-1.5">
            <Dash /> Planned spend
          </span>
        )}
        {health.forecastCents !== null && (
          <span className="flex items-center gap-1.5 text-accent-primary">
            <Dash /> <span className="text-secondary">Forecast at this pace</span>
          </span>
        )}
        {!budget.end_date && (
          <span className="text-tertiary">Set a budget period for the planned line and forecast.</span>
        )}
      </div>
      {points.length > 0 && (
        <TableToggle asTable={asTable} onToggle={() => setAsTable((value) => !value)} span={`${points.length} days`} />
      )}
    </ChartCard>
  );
}

/** Each category's budget against what was spent, then spending in categories without a budget. */
export function CategoryTable({ budget, expenses }: { budget: ProjectBudget; expenses: ProjectExpense[] }) {
  const rows = categoryPlan(expenses, budget.category_budgets);
  const money = (cents: number) => amount(budget.currency, fromCents(cents));
  return (
    <ChartCard
      title="Budget by category"
      note={
        budget.category_budgets.length === 0
          ? "Spending per category. Add amounts per category in Edit budget to track each one."
          : "Planned against spent, per category"
      }
    >
      {rows.length === 0 ? (
        <p className="py-6 text-center text-12 text-secondary">No categories or expenses yet.</p>
      ) : (
        <table className="w-full text-left text-13">
          <thead className="text-12 text-secondary">
            <tr>
              <th className="font-normal py-1 pr-3">Category</th>
              <th className="font-normal py-1 pr-3 text-right">Budget</th>
              <th className="font-normal py-1 pr-3 text-right">Spent</th>
              <th className="font-normal py-1 pr-3 text-right">Left</th>
              <th className="font-normal w-1/4 py-1">
                <span className="sr-only">Used</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-(--border-subtle)">
            {rows.map((row) => {
              const used = row.plannedCents ? Math.round((row.spentCents / row.plannedCents) * 100) : null;
              const left = row.plannedCents === null ? null : row.plannedCents - row.spentCents;
              return (
                <tr key={row.label}>
                  <td className="max-w-40 truncate py-2 pr-3 text-primary" title={row.label}>
                    {row.label}
                    {row.plannedCents === null && <span className="ml-1 text-12 text-tertiary">(no budget)</span>}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {row.plannedCents === null ? "—" : money(row.plannedCents)}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{money(row.spentCents)}</td>
                  <td
                    className={cn(
                      "py-2 pr-3 text-right tabular-nums",
                      left !== null && left < 0 && "text-danger-primary"
                    )}
                  >
                    {left === null ? "—" : money(left)}
                  </td>
                  <td className="py-2">
                    {used !== null && (
                      <span className="flex items-center gap-2">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-layer-2">
                          <span
                            className={cn(
                              "block h-full rounded-full",
                              used > 100 ? "bg-danger-primary" : used >= 80 ? "bg-warning-primary" : "bg-accent-primary"
                            )}
                            style={{ width: `${Math.min(used, 100)}%` }}
                          />
                        </span>
                        <span className="w-10 text-right text-12 text-secondary tabular-nums">{used}%</span>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </ChartCard>
  );
}

/** The biggest single expenses, where the money went. */
export function LargestExpenses({ budget, expenses }: { budget: ProjectBudget; expenses: ProjectExpense[] }) {
  const list = largestExpenses(expenses);
  return (
    <ChartCard title="Largest expenses" note="The five biggest single costs">
      {list.length === 0 ? (
        <p className="py-6 text-center text-12 text-secondary">No expenses yet.</p>
      ) : (
        <ul className="divide-y divide-(--border-subtle) text-13">
          {list.map((expense) => (
            <li key={expense.id} className="flex items-baseline justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate text-primary">{expense.description}</span>
                <span className="text-12 text-tertiary">
                  {expense.spent_on}
                  {expense.category && ` · ${expense.category}`}
                </span>
              </span>
              <span className="shrink-0 text-primary tabular-nums">{amount(budget.currency, expense.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </ChartCard>
  );
}
