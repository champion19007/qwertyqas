// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Reports cards about how long finished work took, from the last 90 days of completed items.
import { useState } from "react";
import { leadTimeBuckets, type TInsights } from "./insights-charts";
import { ChartCard, SprintNotice, TableToggle } from "./sprint-cards";

const DAY = 86_400;
const WINDOW = 90 * DAY;
const date = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** Each finished item as a dot: when it was done (across) and how many days it took (up), with median and 85% lines. */
export function LeadTimeScatterCard({ insights }: { insights: TInsights }) {
  const [asTable, setAsTable] = useState(false);
  const items = insights.completed_items;
  const now = Math.max(Date.now() / 1000, ...items.map((item) => item.completed_at));
  const start = now - WINDOW;
  const { median, p85 } = insights.lead_time;
  const maximum = Math.max(1, p85 ?? 0, ...items.map((item) => item.lead_days));
  const x = (seconds: number) => 40 + Math.max(0, (seconds - start) / WINDOW) * 670;
  const y = (days: number) => 190 - (days / maximum) * 160;
  // Median labelled on the left, 85% on the right, so equal values never overlap.
  const marker = (value: number | null, label: string, left: boolean) =>
    value === null ? null : (
      <g>
        <line x1="40" x2="710" y1={y(value)} y2={y(value)} stroke="currentColor" strokeDasharray="6 5" opacity=".6" />
        <text
          x={left ? 44 : 706}
          y={y(value) - 4}
          textAnchor={left ? "start" : "end"}
          fill="currentColor"
          fontSize="11"
        >
          {label} {value} d
        </text>
      </g>
    );
  return (
    <ChartCard
      title="Lead time scatter"
      note={
        <>
          Last 90 days · created → done · <b className="text-primary">{items.length}</b> items · median{" "}
          <b className="text-primary">{median ?? "–"} d</b> · 85% within <b className="text-primary">{p85 ?? "–"} d</b>
        </>
      }
    >
      {items.length === 0 ? (
        <SprintNotice>Nothing was finished in the last 90 days.</SprintNotice>
      ) : asTable ? (
        <div className="max-h-64 overflow-auto">
          <table className="text-left text-12">
            <thead className="text-secondary">
              <tr>
                <th className="font-normal py-1 pr-4">Item</th>
                <th className="font-normal py-1 pr-4">Done</th>
                <th className="font-normal py-1">Lead time</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.key}>
                  <td className="py-0.5 pr-4">
                    {item.key} · {item.name}
                  </td>
                  <td className="py-0.5 pr-4">{date(item.completed_at)}</td>
                  <td className="py-0.5">{item.lead_days} d</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <svg
          className="h-auto w-full text-secondary"
          viewBox="0 0 750 240"
          role="img"
          aria-label={`Lead time of ${items.length} items finished in the last 90 days`}
        >
          {[0, 0.5, 1].map((fraction) => (
            <g key={fraction}>
              <line
                x1="40"
                x2="710"
                y1={190 - fraction * 160}
                y2={190 - fraction * 160}
                stroke="currentColor"
                opacity=".15"
              />
              <text x="30" y={194 - fraction * 160} textAnchor="end" fill="currentColor" fontSize="11">
                {Math.round(maximum * fraction * 10) / 10}
              </text>
            </g>
          ))}
          {marker(median, "median", true)}
          {marker(p85, "85%", false)}
          {items.map((item) => (
            <circle
              key={item.key}
              cx={x(item.completed_at)}
              cy={y(item.lead_days)}
              r="4.5"
              fill="var(--bg-accent-primary)"
              stroke="var(--bg-surface-1)"
              strokeWidth="2"
            >
              <title>
                {item.key} · {item.name}: {item.lead_days} d, done {date(item.completed_at)}
              </title>
            </circle>
          ))}
          <text x="40" y="222" fill="currentColor" fontSize="11">
            {date(start)}
          </text>
          <text x="710" y="222" textAnchor="end" fill="currentColor" fontSize="11">
            {date(now)}
          </text>
        </svg>
      )}
      {items.length > 0 && (
        <TableToggle asTable={asTable} onToggle={() => setAsTable(!asTable)} span={`${items.length} items`} />
      )}
    </ChartCard>
  );
}

/** How many finished items took each range of days. */
export function LeadTimeDistributionCard({ insights }: { insights: TInsights }) {
  const buckets = leadTimeBuckets(insights.completed_items);
  const max = Math.max(1, ...buckets.map((bucket) => bucket.count));
  return (
    <ChartCard title="Lead time distribution" note="Last 90 days · finished items by days from created to done">
      {insights.completed_items.length === 0 ? (
        <SprintNotice>Nothing was finished in the last 90 days.</SprintNotice>
      ) : (
        <div className="flex h-48 items-end gap-3 border-b border-subtle">
          {buckets.map((bucket) => (
            <div key={bucket.label} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <span className="text-11 text-primary">{bucket.count || ""}</span>
              <span
                className="w-full max-w-14 rounded-t-sm bg-accent-primary"
                style={{ height: `${(bucket.count / max) * 85}%` }}
                title={`${bucket.label}: ${bucket.count} items`}
              />
            </div>
          ))}
        </div>
      )}
      {insights.completed_items.length > 0 && (
        <div className="flex gap-3 text-11 text-tertiary">
          {buckets.map((bucket) => (
            <span key={bucket.label} className="flex-1 text-center">
              {bucket.label}
            </span>
          ))}
        </div>
      )}
    </ChartCard>
  );
}
