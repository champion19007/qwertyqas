/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// An axios adapter that answers the UI's API calls in the browser (see routes.ts), so the
// existing services and MobX stores run unchanged on the edge backend.

import {
  AxiosError,
  AxiosHeaders,
  type AxiosAdapter,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from "axios";
// Importing these modules registers their routes.
// oxlint-disable-next-line import/no-unassigned-import
import "./account-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./checklist-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./planning-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./analytics-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./profile-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./personal-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./archive-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./view-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./search-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./estimate-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./intake-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./page-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./favorite-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./notification-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./goal-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./board-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./cost-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./epic-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./status-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./portfolio-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-item-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-pack-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-integration-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-report-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./agile-wiki-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./automation-routes";
// oxlint-disable-next-line import/no-unassigned-import
import "./recurrence-routes";
import { match, type TEdgeContext, type TEdgeRequest } from "./router";
import { EdgeHttpError } from "./session";

const warned = new Set<string>();

/** Set localStorage "qwertyqas:edge-debug" to "1" to log every call and its status. */
const debugging = () => {
  try {
    return globalThis.localStorage?.getItem("qwertyqas:edge-debug") === "1";
  } catch {
    return false;
  }
};

const toParams = (url: URL, params: unknown): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = Object.fromEntries(url.searchParams.entries());
  if (params && typeof params === "object") {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (value === undefined || value === null) continue;
      out[key] = Array.isArray(value) ? value.join(",") : String(value);
    }
  }
  return out;
};

const toBody = (data: unknown): unknown => {
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
};

/** Builds the request the routes see from an axios config. */
export const toEdgeRequest = (
  config: Pick<InternalAxiosRequestConfig, "url" | "method" | "params" | "data">
): TEdgeRequest => {
  const url = new URL(config.url ?? "/", "http://edge.invalid");
  return {
    method: (config.method ?? "get").toUpperCase(),
    path: url.pathname.replace(/\/+$/, "") || "/",
    params: toParams(url, config.params),
    body: toBody(config.data),
  };
};

/** Runs a request through the routes: [status, body]. */
export const handleEdgeRequest = async (request: TEdgeRequest, context: TEdgeContext): Promise<[number, unknown]> => {
  const found = match(request.method, request.path);
  if (!found) {
    const key = `${request.method} ${request.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, ":id")}`;
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(`[edge] not available yet: ${key}`);
    }
    return [404, { error: "not_available_yet", detail: "This feature is not available yet." }];
  }
  try {
    const data = await found.handler(request, context, found.params);
    return [request.method === "POST" ? 201 : request.method === "DELETE" ? 204 : 200, data ?? null];
  } catch (error) {
    if (error instanceof EdgeHttpError) return [error.status, error.data];
    console.error("[edge]", request.method, request.path, error);
    return [500, { error: "internal_error", detail: error instanceof Error ? error.message : String(error) }];
  }
};

export const createEdgeAdapter =
  (context: TEdgeContext): AxiosAdapter =>
  async (config) => {
    const request = toEdgeRequest(config);
    const [status, data] = await handleEdgeRequest(request, context);
    if (debugging())
      console.debug("[edge]", request.method, request.path, JSON.stringify(request.body ?? null), status, data);
    const response: AxiosResponse = {
      data,
      status,
      statusText: String(status),
      headers: new AxiosHeaders(),
      config,
      request: {},
    };
    // Same rule as axios: no validateStatus means every status resolves (the UI uses this to
    // read a 401 without triggering its sign-in redirect).
    const validate = config.validateStatus;
    if (!validate || validate(status)) return response;
    throw new AxiosError(
      `Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      {},
      response
    );
  };
