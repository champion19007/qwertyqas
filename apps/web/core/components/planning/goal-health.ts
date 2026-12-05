// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import type { ProjectGoal } from "@/services/planning.service";

export type TGoalHealth = "achieved" | "overdue" | "at_risk" | "on_track" | "no_date" | "archived";

export const GOAL_HEALTH_LABEL: Record<TGoalHealth, string> = {
  achieved: "Achieved",
  overdue: "Overdue",
  at_risk: "At risk",
  on_track: "On track",
  no_date: "No target date",
  archived: "Archived",
};

const DAY = 86_400_000;

/** Days from `today` to a "YYYY-MM-DD" date (negative once it has passed). */
export const daysUntil = (date: string, today: Date) =>
  Math.round((Date.parse(`${date}T00:00:00`) - new Date(today.toDateString()).getTime()) / DAY);

/**
 * How a goal is doing. Overdue: its target date has passed. At risk: under two weeks left and less
 * than half its linked work done. Otherwise on track.
 */
// ponytail: fixed 14-day / 50% rule; use the goal's start date and burn rate if teams find it too coarse.
export function goalHealth(goal: Pick<ProjectGoal, "status" | "target_date" | "work_items">, today: Date): TGoalHealth {
  if (goal.status === "achieved") return "achieved";
  if (goal.status === "archived") return "archived";
  if (!goal.target_date) return "no_date";
  const left = daysUntil(goal.target_date, today);
  if (left < 0) return "overdue";
  const total = goal.work_items.length;
  const done = goal.work_items.filter((item) => item.completed).length;
  if (left <= 14 && total > 0 && done / total < 0.5) return "at_risk";
  return "on_track";
}
