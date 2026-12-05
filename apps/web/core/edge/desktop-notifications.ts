/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Desktop notifications on the edge backend: when new in-app notifications arrive while the tab
// is in the background, the browser shows them. Off until the person turns it on in Settings >
// Notifications (which asks the browser's permission). Each notification is tagged with its id,
// so several open tabs show it once.

import type { TRow } from "@plane/edge-sync";
import { rows } from "./router";
import { scope } from "./routes";
import type { TEdgeContext } from "./router";

const ENABLED_KEY = "qwertyqas:desktop-notifications";
const seenKey = (slug: string) => `qwertyqas:desktop-notifications:seen:${slug}`;
/** At most this many at once; more read as "and N more". */
const MAX_SHOWN = 3;

const storage = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

const supported = () => typeof globalThis.Notification === "function";

export const desktopNotificationsEnabled = () =>
  supported() && Notification.permission === "granted" && storage()?.getItem(ENABLED_KEY) === "1";

/** Turns them on (asking the browser first) or off; answers whether they are on now. */
export const setDesktopNotifications = async (on: boolean): Promise<boolean> => {
  if (on) {
    if (!supported()) return false;
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") return false;
  }
  try {
    storage()?.setItem(ENABLED_KEY, on ? "1" : "0");
  } catch {
    // Storage blocked: the choice holds until the page reloads.
  }
  return on;
};

const FIELD_TITLES: Record<string, string> = {
  comment: "New comment",
  assignees: "Assignees changed",
  state: "State changed",
  priority: "Priority changed",
  target_date: "Due date changed",
  start_date: "Start date changed",
  name: "Title changed",
  description: "Description changed",
  labels: "Labels changed",
};

/** What one notification says: its title, and the work item it is about. */
export const describeNotification = (row: TRow) => ({
  title:
    row.is_mention === 1
      ? "You were mentioned"
      : row.verb === "created"
        ? "New work item"
        : (FIELD_TITLES[String(row.field)] ?? "Work item updated"),
  body: `${String(row.project_identifier ?? "")}-${String(row.item_sequence ?? "")} ${String(row.item_name ?? "")}`,
});

/** Shows this person's unread notifications that arrived since the last ones shown. */
export const showDesktopNotifications = async (context: TEdgeContext, slug: string) => {
  if (!desktopNotificationsEnabled()) return;
  const s = await scope(context, slug);
  const store = storage();
  const since = Number(store?.getItem(seenKey(slug)) ?? NaN);
  const fresh = await rows(
    s.copy,
    `SELECT n.*, w.name AS item_name, w.sequence_id AS item_sequence, p.identifier AS project_identifier
     FROM notifications n JOIN work_items w ON w.id = n.work_item_id JOIN projects p ON p.id = n.project_id
     WHERE n.receiver_id = ? AND n.read_at IS NULL AND n.archived_at IS NULL AND n.created_at > ?
     ORDER BY n.created_at DESC`,
    s.me.id,
    Number.isFinite(since) ? since : Number.MAX_SAFE_INTEGER
  );
  const newest = fresh[0]?.created_at ?? Math.floor(Date.now() / 1000);
  try {
    store?.setItem(seenKey(slug), String(Number.isFinite(since) ? Math.max(since, Number(newest)) : newest));
  } catch {
    // Storage blocked: some may show again after a reload.
  }
  // Nothing while the person is looking at the app: the in-app inbox already shows them.
  if (globalThis.document?.visibilityState === "visible") return;
  for (const row of fresh.slice(0, MAX_SHOWN)) {
    const { title, body } = describeNotification(row);
    // Showing it is the point; nothing needs the object afterwards.
    // oxlint-disable-next-line no-new
    new Notification(title, { body, tag: String(row.id) });
  }
  if (fresh.length > MAX_SHOWN) {
    // oxlint-disable-next-line no-new
    new Notification("Friday", { body: `And ${fresh.length - MAX_SHOWN} more in your inbox`, tag: `more-${slug}` });
  }
};
