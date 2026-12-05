// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

const DAY = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;

type TSample = { day: string; totals: { points: string; completed_points: string } };
type TSprintDates = { start_date: string | null; end_date: string | null };

const remainingOf = (sample: TSample) => Number(sample.totals.points) - Number(sample.totals.completed_points);

export type TBurnPoint = { day: string; remaining: number; /** 0 (left) to 1 (right). */ x: number };

/**
 * Where each daily snapshot sits on the burndown, and the ideal line. With a sprint's start and end
 * dates, snapshots sit by date and the ideal line runs from the scope on the first snapshot down to
 * zero on the last day. Without dates (the whole project) they are spaced evenly and there is no
 * ideal line.
 */
export function burndown(samples: TSample[], sprint?: TSprintDates) {
  const start = sprint?.start_date ? dayNumber(sprint.start_date) : null;
  const end = sprint?.end_date ? dayNumber(sprint.end_date) : null;
  const dated = start !== null && end !== null && end > start;
  const points: TBurnPoint[] = samples.map((sample, index) => ({
    day: sample.day,
    remaining: remainingOf(sample),
    x: dated
      ? Math.min(1, Math.max(0, (dayNumber(sample.day) - start) / (end - start)))
      : samples.length > 1
        ? index / (samples.length - 1)
        : 0,
  }));
  const scope = samples.length > 0 ? Number(samples[0]!.totals.points) : 0;
  return { points, ideal: dated && scope > 0 ? { from: scope, to: 0 } : null, dated };
}

/** Points left and the pace needed to finish by the sprint's last day (null once it has ended). */
export function sprintPace(remaining: number, endDate: string | null, today: string) {
  if (!endDate) return null;
  const daysLeft = dayNumber(endDate) - dayNumber(today) + 1;
  if (daysLeft <= 0) return null;
  return { daysLeft, perDay: remaining / daysLeft };
}
