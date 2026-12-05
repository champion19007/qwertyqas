// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// The browser copy of a workspace. Each entity table exists twice:
// - `s_<table>`: rows exactly as the server confirmed them;
// - `<table>`: what the UI reads: the confirmed rows with this client's pending edits on top.
// Columns match the server's tables (checked by a test in apps/edge). There are no foreign keys:
// cascades are applied explicitly by applyCommitted(), as on the server.

import { TABLE, type TSqlLike } from "./apply";

/** Bump when the tables change; older local copies are dropped and reloaded from a snapshot. */
// 33: no table change; reloads copies so they get the features workspace v43 switched on.
// 34: cycles.rolled_over_at (workspace v44).
// 35: checklist_items (workspace v50).
export const CLIENT_SCHEMA_VERSION = 37;

/** DDL for the entity tables with a table-name prefix. Exported for the server/client column check. */
export const clientEntityTables = (p: string) => `
  CREATE TABLE IF NOT EXISTS ${p}projects (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, identifier TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    network INTEGER NOT NULL DEFAULT 2, guest_view_all_features INTEGER NOT NULL DEFAULT 0, archived_at INTEGER,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    cycle_view INTEGER NOT NULL DEFAULT 1, module_view INTEGER NOT NULL DEFAULT 1, issue_views_view INTEGER NOT NULL DEFAULT 1,
    agile_view INTEGER NOT NULL DEFAULT 0, planning_view INTEGER NOT NULL DEFAULT 0, boards_view INTEGER NOT NULL DEFAULT 0,
    costs_view INTEGER NOT NULL DEFAULT 0, estimate TEXT, inbox_view INTEGER NOT NULL DEFAULT 0,
    page_view INTEGER NOT NULL DEFAULT 1, wiki_links TEXT NOT NULL DEFAULT '[]', due_soon_days INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS ${p}project_members (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL, role INTEGER NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    watch_level TEXT NOT NULL DEFAULT 'involved'
  );
  CREATE TABLE IF NOT EXISTS ${p}states (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, state_group TEXT NOT NULL,
    sort_order REAL NOT NULL, is_default INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    is_triage INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS ${p}states_project ON ${p}states(project_id);
  CREATE TABLE IF NOT EXISTS ${p}labels (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, sort_order REAL NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}labels_project ON ${p}labels(project_id);
  CREATE TABLE IF NOT EXISTS ${p}work_items (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, sequence_id INTEGER NOT NULL, name TEXT NOT NULL,
    description_html TEXT NOT NULL DEFAULT '', state_id TEXT NOT NULL, priority TEXT NOT NULL,
    assignee_ids TEXT NOT NULL DEFAULT '[]', label_ids TEXT NOT NULL DEFAULT '[]', parent_id TEXT,
    start_date TEXT, target_date TEXT, sort_order REAL NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    cycle_id TEXT, module_ids TEXT NOT NULL DEFAULT '[]', archived_at INTEGER, estimate_point TEXT, section_id TEXT
  );
  CREATE INDEX IF NOT EXISTS ${p}work_items_project ON ${p}work_items(project_id);
  CREATE INDEX IF NOT EXISTS ${p}work_items_section ON ${p}work_items(section_id);
  CREATE INDEX IF NOT EXISTS ${p}work_items_parent ON ${p}work_items(parent_id);
  CREATE INDEX IF NOT EXISTS ${p}work_items_cycle ON ${p}work_items(cycle_id);
  CREATE TABLE IF NOT EXISTS ${p}cycles (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    start_date TEXT, end_date TEXT, sort_order REAL NOT NULL, archived_at INTEGER,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, availability REAL,
    rolled_over_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS ${p}cycles_project ON ${p}cycles(project_id);
  CREATE TABLE IF NOT EXISTS ${p}modules (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'backlog', lead_id TEXT, member_ids TEXT NOT NULL DEFAULT '[]',
    start_date TEXT, target_date TEXT, sort_order REAL NOT NULL, archived_at INTEGER,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    links TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS ${p}modules_project ON ${p}modules(project_id);
  CREATE TABLE IF NOT EXISTS ${p}sections (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, sort_order REAL NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}sections_project ON ${p}sections(project_id);
  CREATE TABLE IF NOT EXISTS ${p}views (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    access INTEGER NOT NULL DEFAULT 1, rich_filters TEXT NOT NULL DEFAULT '{}', display_filters TEXT NOT NULL DEFAULT '{}',
    display_properties TEXT NOT NULL DEFAULT '{}', sort_order REAL NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}views_project ON ${p}views(project_id);
  CREATE TABLE IF NOT EXISTS ${p}notifications (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, receiver_id TEXT NOT NULL, work_item_id TEXT NOT NULL,
    field TEXT NOT NULL, verb TEXT NOT NULL, actor_id TEXT NOT NULL, new_value TEXT, old_value TEXT, comment_id TEXT,
    read_at INTEGER, archived_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    is_mention INTEGER NOT NULL DEFAULT 0, snoozed_till INTEGER
  );
  CREATE TABLE IF NOT EXISTS ${p}work_item_relations (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, related_id TEXT NOT NULL,
    relation_type TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}work_item_relations_item ON ${p}work_item_relations(work_item_id);
  CREATE INDEX IF NOT EXISTS ${p}work_item_relations_related ON ${p}work_item_relations(related_id);
  CREATE TABLE IF NOT EXISTS ${p}work_item_activities (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, actor_id TEXT NOT NULL,
    verb TEXT NOT NULL, field TEXT, old_value TEXT NOT NULL DEFAULT '', new_value TEXT NOT NULL DEFAULT '',
    old_identifier TEXT, new_identifier TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}work_item_activities_item ON ${p}work_item_activities(work_item_id);
  CREATE TABLE IF NOT EXISTS ${p}work_item_links (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}work_item_links_item ON ${p}work_item_links(work_item_id);
  CREATE TABLE IF NOT EXISTS ${p}work_item_attachments (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, file_key TEXT NOT NULL,
    name TEXT NOT NULL, size INTEGER NOT NULL, content_type TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}work_item_attachments_item ON ${p}work_item_attachments(work_item_id);
  CREATE TABLE IF NOT EXISTS ${p}work_item_subscriptions (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    subscribed INTEGER NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}estimates (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL, last_used INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}estimate_points (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, estimate_id TEXT NOT NULL, key INTEGER NOT NULL,
    value TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}intake_items (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, status INTEGER NOT NULL,
    snoozed_till INTEGER, duplicate_to TEXT, source TEXT NOT NULL DEFAULT 'IN_APP',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}intake_items_work_item ON ${p}intake_items(work_item_id);
  CREATE INDEX IF NOT EXISTS ${p}intake_items_project ON ${p}intake_items(project_id);
  CREATE TABLE IF NOT EXISTS ${p}favorites (
    id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, entity_type TEXT NOT NULL, entity_identifier TEXT,
    project_id TEXT, name TEXT NOT NULL DEFAULT '', parent_id TEXT, sequence REAL NOT NULL DEFAULT 65535,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}pages (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', access INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '', logo_props TEXT NOT NULL DEFAULT '{}', is_locked INTEGER NOT NULL DEFAULT 0,
    archived_at INTEGER, owned_by TEXT NOT NULL, parent_id TEXT, sort_order REAL NOT NULL DEFAULT 65535,
    description_html TEXT NOT NULL DEFAULT '<p></p>',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    shared_with TEXT NOT NULL DEFAULT '{}', slug TEXT
  );
  CREATE INDEX IF NOT EXISTS ${p}pages_project ON ${p}pages(project_id);
  CREATE TABLE IF NOT EXISTS ${p}time_entries (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    spent_on TEXT NOT NULL, duration_minutes INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}goals (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'planned', target_date TEXT, work_item_ids TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}goal_metrics (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, goal_id TEXT NOT NULL, name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT '', start_value TEXT NOT NULL, target_value TEXT NOT NULL, current_value TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}ideas (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'inbox', goal_id TEXT, work_item_id TEXT,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}boards (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    fields TEXT NOT NULL DEFAULT '[]', template TEXT NOT NULL DEFAULT 'custom', is_archived INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}board_cards (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, board_id TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', properties TEXT NOT NULL DEFAULT '{}', work_item_id TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}budgets (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, currency TEXT NOT NULL, planned_amount TEXT NOT NULL DEFAULT '0.00',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    start_date TEXT, end_date TEXT, category_budgets TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS ${p}cost_rates (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, user_id TEXT NOT NULL, hourly_rate TEXT NOT NULL,
    effective_from TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}expenses (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, spent_on TEXT NOT NULL, amount TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '', description TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_configs (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
    lanes TEXT NOT NULL DEFAULT '[]', estimation_roles TEXT NOT NULL DEFAULT '[]', custom_fields TEXT NOT NULL DEFAULT '[]',
    wip_limits TEXT NOT NULL DEFAULT '{}', severities TEXT NOT NULL DEFAULT '[]', priorities TEXT NOT NULL DEFAULT '[]',
    issue_types TEXT NOT NULL DEFAULT '[]', workflows TEXT NOT NULL DEFAULT '{}', roles TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_items (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, issue_type TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'normal', priority TEXT NOT NULL DEFAULT '', blocked_note TEXT NOT NULL DEFAULT '',
    client_requirement INTEGER NOT NULL DEFAULT 0, team_requirement INTEGER NOT NULL DEFAULT 0, is_iocaine INTEGER NOT NULL DEFAULT 0,
    lane TEXT NOT NULL DEFAULT '', role_points TEXT NOT NULL DEFAULT '{}', attributes TEXT NOT NULL DEFAULT '{}',
    epic_ids TEXT NOT NULL DEFAULT '[]', backlog_order REAL, sprint_order REAL, kanban_order REAL,
    version INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_changes (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, version INTEGER NOT NULL,
    changes TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}votes (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, user_id TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_snapshots (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, day TEXT NOT NULL, scope TEXT NOT NULL, totals TEXT NOT NULL,
    captured_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_integrations (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, provider TEXT NOT NULL, repository TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}agile_deliveries (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, integration_id TEXT NOT NULL, event_key TEXT NOT NULL,
    event TEXT NOT NULL, result TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ${p}comments (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, body_html TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, parent_id TEXT
  );
  CREATE INDEX IF NOT EXISTS ${p}comments_work_item ON ${p}comments(work_item_id);
  CREATE INDEX IF NOT EXISTS ${p}comments_parent ON ${p}comments(parent_id);
  CREATE TABLE IF NOT EXISTS ${p}automation_rules (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, trigger TEXT NOT NULL DEFAULT '{}',
    conditions TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}automation_rules_project ON ${p}automation_rules(project_id);
  CREATE TABLE IF NOT EXISTS ${p}reactions (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, comment_id TEXT,
    user_id TEXT NOT NULL, reaction TEXT NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}reactions_work_item ON ${p}reactions(work_item_id);
  CREATE TABLE IF NOT EXISTS ${p}checklist_items (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0, sort_order REAL NOT NULL,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}checklist_items_item ON ${p}checklist_items(work_item_id);
  CREATE TABLE IF NOT EXISTS ${p}recurring_work_items (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL, name TEXT NOT NULL,
    description_html TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'none',
    state_id TEXT, assignee_ids TEXT NOT NULL DEFAULT '[]', label_ids TEXT NOT NULL DEFAULT '[]',
    frequency TEXT NOT NULL, interval INTEGER NOT NULL DEFAULT 1,
    day_of_week INTEGER, day_of_month INTEGER,
    next_run_at INTEGER NOT NULL, last_run_at INTEGER, enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ${p}recurring_work_items_project ON ${p}recurring_work_items(project_id);
  CREATE INDEX IF NOT EXISTS ${p}recurring_work_items_due ON ${p}recurring_work_items(enabled, next_run_at);
`;

/** Creates (or recreates, after a schema change) the local tables. Returns true if it was reset. */
export const ensureClientSchema = (sql: TSqlLike): boolean => {
  sql.exec("CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const stored = Number(sql.exec("SELECT value FROM sync_meta WHERE key = 'schema'").toArray()[0]?.value ?? 0);
  const reset = stored !== CLIENT_SCHEMA_VERSION;
  if (reset) {
    for (const table of Object.values(TABLE)) {
      sql.exec(`DROP TABLE IF EXISTS ${table}`);
      sql.exec(`DROP TABLE IF EXISTS s_${table}`);
    }
    // pending_ops is kept: it holds operations in the wire format, which does not depend on
    // these tables, so unsent edits survive an app upgrade and are applied on the reloaded copy.
    sql.exec("DELETE FROM sync_meta");
  }
  for (const statement of `${clientEntityTables("s_")}${clientEntityTables("")}`.split(";")) {
    if (statement.trim()) sql.exec(statement);
  }
  // Edits made here that the server has not confirmed yet, oldest first. Survives reloads.
  sql.exec(
    "CREATE TABLE IF NOT EXISTS pending_ops (n INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, op TEXT NOT NULL)"
  );
  sql.exec(
    "INSERT INTO sync_meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    String(CLIENT_SCHEMA_VERSION)
  );
  return reset;
};
