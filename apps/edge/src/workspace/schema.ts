// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

import type { TMigration } from "../sql";

/**
 * Schema of each workspace Durable Object's SQLite database.
 * Append new migrations with the next version number; never edit a released one.
 * The current version is stored in `_meta.schema_version` and sent to clients on connect.
 */
export const WORKSPACE_MIGRATIONS: readonly TMigration[] = [
  {
    version: 1,
    name: "workspace and members",
    up: (sql) => {
      sql.exec(`
        CREATE TABLE workspace (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          id TEXT NOT NULL,
          slug TEXT NOT NULL,
          name TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE members (
          user_id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role INTEGER NOT NULL CHECK (role IN (5, 15, 20)),
          joined_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 2,
    name: "core entities and the operation log (sync engine)",
    up: (sql) => {
      sql.exec(`
        -- Every accepted operation, in server order. seq is the sync cursor clients keep.
        CREATE TABLE oplog (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          op_id TEXT NOT NULL UNIQUE,
          client_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('create', 'update', 'delete')),
          entity TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          project_id TEXT,
          -- For work items and comments: the work item's creator, so restricted guests can be
          -- served catch-up without re-reading rows that may since have been deleted.
          owner_id TEXT,
          fields TEXT NOT NULL,
          client_ts INTEGER NOT NULL,
          server_ts INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE projects (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          identifier TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          network INTEGER NOT NULL DEFAULT 2 CHECK (network IN (0, 2)),
          guest_view_all_features INTEGER NOT NULL DEFAULT 0,
          archived_at INTEGER,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        CREATE TABLE project_members (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          role INTEGER NOT NULL CHECK (role IN (5, 15, 20)),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (project_id, user_id)
        ) STRICT;
        CREATE INDEX project_members_user ON project_members(user_id);

        CREATE TABLE states (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          state_group TEXT NOT NULL CHECK (state_group IN ('backlog', 'unstarted', 'started', 'completed', 'cancelled')),
          sort_order REAL NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (project_id, name)
        ) STRICT;

        CREATE TABLE labels (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          color TEXT NOT NULL,
          sort_order REAL NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (project_id, name)
        ) STRICT;

        CREATE TABLE work_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          sequence_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          description_html TEXT NOT NULL DEFAULT '',
          state_id TEXT NOT NULL REFERENCES states(id),
          priority TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
          assignee_ids TEXT NOT NULL DEFAULT '[]',
          label_ids TEXT NOT NULL DEFAULT '[]',
          parent_id TEXT,
          start_date TEXT,
          target_date TEXT,
          sort_order REAL NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (project_id, sequence_id)
        ) STRICT;
        CREATE INDEX work_items_project ON work_items(project_id);

        CREATE TABLE comments (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
          body_html TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX comments_work_item ON comments(work_item_id);
      `);
    },
  },
  {
    version: 3,
    name: "cycles and modules; project feature switches",
    up: (sql) => {
      sql.exec(`
        -- Feature switches per project, on by default as in Plane.
        ALTER TABLE projects ADD COLUMN cycle_view INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE projects ADD COLUMN module_view INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE projects ADD COLUMN issue_views_view INTEGER NOT NULL DEFAULT 1;

        -- A work item is in at most one cycle and any number of modules. The references are
        -- kept by the sync engine (applyCommitted), like label_ids.
        ALTER TABLE work_items ADD COLUMN cycle_id TEXT;
        ALTER TABLE work_items ADD COLUMN module_ids TEXT NOT NULL DEFAULT '[]';
        CREATE INDEX work_items_cycle ON work_items(cycle_id);

        CREATE TABLE cycles (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          start_date TEXT,
          end_date TEXT,
          sort_order REAL NOT NULL,
          archived_at INTEGER,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX cycles_project ON cycles(project_id);

        CREATE TABLE modules (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'backlog'
            CHECK (status IN ('backlog', 'planned', 'in-progress', 'paused', 'completed', 'cancelled')),
          lead_id TEXT,
          member_ids TEXT NOT NULL DEFAULT '[]',
          start_date TEXT,
          target_date TEXT,
          sort_order REAL NOT NULL,
          archived_at INTEGER,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX modules_project ON modules(project_id);
      `);
    },
  },
  {
    version: 4,
    name: "saved views",
    up: (sql) => {
      sql.exec(`
        CREATE TABLE views (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          -- 0 private (owner only), 1 public (project members).
          access INTEGER NOT NULL DEFAULT 1 CHECK (access IN (0, 1)),
          rich_filters TEXT NOT NULL DEFAULT '{}',
          display_filters TEXT NOT NULL DEFAULT '{}',
          display_properties TEXT NOT NULL DEFAULT '{}',
          sort_order REAL NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX views_project ON views(project_id);
      `);
    },
  },
  {
    version: 5,
    name: "in-app notifications",
    up: (sql) => {
      sql.exec(`
        -- One row per person told about a change. Created by the server only; the receiver
        -- marks it read or archived. field/verb/new_value/old_value follow Plane's activity.
        CREATE TABLE notifications (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          receiver_id TEXT NOT NULL,
          work_item_id TEXT NOT NULL,
          field TEXT NOT NULL,
          verb TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          new_value TEXT,
          old_value TEXT,
          comment_id TEXT,
          read_at INTEGER,
          archived_at INTEGER,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX notifications_receiver ON notifications(receiver_id);
        CREATE INDEX notifications_work_item ON notifications(work_item_id);
      `);
    },
  },
  {
    version: 6,
    name: "time tracking",
    up: (sql) => {
      sql.exec(`
        -- Time a person spent on a work item on one day (Django: time_entries). user_id is the
        -- person who logged it; only they change it.
        CREATE TABLE time_entries (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          spent_on TEXT NOT NULL,
          duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 1440),
          note TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX time_entries_project_user_day ON time_entries(project_id, user_id, spent_on);
        CREATE INDEX time_entries_work_item ON time_entries(work_item_id);
      `);
    },
  },
  {
    version: 7,
    name: "goals, key results and ideas",
    up: (sql) => {
      sql.exec(`
        -- Django: project_goals; the goal's work items are a JSON id list, like a work item's labels.
        CREATE TABLE goals (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'achieved', 'archived')),
          target_date TEXT,
          work_item_ids TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX goals_project ON goals(project_id);

        -- Django: project_goal_metrics. Values are exact decimals kept as text ("12.5000").
        CREATE TABLE goal_metrics (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          goal_id TEXT NOT NULL,
          name TEXT NOT NULL,
          unit TEXT NOT NULL DEFAULT '',
          start_value TEXT NOT NULL,
          target_value TEXT NOT NULL,
          current_value TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX goal_metrics_goal ON goal_metrics(goal_id);

        -- Django: project_ideas. work_item_id is set when the idea becomes a work item.
        CREATE TABLE ideas (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'inbox' CHECK (status IN ('inbox', 'exploring', 'accepted', 'archived')),
          goal_id TEXT,
          work_item_id TEXT,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX ideas_project ON ideas(project_id);
      `);
    },
  },
  {
    version: 8,
    name: "boards and cards",
    up: (sql) => {
      sql.exec(`
        -- Django: project_boards. fields: the board's card fields as a JSON list. Boards and
        -- cards are archived, never deleted.
        CREATE TABLE boards (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          fields TEXT NOT NULL DEFAULT '[]',
          template TEXT NOT NULL DEFAULT 'custom',
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX boards_project ON boards(project_id);

        -- Django: project_board_cards. properties: the card's values by field id, as JSON.
        CREATE TABLE board_cards (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          board_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          properties TEXT NOT NULL DEFAULT '{}',
          work_item_id TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX board_cards_board ON board_cards(board_id);
      `);
    },
  },
  {
    version: 9,
    name: "budget, cost rates and expenses",
    up: (sql) => {
      sql.exec(`
        -- Django: project_budgets, one per project. Money is exact decimal text ("1200.00").
        CREATE TABLE budgets (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
          currency TEXT NOT NULL,
          planned_amount TEXT NOT NULL DEFAULT '0.00',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        -- Django: project_cost_rates. A person's hourly rate from a date on.
        CREATE TABLE cost_rates (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          hourly_rate TEXT NOT NULL,
          effective_from TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (project_id, user_id, effective_from)
        ) STRICT;

        -- Django: project_expenses.
        CREATE TABLE expenses (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          spent_on TEXT NOT NULL,
          amount TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX expenses_project ON expenses(project_id, spent_on);
      `);
    },
  },
  {
    version: 10,
    name: "agile configuration and project roles",
    up: (sql) => {
      sql.exec(`
        -- Django: agile_configurations, one per project. The lists are JSON. version counts saves,
        -- so a change made against an older configuration is refused. roles: the custom project
        -- roles, [{id, name, permissions, members}].
        CREATE TABLE agile_configs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
          version INTEGER NOT NULL DEFAULT 0,
          lanes TEXT NOT NULL DEFAULT '[]',
          estimation_roles TEXT NOT NULL DEFAULT '[]',
          custom_fields TEXT NOT NULL DEFAULT '[]',
          wip_limits TEXT NOT NULL DEFAULT '{}',
          severities TEXT NOT NULL DEFAULT '[]',
          priorities TEXT NOT NULL DEFAULT '[]',
          issue_types TEXT NOT NULL DEFAULT '[]',
          workflows TEXT NOT NULL DEFAULT '{}',
          roles TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 11,
    name: "agile work items, their history and votes",
    up: (sql) => {
      sql.exec(`
        -- Django: agile_work_items. The id is the work item's id (one row per work item).
        -- epic_ids: the epics it belongs to (any project of the workspace), as a JSON list.
        CREATE TABLE agile_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('story', 'task', 'issue', 'epic')),
          issue_type TEXT NOT NULL DEFAULT '',
          severity TEXT NOT NULL DEFAULT 'normal',
          priority TEXT NOT NULL DEFAULT '',
          blocked_note TEXT NOT NULL DEFAULT '',
          client_requirement INTEGER NOT NULL DEFAULT 0,
          team_requirement INTEGER NOT NULL DEFAULT 0,
          is_iocaine INTEGER NOT NULL DEFAULT 0,
          lane TEXT NOT NULL DEFAULT '',
          role_points TEXT NOT NULL DEFAULT '{}',
          attributes TEXT NOT NULL DEFAULT '{}',
          epic_ids TEXT NOT NULL DEFAULT '[]',
          backlog_order REAL,
          sprint_order REAL,
          kanban_order REAL,
          version INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX agile_items_project ON agile_items(project_id);

        -- Django: agile_changes. Written by the server with each change to an agile item.
        CREATE TABLE agile_changes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          version INTEGER NOT NULL,
          changes TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX agile_changes_work_item ON agile_changes(work_item_id);

        -- Django: issue_votes (vote = 1). One per person and work item.
        CREATE TABLE votes (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (work_item_id, user_id)
        ) STRICT;
      `);
    },
  },
  {
    version: 12,
    name: "agile report snapshots",
    up: (sql) => {
      sql.exec(`
        -- Django: agile_snapshots. One per project and day for each scope ("project" or a cycle
        -- id); the id is the scope's id and the day. Written by the server only.
        CREATE TABLE agile_snapshots (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          day TEXT NOT NULL,
          scope TEXT NOT NULL,
          totals TEXT NOT NULL,
          captured_at INTEGER,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX agile_snapshots_project ON agile_snapshots(project_id, scope, day);
      `);
    },
  },
  {
    version: 13,
    name: "archived work items",
    up: (sql) => {
      // Django: issues.archived_at. Null while the work item is active.
      sql.exec("ALTER TABLE work_items ADD COLUMN archived_at INTEGER");
    },
  },
  {
    version: 14,
    name: "provider connections",
    up: (sql) => {
      sql.exec(`
        -- Django: agile_integrations. A repository whose webhooks this project accepts. There is no
        -- secret column: the signing secret is derived from SESSION_SECRET and the row's id.
        CREATE TABLE agile_integrations (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab', 'bitbucket')),
          repository TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX agile_integrations_project ON agile_integrations(project_id);

        -- Django: agile_deliveries. One per accepted webhook; event_key is the body's SHA-256, so
        -- a replay is answered from the stored result. Written by the server only.
        CREATE TABLE agile_deliveries (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          integration_id TEXT NOT NULL REFERENCES agile_integrations(id) ON DELETE CASCADE,
          event_key TEXT NOT NULL,
          event TEXT NOT NULL,
          result TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (integration_id, event_key)
        ) STRICT;
      `);
    },
  },
  {
    version: 15,
    name: "optional modules per project",
    up: (sql) => {
      // Switches for the optional modules, off by default (unlike Plane's own features, which
      // start on): agile planning, goals and ideas, boards and canvases, budget and expenses.
      sql.exec(`
        ALTER TABLE projects ADD COLUMN agile_view INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN planning_view INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN boards_view INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE projects ADD COLUMN costs_view INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 16,
    name: "work item relations",
    up: (sql) => {
      sql.exec(`
        -- Django: issue_relations. One row per pair: "A blocked_by B" is read on B as "blocking A";
        -- duplicate and relates_to read the same from both sides. project_id is A's project, which
        -- decides who sees the row. Cascades are applied by the sync engine (applyCommitted).
        CREATE TABLE work_item_relations (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          related_id TEXT NOT NULL,
          relation_type TEXT NOT NULL CHECK (relation_type IN ('blocked_by', 'duplicate', 'relates_to')),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (work_item_id, related_id, relation_type)
        ) STRICT;
        CREATE INDEX work_item_relations_item ON work_item_relations(work_item_id);
        CREATE INDEX work_item_relations_related ON work_item_relations(related_id);
      `);
    },
  },
  {
    version: 17,
    name: "work item activity",
    up: (sql) => {
      sql.exec(`
        -- Django: issue_activities. One row per change to a work item, written by the server only
        -- (sync/activity.ts). Values are the names at the time; identifiers are the ids.
        CREATE TABLE work_item_activities (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          verb TEXT NOT NULL,
          field TEXT,
          old_value TEXT NOT NULL DEFAULT '',
          new_value TEXT NOT NULL DEFAULT '',
          old_identifier TEXT,
          new_identifier TEXT,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX work_item_activities_item ON work_item_activities(work_item_id);
      `);
    },
  },
  {
    version: 18,
    name: "work item links and attachments",
    up: (sql) => {
      sql.exec(`
        -- Django: issue_links. A titled web address on a work item.
        CREATE TABLE work_item_links (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX work_item_links_item ON work_item_links(work_item_id);

        -- Django: file_assets for issue attachments. The file itself is in R2 under file_key, which
        -- must sit under this workspace's prefix (ws/<workspace id>/).
        CREATE TABLE work_item_attachments (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          file_key TEXT NOT NULL,
          name TEXT NOT NULL,
          size INTEGER NOT NULL,
          content_type TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX work_item_attachments_item ON work_item_attachments(work_item_id);
      `);
    },
  },
  {
    version: 19,
    name: "work item subscriptions",
    up: (sql) => {
      sql.exec(`
        -- Django: issue_subscribers. Someone's explicit choice for one work item: subscribed = 1 to
        -- follow it, 0 to stop following it even as its creator, an assignee or a commenter.
        -- Seen only by that person (like notifications).
        CREATE TABLE work_item_subscriptions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (work_item_id, user_id)
        ) STRICT;
      `);
    },
  },
  {
    version: 20,
    name: "estimates",
    up: (sql) => {
      sql.exec(`
        -- Django: estimates and estimate_points. A project's estimate systems (points, categories
        -- or time); last_used marks the one in use. projects.estimate turns estimating on.
        CREATE TABLE estimates (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL CHECK (type IN ('points', 'categories', 'time')),
          last_used INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE estimate_points (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          estimate_id TEXT NOT NULL,
          key INTEGER NOT NULL,
          value TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX estimate_points_estimate ON estimate_points(estimate_id);
        ALTER TABLE projects ADD COLUMN estimate TEXT;
        ALTER TABLE work_items ADD COLUMN estimate_point TEXT;
      `);
    },
  },
  {
    version: 21,
    name: "intake (triage)",
    up: (sql) => {
      sql.exec(`
        -- Django: intake_issues. A request waiting for triage: pending (-2), declined (-1),
        -- snoozed (0), accepted (1) or a duplicate (2) of duplicate_to. Pending, declined and
        -- snoozed work items stay out of the project's lists. projects.inbox_view turns intake on.
        CREATE TABLE intake_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL UNIQUE,
          status INTEGER NOT NULL CHECK (status IN (-2, -1, 0, 1, 2)),
          snoozed_till INTEGER,
          duplicate_to TEXT,
          source TEXT NOT NULL DEFAULT 'IN_APP',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        ALTER TABLE projects ADD COLUMN inbox_view INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 22,
    name: "pages (docs)",
    up: (sql) => {
      sql.exec(`
        -- Django: pages. A doc in a project: public (0) to the project, or private (1) to its owner.
        -- description_html is a preview the server keeps current; the document itself is in
        -- page_contents, which is never synced (it can be large) and is read and written through
        -- the Worker, or edited live over the collaboration socket.
        CREATE TABLE pages (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL DEFAULT '',
          access INTEGER NOT NULL DEFAULT 0 CHECK (access IN (0, 1)),
          color TEXT NOT NULL DEFAULT '',
          logo_props TEXT NOT NULL DEFAULT '{}',
          is_locked INTEGER NOT NULL DEFAULT 0,
          archived_at INTEGER,
          owned_by TEXT NOT NULL,
          parent_id TEXT,
          sort_order REAL NOT NULL DEFAULT 65535,
          description_html TEXT NOT NULL DEFAULT '<p></p>',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX pages_project ON pages(project_id);

        -- The document as one merged Yjs update (AppFlowy-style: a full state, later updates
        -- merged into it). Server only.
        CREATE TABLE page_contents (
          page_id TEXT PRIMARY KEY,
          state BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;

        ALTER TABLE projects ADD COLUMN page_view INTEGER NOT NULL DEFAULT 1;
      `);
    },
  },
  {
    version: 23,
    name: "favorites and mentions",
    up: (sql) => {
      sql.exec(`
        -- Django: user_favorites. A person's own shortcuts (projects, cycles, modules, views, docs)
        -- and folders of them. Only its owner sees a favourite; project_id is null for folders.
        CREATE TABLE favorites (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          entity_type TEXT NOT NULL CHECK (entity_type IN ('project', 'cycle', 'module', 'view', 'page', 'folder')),
          entity_identifier TEXT,
          project_id TEXT,
          name TEXT NOT NULL DEFAULT '',
          parent_id TEXT,
          sequence REAL NOT NULL DEFAULT 65535,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX favorites_user ON favorites(user_id);

        -- A notification sent because someone was @mentioned (Plane's "mentioned" sender).
        ALTER TABLE notifications ADD COLUMN is_mention INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 24,
    name: "triage state",
    up: (sql) => {
      sql.exec(`
        -- Plane's Triage state: where intake requests wait. A flag rather than a new state group,
        -- so the states table keeps its group check without being rebuilt.
        ALTER TABLE states ADD COLUMN is_triage INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 25,
    name: "automation rules and run log",
    up: (sql) => {
      sql.exec(`
        CREATE TABLE automation_rules (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          trigger TEXT NOT NULL DEFAULT '{}',
          conditions TEXT NOT NULL DEFAULT '[]',
          actions TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX automation_rules_project ON automation_rules(project_id);

        CREATE TABLE automation_runs (
          id TEXT PRIMARY KEY,
          rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT,
          trigger_event TEXT NOT NULL,
          actions_taken TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'skipped')),
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX automation_runs_rule ON automation_runs(rule_id);
        CREATE INDEX automation_runs_project ON automation_runs(project_id);
      `);
    },
  },
  {
    version: 26,
    name: "page versions",
    up: (sql) => {
      sql.exec(`
        CREATE TABLE page_versions (
          id TEXT PRIMARY KEY,
          page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          state BLOB NOT NULL,
          description_html TEXT NOT NULL DEFAULT '<p></p>',
          owned_by TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX page_versions_page ON page_versions(page_id, created_at DESC);
        CREATE INDEX page_versions_project ON page_versions(project_id);
      `);
    },
  },
  {
    version: 27,
    name: "emoji reactions on work items and comments",
    up: (sql) => {
      sql.exec(`
        -- One row per person, emoji and work item (and comment, for a reaction to a comment).
        CREATE TABLE reactions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          comment_id TEXT,
          user_id TEXT NOT NULL,
          reaction TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE UNIQUE INDEX reactions_once ON reactions(work_item_id, coalesce(comment_id, ''), user_id, reaction);
        CREATE INDEX reactions_project ON reactions(project_id);
      `);
    },
  },
  {
    version: 28,
    name: "project sections for grouping work items",
    up: (sql) => {
      sql.exec(`
        CREATE TABLE sections (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          sort_order REAL NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX sections_project ON sections(project_id);
        -- Work items with section_id = NULL render in a virtual "Unsectioned" group.
        ALTER TABLE work_items ADD COLUMN section_id TEXT;
        CREATE INDEX work_items_section ON work_items(section_id);
      `);
    },
  },
  {
    version: 29,
    name: "slack connections",
    // The provider CHECK has to change, so both tables are rebuilt. Foreign keys are enforced
    // here, so deliveries move to a copy first: dropping the old connections table while they
    // pointed at it would cascade-delete them. Renaming a table rewrites references to it.
    up: (sql) => {
      sql.exec(`
        CREATE TABLE agile_integrations_v29 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab', 'bitbucket', 'slack')),
          repository TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        INSERT INTO agile_integrations_v29 SELECT * FROM agile_integrations;
        CREATE TABLE agile_deliveries_v29 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          integration_id TEXT NOT NULL REFERENCES agile_integrations_v29(id) ON DELETE CASCADE,
          event_key TEXT NOT NULL,
          event TEXT NOT NULL,
          result TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (integration_id, event_key)
        ) STRICT;
        INSERT INTO agile_deliveries_v29 SELECT * FROM agile_deliveries;
        DROP TABLE agile_deliveries;
        DROP TABLE agile_integrations;
        ALTER TABLE agile_integrations_v29 RENAME TO agile_integrations;
        ALTER TABLE agile_deliveries_v29 RENAME TO agile_deliveries;
        CREATE INDEX agile_integrations_project ON agile_integrations(project_id);

        -- Server only, never synced: a Slack connection's incoming-webhook address, encrypted
        -- with a key derived from SESSION_SECRET (workspace/slack.ts), so backups hold no usable URL.
        CREATE TABLE integration_secrets (
          integration_id TEXT PRIMARY KEY REFERENCES agile_integrations(id) ON DELETE CASCADE,
          value TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 30,
    name: "webhooks",
    up: (sql) => {
      sql.exec(`
        -- Server only, never synced: Settings > Webhooks (workspace/webhooks.ts). config holds the
        -- address and signing secret, encrypted with a key derived from SESSION_SECRET; events is
        -- JSON flags by Plane event name (project, issue, cycle, module, issue_comment).
        CREATE TABLE webhooks (
          id TEXT PRIMARY KEY,
          config TEXT NOT NULL,
          events TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 31,
    name: "member profile pictures",
    up: (sql) => {
      // A copy of the person's profile picture address (auth-do.ts users.avatar_url), kept in step
      // when they change it, so member lists show it without asking the account object.
      sql.exec("ALTER TABLE members ADD COLUMN avatar_url TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    version: 32,
    name: "module links",
    up: (sql) => {
      // A module's links (Plane's module_links), as a JSON list checked by sync/validate.ts linkList.
      sql.exec("ALTER TABLE modules ADD COLUMN links TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    version: 33,
    name: "published projects",
    up: (sql) => {
      sql.exec(`
        -- Server only, never synced: a project published as a public read-only page (Publish).
        -- anchor is the unguessable part of the public address; settings is Plane's publish
        -- options as JSON (comments, reactions, votes, layouts).
        CREATE TABLE published_projects (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          id TEXT NOT NULL UNIQUE,
          anchor TEXT NOT NULL UNIQUE,
          settings TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 34,
    name: "description history",
    up: (sql) => {
      sql.exec(`
        -- Server only, never synced: earlier versions of work item descriptions (version history).
        -- One person's edits within ten minutes are kept as one version; 50 are kept per item.
        CREATE TABLE description_versions (
          id TEXT PRIMARY KEY,
          work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL,
          description_html TEXT NOT NULL,
          owned_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_saved_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX description_versions_item ON description_versions(work_item_id, last_saved_at);
      `);
    },
  },
  {
    version: 35,
    name: "history survives moves",
    up: (sql) => {
      // Moving a work item or a doc to another project deletes it and creates it again with the
      // same id (sync/transfer.ts), which a cascading foreign key would take its history with.
      // The nightly clean-up (pages.ts dropOrphanContents) removes history whose row is gone.
      sql.exec(`
        CREATE TABLE page_versions_new (
          id TEXT PRIMARY KEY,
          page_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          state BLOB NOT NULL,
          description_html TEXT NOT NULL DEFAULT '<p></p>',
          owned_by TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        INSERT INTO page_versions_new SELECT id, page_id, project_id, state, description_html, owned_by, created_at
          FROM page_versions;
        DROP TABLE page_versions;
        ALTER TABLE page_versions_new RENAME TO page_versions;
        CREATE INDEX page_versions_page ON page_versions(page_id, created_at DESC);

        CREATE TABLE description_versions_new (
          id TEXT PRIMARY KEY,
          work_item_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          description_html TEXT NOT NULL,
          owned_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_saved_at INTEGER NOT NULL
        ) STRICT;
        INSERT INTO description_versions_new SELECT id, work_item_id, project_id, description_html, owned_by,
          created_at, last_saved_at FROM description_versions;
        DROP TABLE description_versions;
        ALTER TABLE description_versions_new RENAME TO description_versions;
        CREATE INDEX description_versions_item ON description_versions(work_item_id, last_saved_at);
      `);
    },
  },
  {
    version: 36,
    name: "doc sharing",
    up: (sql) => {
      // A private doc's owner shares it with project members: { userId: "view" | "edit" }.
      sql.exec("ALTER TABLE pages ADD COLUMN shared_with TEXT NOT NULL DEFAULT '{}'");
    },
  },
  {
    version: 37,
    name: "sprint availability",
    up: (sql) => {
      // Taiga's sprint "disponibility": how many points the team can take on in this sprint.
      sql.exec("ALTER TABLE cycles ADD COLUMN availability REAL");
    },
  },
  {
    version: 38,
    name: "snoozed notifications",
    up: (sql) => {
      // Until when a notification stays out of the inbox; it comes back on its own after that.
      sql.exec("ALTER TABLE notifications ADD COLUMN snoozed_till INTEGER");
    },
  },
  {
    version: 39,
    name: "wiki addresses and links",
    up: (sql) => {
      sql.exec(`
        -- A doc's wiki address (Agile > Wiki, ?wiki=<slug>), unique within its project.
        ALTER TABLE pages ADD COLUMN slug TEXT;
        -- Taiga's wiki links sidebar: an ordered list of { id, title, url, created_by, created_at }.
        ALTER TABLE projects ADD COLUMN wiki_links TEXT NOT NULL DEFAULT '[]';
      `);
    },
  },
  {
    version: 40,
    name: "gogs connections",
    // As in v29, the provider CHECK changes, so the connections table is rebuilt; its deliveries
    // and secrets move to copies first so dropping it cascades nothing away.
    up: (sql) => {
      sql.exec(`
        CREATE TABLE agile_integrations_v40 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab', 'bitbucket', 'gogs', 'slack')),
          repository TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        INSERT INTO agile_integrations_v40 SELECT * FROM agile_integrations;
        CREATE TABLE agile_deliveries_v40 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          integration_id TEXT NOT NULL REFERENCES agile_integrations_v40(id) ON DELETE CASCADE,
          event_key TEXT NOT NULL,
          event TEXT NOT NULL,
          result TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (integration_id, event_key)
        ) STRICT;
        INSERT INTO agile_deliveries_v40 SELECT * FROM agile_deliveries;
        CREATE TABLE integration_secrets_v40 (
          integration_id TEXT PRIMARY KEY REFERENCES agile_integrations_v40(id) ON DELETE CASCADE,
          value TEXT NOT NULL
        ) STRICT;
        INSERT INTO integration_secrets_v40 SELECT * FROM integration_secrets;
        DROP TABLE integration_secrets;
        DROP TABLE agile_deliveries;
        DROP TABLE agile_integrations;
        ALTER TABLE agile_integrations_v40 RENAME TO agile_integrations;
        ALTER TABLE agile_deliveries_v40 RENAME TO agile_deliveries;
        ALTER TABLE integration_secrets_v40 RENAME TO integration_secrets;
        CREATE INDEX agile_integrations_project ON agile_integrations(project_id);
      `);
    },
  },
  {
    version: 41,
    name: "due soon warning",
    up: (sql) => {
      // Due dates within this many days show as "due soon" (0: only overdue ones stand out).
      sql.exec("ALTER TABLE projects ADD COLUMN due_soon_days INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 42,
    name: "project watch level",
    up: (sql) => {
      // Taiga's watch level: notifications when involved (the default), for all activity, or none.
      sql.exec(
        "ALTER TABLE project_members ADD COLUMN watch_level TEXT NOT NULL DEFAULT 'involved' CHECK (watch_level IN ('involved', 'all', 'none'))"
      );
    },
  },
  {
    version: 43,
    name: "features on by default",
    up: (sql) => {
      // Agile planning, goals, boards, costs and intake were off unless an admin found the switch,
      // so most people never saw them. They start on now (admins can still turn each one off).
      sql.exec(
        "UPDATE projects SET agile_view = 1, planning_view = 1, boards_view = 1, costs_view = 1, inbox_view = 1"
      );
    },
  },
  {
    version: 44,
    name: "cycle rollover",
    up: (sql) => {
      // When a finished cycle's unfinished work moved on to the next cycle (server only, not synced).
      sql.exec("ALTER TABLE cycles ADD COLUMN rolled_over_at INTEGER");
      // Cycles that ended before this release are left as they are.
      sql.exec(
        "UPDATE cycles SET rolled_over_at = 0 WHERE end_date IS NOT NULL AND substr(end_date, 1, 10) < date('now')"
      );
    },
  },
  {
    version: 45,
    name: "initiatives",
    up: (sql) => {
      sql.exec(`
        -- Linear's initiatives: a goal above modules (Linear's projects) from any project, with an
        -- owner, a status and a target date. Kept by this object, not synced.
        CREATE TABLE initiatives (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          owner_id TEXT,
          status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed')),
          target_date TEXT,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE initiative_modules (
          initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
          module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
          PRIMARY KEY (initiative_id, module_id)
        ) STRICT;
      `);
    },
  },
  {
    version: 46,
    name: "initiative updates and milestones",
    up: (sql) => {
      sql.exec(`
        -- Linear's updates: how an initiative is going (on track, at risk, off track) and why.
        CREATE TABLE initiative_updates (
          id TEXT PRIMARY KEY,
          initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
          health TEXT NOT NULL CHECK (health IN ('on_track', 'at_risk', 'off_track')),
          body TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX initiative_updates_initiative ON initiative_updates(initiative_id, created_at);
        -- Named dates inside an initiative, ticked off when reached.
        CREATE TABLE initiative_milestones (
          id TEXT PRIMARY KEY,
          initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          target_date TEXT,
          done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
          created_at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 47,
    name: "work item templates",
    up: (sql) => {
      sql.exec(`
        -- Linear's templates: a project's ready-made work item (title, description, priority,
        -- labels) that pre-fills the create form. Kept by this object, not synced.
        CREATE TABLE work_item_templates (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          description_html TEXT NOT NULL DEFAULT '',
          priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
          label_ids TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX work_item_templates_project ON work_item_templates(project_id);
      `);
    },
  },
  {
    version: 48,
    name: "inbound webhooks",
    up: (sql) => {
      sql.exec(`
        -- A project's secret address that creates work items from anything that can POST JSON
        -- (Zapier, Make, n8n, Sentry, forms). Only the token's hash is kept; it acts as its creator.
        CREATE TABLE inbound_hooks (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          window_start INTEGER NOT NULL DEFAULT 0,
          window_count INTEGER NOT NULL DEFAULT 0
        ) STRICT;
      `);
    },
  },
  {
    version: 49,
    name: "security events",
    up: (sql) => {
      sql.exec(`
        -- Changes to how people join and sign in (approved domains, single sign-on, SCIM) and what a
        -- directory did, for the audit log: the oplog holds only synced work. Kept for a year.
        CREATE TABLE security_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id TEXT NOT NULL,
          action TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          at INTEGER NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 50,
    name: "work item checklists",
    up: (sql) => {
      sql.exec(`
        -- Small to-do lines inside a work item, ticked off one by one. Synced; they go with the
        -- work item (applyCommitted removes them when it is deleted).
        CREATE TABLE checklist_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          work_item_id TEXT NOT NULL,
          text TEXT NOT NULL,
          done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
          sort_order REAL NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX checklist_items_item ON checklist_items(work_item_id);
      `);
    },
  },
  {
    version: 51,
    name: "threaded comment replies",
    up: (sql) => {
      sql.exec(`
        -- Replies link to another comment on the same work item. Clearing a deleted parent is handled
        -- deterministically by applyCommitted so replies survive if the root comment is removed.
        ALTER TABLE comments ADD COLUMN parent_id TEXT;
        CREATE INDEX comments_parent ON comments(parent_id);
      `);
    },
  },
  {
    version: 52,
    name: "recurring work items",
    up: (sql) => {
      sql.exec(`
        -- Scheduled recurring work items (e.g. "every Monday: standup notes").
        CREATE TABLE recurring_work_items (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description_html TEXT NOT NULL DEFAULT '',
          priority TEXT NOT NULL DEFAULT 'none' CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
          state_id TEXT,
          assignee_ids TEXT NOT NULL DEFAULT '[]',
          label_ids TEXT NOT NULL DEFAULT '[]',
          frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
          interval INTEGER NOT NULL DEFAULT 1 CHECK (interval >= 1 AND interval <= 52),
          day_of_week INTEGER,
          day_of_month INTEGER,
          next_run_at INTEGER NOT NULL,
          last_run_at INTEGER,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX recurring_work_items_project ON recurring_work_items(project_id);
        CREATE INDEX recurring_work_items_due ON recurring_work_items(enabled, next_run_at);
      `);
    },
  },
  {
    version: 53,
    name: "budget period and category budgets",
    up: (sql) => {
      sql.exec(`
        -- The period the budget covers, for the planned spend line and the forecast, and an
        -- optional amount per expense category, as a JSON list of {category, amount}.
        ALTER TABLE budgets ADD COLUMN start_date TEXT;
        ALTER TABLE budgets ADD COLUMN end_date TEXT;
        ALTER TABLE budgets ADD COLUMN category_budgets TEXT NOT NULL DEFAULT '[]';
      `);
    },
  },
];

export const WORKSPACE_SCHEMA_VERSION = WORKSPACE_MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0);
