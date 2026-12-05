// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// The numbers Shortcut shows on each list group and kanban column: how many stories, their
// points, and how many are done.

/** An estimate's value as points; categories ("S", "M") and empty values count as 0. */
export function pointsOf(value: string | undefined): number {
  const number = Number(value);
  return value && Number.isFinite(number) && number > 0 ? number : 0;
}

/** Points and done stories over the work items a group has loaded. */
export function groupTotals(items: { done: boolean; points: number }[]): { points: number; done: number } {
  let points = 0;
  let done = 0;
  for (const item of items) {
    points += item.points;
    if (item.done) done += 1;
  }
  // Estimates may have decimals (0.5); keep sums like 0.1 + 0.2 readable.
  return { points: Math.round(points * 100) / 100, done };
}

/** "Showing 1–8 of 8 results" under a list group. */
export function resultsLabel(shown: number, total: number): string {
  if (total === 0) return "No results";
  return `Showing 1–${Math.min(shown, total)} of ${total} result${total === 1 ? "" : "s"}`;
}
