// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Operator alerts by email (through the auth object's mailer: Resend or Gmail), and the hourly checks that raise them: usage against the
// Cloudflare free-plan limits, and error spikes. Each alert is sent at most once per UTC day
// per key, and at most MAX_ALERTS_PER_DAY a day in total, so a stuck problem cannot use up the
// email quota that sign-in links share. Sent alerts are marked in R2 under backups/alerts/,
// which the backups lifecycle rule clears after 14 days.

import type { TMailer } from "../auth/mailer";
import { authStub } from "../auth/stub";
import type { Env } from "../env";
import { utcDay } from "./backup";

export const MAX_ALERTS_PER_DAY = 10;
const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";

export type TOpsDeps = { fetch: typeof fetch; now: () => Date; mailer?: TMailer };
export const defaultDeps = (): TOpsDeps => ({ fetch: (input, init) => fetch(input, init), now: () => new Date() });

export type TAlertResult = "sent" | "duplicate" | "daily_cap" | "not_configured";

export const sendAlert = async (
  env: Env,
  key: string,
  subject: string,
  text: string,
  deps: TOpsDeps
): Promise<TAlertResult> => {
  const day = utcDay(deps.now());
  const prefix = `backups/alerts/${day}/`;
  const marker = `${prefix}${key.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  if (await env.FILES.head(marker)) return "duplicate";
  const sentToday = await env.FILES.list({ prefix, limit: MAX_ALERTS_PER_DAY });
  if (sentToday.objects.length >= MAX_ALERTS_PER_DAY) {
    console.error(`[alert] daily cap reached; not sent: ${subject}`);
    return "daily_cap";
  }
  if (!env.ALERT_EMAIL_TO) {
    console.error(`[alert] ALERT_EMAIL_TO is not set; not sent: ${subject}\n${text}`);
    return "not_configured";
  }
  // The auth object sends it: it holds the Gmail sender that production mail uses.
  const mailer: TMailer =
    deps.mailer ??
    (async (mail) => {
      const result = await authStub(env).sendOperatorMail(mail);
      if (!result.ok) throw new Error(`alert email not sent: ${result.code}`);
    });
  await mailer({
    to: env.ALERT_EMAIL_TO,
    subject: `[Friday] ${subject}`,
    text: `${text}\n\nWhat to do: docs/operations.md, "Alerts".`,
  });
  // Marked only after sending, so a failed send is retried by the next check.
  await env.FILES.put(marker, JSON.stringify({ subject, sentAt: deps.now().toISOString() }));
  return "sent";
};

// GraphQL Analytics

type TGraphqlResult = { data?: { viewer?: { accounts?: Record<string, unknown>[] } }; errors?: { message: string }[] };

/** One dataset of the account's analytics; throws with the API's message on any error. */
export const queryAnalytics = async (
  env: Env,
  deps: TOpsDeps,
  query: string,
  variables: Record<string, string>
): Promise<Record<string, unknown>> => {
  const response = await deps.fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { accountTag: env.CF_ACCOUNT_ID, ...variables } }),
  });
  if (!response.ok) throw new Error(`analytics API responded ${response.status}`);
  const result = (await response.json()) as TGraphqlResult;
  if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join("; "));
  const account = result.data?.viewer?.accounts?.[0];
  if (!account) throw new Error("analytics API returned no account (check CF_ACCOUNT_ID and the token's account)");
  return account;
};

type TGroup = { sum?: Record<string, number>; max?: Record<string, number>; dimensions?: Record<string, string> };

const groups = (account: Record<string, unknown>, dataset: string) => (account[dataset] ?? []) as TGroup[];
const total = (list: TGroup[], field: string, kind: "sum" | "max" = "sum") =>
  list.reduce((acc, group) => acc + Number(group[kind]?.[field] ?? 0), 0);

const accountQuery = (args: string, body: string) => `query Usage($accountTag: string!, ${args}) {
  viewer { accounts(filter: { accountTag: $accountTag }) { ${body} } }
}`;

// R2 operations that are billed as class B (reads); deletes and aborts are free; the rest are class A.
const R2_CLASS_B = new Set([
  "GetObject",
  "HeadObject",
  "HeadBucket",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);
const R2_FREE = new Set(["DeleteObject", "DeleteObjects", "DeleteBucket", "AbortMultipartUpload"]);

const r2Operations = (list: TGroup[], wanted: "A" | "B") =>
  list
    .filter((group) => {
      const action = group.dimensions?.actionType ?? "";
      if (R2_FREE.has(action)) return false;
      return wanted === "B" ? R2_CLASS_B.has(action) : !R2_CLASS_B.has(action);
    })
    .reduce((acc, group) => acc + Number(group.sum?.requests ?? 0), 0);

export type TUsageMetric = {
  key: string;
  label: string;
  /** The free-plan allowance this is measured against. */
  limit: number;
  unit: string;
  period: "today" | "this month" | "in total";
  dataset: string;
  query: string;
  read: (account: Record<string, unknown>) => number;
};

/** Workers Free plan allowances (developers.cloudflare.com, checked November 2026). */
export const USAGE_METRICS: TUsageMetric[] = [
  {
    key: "worker-requests",
    label: "Worker requests",
    limit: 100_000,
    unit: "requests",
    period: "today",
    dataset: "workersInvocationsAdaptive",
    query: accountQuery(
      "$dayStart: Time!",
      "workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $dayStart }) { sum { requests } }"
    ),
    read: (account) => total(groups(account, "workersInvocationsAdaptive"), "requests"),
  },
  {
    key: "do-requests",
    label: "Durable Object requests",
    limit: 100_000,
    unit: "requests",
    period: "today",
    dataset: "durableObjectsInvocationsAdaptiveGroups",
    query: accountQuery(
      "$day: Date!",
      "durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date_geq: $day }) { sum { requests } }"
    ),
    read: (account) => total(groups(account, "durableObjectsInvocationsAdaptiveGroups"), "requests"),
  },
  {
    key: "do-duration",
    label: "Durable Object duration",
    limit: 13_000,
    unit: "GB-s",
    period: "today",
    dataset: "durableObjectsPeriodicGroups",
    query: accountQuery(
      "$day: Date!",
      "durableObjectsPeriodicGroups(limit: 10000, filter: { date_geq: $day }) { sum { activeTime } }"
    ),
    // activeTime is in microseconds; duration is billed at 128 MB.
    read: (account) => (total(groups(account, "durableObjectsPeriodicGroups"), "activeTime") / 1e6) * 0.128,
  },
  {
    key: "do-rows-read",
    label: "Durable Object SQL rows read",
    limit: 5_000_000,
    unit: "rows",
    period: "today",
    dataset: "durableObjectsPeriodicGroups",
    query: accountQuery(
      "$day: Date!",
      "durableObjectsPeriodicGroups(limit: 10000, filter: { date_geq: $day }) { sum { rowsRead } }"
    ),
    read: (account) => total(groups(account, "durableObjectsPeriodicGroups"), "rowsRead"),
  },
  {
    key: "do-rows-written",
    label: "Durable Object SQL rows written",
    limit: 100_000,
    unit: "rows",
    period: "today",
    dataset: "durableObjectsPeriodicGroups",
    query: accountQuery(
      "$day: Date!",
      "durableObjectsPeriodicGroups(limit: 10000, filter: { date_geq: $day }) { sum { rowsWritten } }"
    ),
    read: (account) => total(groups(account, "durableObjectsPeriodicGroups"), "rowsWritten"),
  },
  {
    key: "do-storage",
    label: "Durable Object storage",
    limit: 5_000_000_000,
    unit: "bytes",
    period: "in total",
    dataset: "durableObjectsStorageGroups",
    query: accountQuery(
      "$day: Date!",
      "durableObjectsStorageGroups(limit: 10000, filter: { date_geq: $day }) { max { storedBytes } }"
    ),
    read: (account) => total(groups(account, "durableObjectsStorageGroups"), "storedBytes", "max"),
  },
  {
    key: "r2-storage",
    label: "R2 storage",
    limit: 10_000_000_000,
    unit: "bytes",
    period: "in total",
    dataset: "r2StorageAdaptiveGroups",
    query: accountQuery(
      "$dayStart: Time!",
      "r2StorageAdaptiveGroups(limit: 1000, filter: { datetime_geq: $dayStart }) { max { payloadSize metadataSize } dimensions { bucketName } }"
    ),
    read: (account) => {
      const list = groups(account, "r2StorageAdaptiveGroups");
      return total(list, "payloadSize", "max") + total(list, "metadataSize", "max");
    },
  },
  {
    key: "r2-class-a",
    label: "R2 class A operations (writes, lists)",
    limit: 1_000_000,
    unit: "operations",
    period: "this month",
    dataset: "r2OperationsAdaptiveGroups",
    query: accountQuery(
      "$monthStart: Time!",
      "r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $monthStart }) { sum { requests } dimensions { actionType } }"
    ),
    read: (account) => r2Operations(groups(account, "r2OperationsAdaptiveGroups"), "A"),
  },
  {
    key: "r2-class-b",
    label: "R2 class B operations (reads)",
    limit: 10_000_000,
    unit: "operations",
    period: "this month",
    dataset: "r2OperationsAdaptiveGroups",
    query: accountQuery(
      "$monthStart: Time!",
      "r2OperationsAdaptiveGroups(limit: 1000, filter: { datetime_geq: $monthStart }) { sum { requests } dimensions { actionType } }"
    ),
    read: (account) => r2Operations(groups(account, "r2OperationsAdaptiveGroups"), "B"),
  },
];

export const USAGE_ALERT_RATIO = 0.7;

const periodVariables = (now: Date) => {
  const day = utcDay(now);
  return { day, dayStart: `${day}T00:00:00Z`, monthStart: `${day.slice(0, 7)}-01T00:00:00Z` };
};

const formatNumber = (value: number) => Math.round(value).toLocaleString("en-US");

export type TUsageReport = { metric: string; value: number; limit: number; ratio: number }[];

/** Compares usage with each free-plan allowance and alerts above 70%. */
export const checkUsage = async (env: Env, deps: TOpsDeps) => {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN)
    return { skipped: "CF_ACCOUNT_ID or CF_ANALYTICS_TOKEN not set" as const };
  const variables = periodVariables(deps.now());
  const report: TUsageReport = [];
  const failures: string[] = [];
  for (const metric of USAGE_METRICS) {
    try {
      // One query per metric: a renamed field breaks only its own check.
      // oxlint-disable-next-line no-await-in-loop -- few queries, and failures are isolated
      const account = await queryAnalytics(env, deps, metric.query, variables);
      const value = metric.read(account);
      report.push({ metric: metric.key, value, limit: metric.limit, ratio: value / metric.limit });
      if (value / metric.limit > USAGE_ALERT_RATIO) {
        // oxlint-disable-next-line no-await-in-loop -- at most one email per limit per day
        await sendAlert(
          env,
          `usage-${metric.key}`,
          `${metric.label} at ${Math.round((value / metric.limit) * 100)}% of the free plan`,
          `${metric.label}: ${formatNumber(value)} ${metric.unit} ${metric.period}, of ${formatNumber(metric.limit)} on the Workers Free plan.`,
          deps
        );
      }
    } catch (error) {
      failures.push(`${metric.key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) {
    await sendAlert(
      env,
      "usage-check-failing",
      "Usage check is failing",
      `These usage checks could not run, so their limits are not watched:\n\n${failures.join("\n")}`,
      deps
    );
  }
  return { report, failures };
};

const ERROR_QUERY = accountQuery(
  "$hourStart: Time!, $dayStart: Time!",
  `lastHour: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $hourStart }) { sum { requests errors } }
   lastDay: workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $dayStart }) { sum { requests errors } }`
);

export const ERROR_SPIKE_MIN_ERRORS = 20;

/** True when the last hour's errors are a spike: enough of them, and a high or unusual rate. */
export const isErrorSpike = (hour: { requests: number; errors: number }, day: { requests: number; errors: number }) => {
  if (hour.errors < ERROR_SPIKE_MIN_ERRORS) return false;
  const hourRate = hour.errors / Math.max(hour.requests, 1);
  const dayRate = day.errors / Math.max(day.requests, 1);
  return hourRate > 0.05 || hourRate > 3 * dayRate;
};

/** Compares the last hour's Worker errors with the last 24 hours. */
export const checkErrors = async (env: Env, deps: TOpsDeps) => {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN)
    return { skipped: "CF_ACCOUNT_ID or CF_ANALYTICS_TOKEN not set" as const };
  const now = deps.now().getTime();
  const account = await queryAnalytics(env, deps, ERROR_QUERY, {
    hourStart: new Date(now - 60 * 60 * 1000).toISOString(),
    dayStart: new Date(now - 24 * 60 * 60 * 1000).toISOString(),
  });
  const hour = {
    requests: total(groups(account, "lastHour"), "requests"),
    errors: total(groups(account, "lastHour"), "errors"),
  };
  const day = {
    requests: total(groups(account, "lastDay"), "requests"),
    errors: total(groups(account, "lastDay"), "errors"),
  };
  const spike = isErrorSpike(hour, day);
  if (spike) {
    await sendAlert(
      env,
      "error-spike",
      "Error spike",
      `Last hour: ${hour.errors} errors in ${hour.requests} requests. Last 24 hours: ${day.errors} in ${day.requests}.`,
      deps
    );
  }
  return { hour, day, spike };
};
