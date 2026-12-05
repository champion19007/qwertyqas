import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";
import type { PlanningPage } from "./planning.service";

export type CategoryBudget = { category: string; amount: string };
export type ProjectBudget = {
  id: string;
  currency: string;
  planned_amount: string;
  start_date: string | null;
  end_date: string | null;
  category_budgets: CategoryBudget[];
};
export type ProjectExpense = { id: string; spent_on: string; amount: string; category: string; description: string };
export type CostRange = { start_date?: string; end_date?: string };
export type ExpenseFilter = CostRange & { search?: string; category?: string };
export type CostReport = {
  budget: ProjectBudget | null;
  summary: null | {
    expense_cost: string;
    remaining: string;
    start_date: string | null;
    end_date: string | null;
  };
};

class CostsService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }
  private path(slug: string, projectId: string) {
    return `/api/workspaces/${slug}/projects/${projectId}/`;
  }
  async report(slug: string, projectId: string, range: CostRange): Promise<CostReport> {
    return (await this.get(`${this.path(slug, projectId)}budget/`, { params: range })).data;
  }
  async budget(slug: string, projectId: string, data: Omit<ProjectBudget, "id">): Promise<ProjectBudget> {
    return (await this.post(`${this.path(slug, projectId)}budget/`, data)).data;
  }
  async expenses(
    slug: string,
    projectId: string,
    page: number,
    range: ExpenseFilter
  ): Promise<PlanningPage<ProjectExpense>> {
    return (await this.get(`${this.path(slug, projectId)}expenses/`, { params: { page, ...range } })).data;
  }
  async saveExpense(
    slug: string,
    projectId: string,
    data: Omit<ProjectExpense, "id">,
    id?: string
  ): Promise<ProjectExpense> {
    const path = `${this.path(slug, projectId)}expenses/`;
    const config = { params: { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } };
    return (id ? await this.patch(`${path}${id}/`, data, config) : await this.post(path, data, config)).data;
  }
  async removeExpense(slug: string, projectId: string, id: string): Promise<void> {
    await this.delete(`${this.path(slug, projectId)}expenses/${id}/`);
  }
}

export const costsService = new CostsService();
