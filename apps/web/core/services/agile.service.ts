import { API_BASE_URL } from "@plane/constants";
import type { TEpicsResponse } from "@/components/epics/epics-data";
import type { TStatusResponse } from "@/components/status/status-data";
import { APIService } from "@/services/api.service";

export type AgileKind = "story" | "task" | "issue" | "epic";
export type AgileSeverity = string;
export type AgileOption = { id: string; name: string };
export type AgileField = AgileOption & {
  type: "text" | "multiline" | "richtext" | "date" | "url" | "number" | "checkbox" | "select";
  options?: string[];
};
export type AgileConfiguration = {
  version: number;
  lanes: AgileOption[];
  estimation_roles: AgileOption[];
  custom_fields: AgileField[];
  wip_limits: Record<string, number>;
  severities: AgileOption[];
  issue_types: AgileOption[];
  workflows: Partial<Record<AgileKind, string[]>>;
  roles: { id: string; name: string; permissions: string[]; members: string[] }[];
  members: (AgileOption & { role: number })[];
  lane_counts: Record<string, Record<string, number>>;
  can_configure: boolean;
  states: (AgileOption & { group: string; count: number; color: string })[];
};
export type AgileProperties = {
  kind: AgileKind;
  issue_type: string;
  severity: AgileSeverity;
  blocked_note: string;
  client_requirement: boolean;
  team_requirement: boolean;
  is_iocaine: boolean;
  lane: string;
  role_points: Record<string, string | null>;
  attributes: Record<string, string | boolean | null>;
  epic_ids: string[];
  version: number;
};
export type AgileItem = AgileProperties & {
  id: string;
  name: string;
  identifier: string;
  state_id: string | null;
  state_name: string;
  state_group: string;
  parent_id: string | null;
  parent_name: string | null;
  parent_identifier: string | null;
  priority: string;
  target_date: string | null;
  updated_at: string;
  state_color: string;
  assignees: AgileOption[];
  labels: (AgileOption & { color: string })[];
  total_role_points: string | null;
  linked_items: number;
  completed_linked_items: number;
  cycles: AgileOption[];
};
export type AgileCycle = AgileOption & {
  start_date: string | null;
  end_date: string | null;
  total: number;
  completed: number;
  blocked: number;
  /** Planned points (stories and issues), and the points the team can take on, if set. */
  points?: string;
  availability?: number | null;
};
export type AgileTeamMember = {
  user_id: string;
  display_name: string;
  role: number;
  open: number;
  closed: number;
  created: number;
  iocaine: number;
  comments: number;
};
export type AgilePage<T> = { results: T[]; count: number; next_page: number | null };
export type AgileChange = {
  id: string;
  version: number;
  created_at: string;
  actor: string;
  changes: Record<string, { before: unknown; after: unknown }>;
};
export type AgileFilters = {
  order?: "backlog" | "sprint" | "kanban";
  page?: number;
  search?: string;
  kind?: string;
  issue_type?: string;
  lane?: string;
  cycle?: string;
  severity?: string;
  blocked?: boolean;
  state?: string;
};
export type AgileTotals = {
  total: number;
  completed: number;
  blocked: number;
  points: string;
  completed_points: string;
  unestimated: number;
  iocaine: number;
};
export type AgileImportSummary = { items: number; sprints: number; pages: number; states: number; warnings: string[] };
export type AgileConnection = {
  id: string;
  provider: string;
  repository: string;
  receiver_path: string | null;
  deliveries: {
    event: string;
    result: { sent?: boolean; changed?: number; status?: number; error?: string };
    created_at: string;
  }[];
};
export type AgileReport = {
  current: AgileTotals;
  snapshots: { day: string; totals: AgileTotals }[];
  velocity: (AgileOption & AgileTotals & { start_date: string | null; end_date: string | null })[];
  average_velocity: string | null;
  forecast_sprints: string | null;
  recorded_from: string | null;
};
export type AgileActivity = {
  id: string;
  created_at: string;
  actor: string;
  verb: string;
  field: string;
  old_value: string | null;
  new_value: string | null;
  issue_id: string;
  name: string;
  identifier: string;
};
export type AgileArchivedItem = AgileOption & { identifier: string; archived_at: string };
export type AgileWikiLink = { id: string; title: string; url: string };
export type AgileWikiPage = AgileOption & { slug: string | null; html?: string; updated_at: string };

class AgileService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }
  private path(slug: string, projectId: string) {
    return `/api/workspaces/${slug}/projects/${projectId}/agile/`;
  }
  /** Every epic in projects this person belongs to, for the workspace Epics page. */
  async workspaceEpics(slug: string): Promise<TEpicsResponse> {
    return (await this.get(`/api/workspaces/${slug}/epics/`)).data;
  }
  /** Open and done stories in projects this person belongs to, for the workspace Status page. */
  async workspaceStatus(slug: string): Promise<TStatusResponse> {
    return (await this.get(`/api/workspaces/${slug}/status/`)).data;
  }
  async config(slug: string, projectId: string): Promise<AgileConfiguration> {
    return (await this.get(`${this.path(slug, projectId)}configuration/`)).data;
  }
  async saveConfig(slug: string, projectId: string, data: AgileConfiguration): Promise<AgileConfiguration> {
    return (await this.patch(`${this.path(slug, projectId)}configuration/`, data)).data;
  }
  async backlog(slug: string, projectId: string, params: AgileFilters): Promise<AgilePage<AgileItem>> {
    return (await this.get(`${this.path(slug, projectId)}backlog/`, { params })).data;
  }
  async exportCsv(slug: string, projectId: string, params: AgileFilters): Promise<Blob> {
    return (
      await this.get(`${this.path(slug, projectId)}backlog/`, {
        params: { ...params, export: "csv" },
        responseType: "blob",
      })
    ).data;
  }
  async item(slug: string, projectId: string, id: string): Promise<AgileItem> {
    return (await this.get(`${this.path(slug, projectId)}items/${id}/`)).data;
  }
  async votes(slug: string, projectId: string, id: string): Promise<{ votes: number; voted: boolean }> {
    return (await this.get(`${this.path(slug, projectId)}items/${id}/vote/`)).data;
  }
  async epics(
    slug: string,
    projectId: string,
    search: string,
    page: number
  ): Promise<AgilePage<AgileOption & { identifier: string }>> {
    return (await this.get(`${this.path(slug, projectId)}epics/`, { params: { search, page } })).data;
  }
  async vote(slug: string, projectId: string, id: string, remove: boolean): Promise<{ votes: number; voted: boolean }> {
    const path = `${this.path(slug, projectId)}items/${id}/vote/`;
    return (remove ? await this.delete(path) : await this.post(path, {})).data;
  }
  async history(slug: string, projectId: string, id: string, page: number): Promise<AgilePage<AgileChange>> {
    return (await this.get(`${this.path(slug, projectId)}items/${id}/history/`, { params: { page } })).data;
  }
  async saveItem(slug: string, projectId: string, id: string, data: AgileProperties): Promise<AgileItem> {
    return (await this.patch(`${this.path(slug, projectId)}items/${id}/`, data)).data;
  }
  async create(
    slug: string,
    projectId: string,
    names: string[],
    kind: AgileKind,
    parentId?: string
  ): Promise<AgileItem[]> {
    return (await this.post(`${this.path(slug, projectId)}backlog/`, { names, kind, parent_id: parentId })).data;
  }
  async cycles(slug: string, projectId: string, search = "", page = 1): Promise<AgilePage<AgileCycle>> {
    return (await this.get(`${this.path(slug, projectId)}cycles/`, { params: { search, page } })).data;
  }
  async team(slug: string, projectId: string) {
    return (await this.get(`${this.path(slug, projectId)}team/`)).data as AgileTeamMember[];
  }
  async setAvailability(slug: string, projectId: string, cycleId: string, availability: number | null) {
    return (await this.post(`${this.path(slug, projectId)}cycles/${cycleId}/availability/`, { availability })).data as {
      availability: number | null;
    };
  }
  async assign(slug: string, projectId: string, ids: string[], cycleId: string | null, includeChildren: boolean) {
    return (
      await this.post(`${this.path(slug, projectId)}assign/`, {
        issue_ids: ids,
        cycle_id: cycleId,
        include_children: includeChildren,
      })
    ).data as { updated: number };
  }
  async reorder(
    slug: string,
    projectId: string,
    id: string,
    anchorId: string,
    position: "before" | "after",
    order: "backlog" | "sprint" | "kanban" = "backlog"
  ) {
    return this.post(`${this.path(slug, projectId)}items/${id}/reorder/`, { anchor_id: anchorId, position, order });
  }
  async move(
    slug: string,
    projectId: string,
    item: AgileItem,
    changes: { state_id?: string; lane?: string; archive?: boolean; anchor_id?: string; position?: "before" | "after" }
  ) {
    return (
      await this.post(`${this.path(slug, projectId)}items/${item.id}/move/`, {
        version: item.version,
        expected_state: item.state_id,
        ...changes,
      })
    ).data;
  }
  async archived(slug: string, projectId: string, page: number): Promise<AgilePage<AgileArchivedItem>> {
    return (await this.get(`${this.path(slug, projectId)}archive/`, { params: { page } })).data;
  }
  async restore(slug: string, projectId: string, id: string) {
    return this.post(`${this.path(slug, projectId)}archive/`, { issue_id: id });
  }
  async reports(slug: string, projectId: string, cycle = "project"): Promise<AgileReport> {
    return (await this.get(`${this.path(slug, projectId)}reports/`, { params: { cycle } })).data;
  }
  async snapshot(slug: string, projectId: string) {
    return this.post(`${this.path(slug, projectId)}reports/`, {});
  }
  async timeline(slug: string, projectId: string, page: number): Promise<AgilePage<AgileActivity>> {
    return (await this.get(`${this.path(slug, projectId)}timeline/`, { params: { page } })).data;
  }
  async exportPack(slug: string, projectId: string, template: boolean): Promise<Blob> {
    return (await this.get(`${this.path(slug, projectId)}portability/`, { params: { template }, responseType: "blob" }))
      .data;
  }
  async importPack(slug: string, projectId: string, file: File, apply: boolean): Promise<AgileImportSummary> {
    const data = new FormData();
    data.set("file", file);
    data.set("apply", String(apply));
    return (await this.post(`${this.path(slug, projectId)}portability/`, data)).data;
  }
  /** GitHub issues, read with a personal token that is used once and not stored. */
  async importGithub(
    slug: string,
    projectId: string,
    repository: string,
    token: string,
    apply: boolean
  ): Promise<AgileImportSummary> {
    const data = new FormData();
    data.set("github_repository", repository);
    data.set("github_token", token);
    data.set("apply", String(apply));
    return (await this.post(`${this.path(slug, projectId)}portability/`, data)).data;
  }
  async transferTargets(
    slug: string,
    projectId: string,
    id: string
  ): Promise<(AgileOption & { identifier: string })[]> {
    return (await this.get(`${this.path(slug, projectId)}items/${id}/transfer/`)).data;
  }
  async transfer(
    slug: string,
    projectId: string,
    item: AgileItem,
    targetProjectId: string
  ): Promise<{ transferred: number; references: { id: string; before: string; after: string }[] }> {
    return (
      await this.post(`${this.path(slug, projectId)}items/${item.id}/transfer/`, {
        project_id: targetProjectId,
        updated_at: item.updated_at,
      })
    ).data;
  }
  async connections(slug: string, projectId: string): Promise<AgileConnection[]> {
    return (await this.get(`${this.path(slug, projectId)}integrations/`)).data;
  }
  async createConnection(
    slug: string,
    projectId: string,
    data: { provider: string; repository?: string; webhook_url?: string }
  ): Promise<{ id: string; secret: string | null; receiver_path: string | null }> {
    return (await this.post(`${this.path(slug, projectId)}integrations/`, data)).data;
  }
  async removeConnection(slug: string, projectId: string, id: string) {
    return this.delete(`${this.path(slug, projectId)}integrations/`, { id });
  }
  async wiki(
    slug: string,
    projectId: string,
    params: { page?: number; search?: string; slug?: string }
  ): Promise<AgilePage<AgileWikiPage>> {
    return (await this.get(`${this.path(slug, projectId)}wiki/`, { params })).data;
  }
  async wikiLinks(slug: string, projectId: string): Promise<AgileWikiLink[]> {
    return (await this.get(`${this.path(slug, projectId)}wiki-links/`)).data;
  }
  async saveWikiLinks(slug: string, projectId: string, links: Partial<AgileWikiLink>[]): Promise<AgileWikiLink[]> {
    return (await this.put(`${this.path(slug, projectId)}wiki-links/`, { links })).data;
  }
  async createWiki(slug: string, projectId: string, name: string, wikiSlug: string): Promise<AgileWikiPage> {
    return (await this.post(`${this.path(slug, projectId)}wiki/`, { name, slug: wikiSlug })).data;
  }
  async renameWiki(slug: string, projectId: string, id: string, wikiSlug: string) {
    return this.patch(`${this.path(slug, projectId)}wiki/`, { id, slug: wikiSlug });
  }
}

export const agileService = new AgileService();
