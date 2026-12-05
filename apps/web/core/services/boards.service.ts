import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";
import type { PlanningPage, PlanningWorkItem } from "./planning.service";

export type BoardField = {
  id: string;
  name: string;
  type: "text" | "number" | "date" | "select" | "checkbox";
  options?: string[];
};
export type BoardTemplate = { id: string; name: string; description: string; fields: BoardField[] };
export type ProjectBoard = BoardTemplate & { template: string; is_archived: boolean; can_edit: boolean };
export type BoardCard = {
  id: string;
  title: string;
  description: string;
  properties: Record<string, string | number | boolean>;
  issue_id: string | null;
  work_item: PlanningWorkItem | null;
  is_archived: boolean;
  can_edit: boolean;
};
export type CardInput = Pick<BoardCard, "title" | "description" | "issue_id" | "is_archived"> & {
  properties: Record<string, string | number | boolean | null>;
};

class BoardsService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }
  private path(slug: string, projectId: string) {
    return `/api/workspaces/${slug}/projects/${projectId}/`;
  }
  async list(slug: string, projectId: string, page: number): Promise<PlanningPage<ProjectBoard>> {
    return (await this.get(`${this.path(slug, projectId)}boards/`, { params: { page } })).data;
  }
  async templates(slug: string, projectId: string): Promise<BoardTemplate[]> {
    return (await this.get(`${this.path(slug, projectId)}board-templates/`)).data;
  }
  async board(slug: string, projectId: string, id: string): Promise<ProjectBoard> {
    return (await this.get(`${this.path(slug, projectId)}boards/${id}/`)).data;
  }
  async create(
    slug: string,
    projectId: string,
    data: { name: string; description: string; template_id: string }
  ): Promise<ProjectBoard> {
    return (await this.post(`${this.path(slug, projectId)}boards/`, data)).data;
  }
  async update(
    slug: string,
    projectId: string,
    id: string,
    data: Partial<Pick<ProjectBoard, "name" | "description" | "fields" | "is_archived">>
  ): Promise<ProjectBoard> {
    return (await this.patch(`${this.path(slug, projectId)}boards/${id}/`, data)).data;
  }
  async cards(
    slug: string,
    projectId: string,
    boardId: string,
    page: number,
    search: string
  ): Promise<PlanningPage<BoardCard>> {
    return (await this.get(`${this.path(slug, projectId)}boards/${boardId}/cards/`, { params: { page, search } })).data;
  }
  async saveCard(
    slug: string,
    projectId: string,
    boardId: string,
    data: Partial<CardInput>,
    id?: string
  ): Promise<BoardCard> {
    const path = `${this.path(slug, projectId)}boards/${boardId}/cards/`;
    return (id ? await this.patch(`${path}${id}/`, data) : await this.post(path, data)).data;
  }
  async convert(slug: string, projectId: string, boardId: string, cardId: string): Promise<BoardCard> {
    return (await this.post(`${this.path(slug, projectId)}boards/${boardId}/cards/${cardId}/convert/`, {})).data;
  }
}

export const boardsService = new BoardsService();
