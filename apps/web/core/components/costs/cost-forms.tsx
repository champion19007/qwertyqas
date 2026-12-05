import { useTranslation } from "@plane/i18n";
import { useState } from "react";
import { format } from "date-fns";
import type { CategoryBudget, ProjectBudget, ProjectExpense } from "@/services/costs.service";
import { costsService } from "@/services/costs.service";
import { planningButton, planningPrimaryButton, planningError, planningInput } from "@/components/planning/styles";

type Props = { workspaceSlug: string; projectId: string; onSaved: () => void };

export function BudgetForm({ workspaceSlug, projectId, onSaved, budget }: Props & { budget: ProjectBudget | null }) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryBudget[]>(budget?.category_budgets ?? []);
  const setCategory = (index: number, change: Partial<CategoryBudget>) =>
    setCategories((list) => list.map((item, i) => (i === index ? { ...item, ...change } : item)));
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError(null);
    try {
      await costsService.budget(workspaceSlug, projectId, {
        currency: String(form.get("currency") ?? "").trim(),
        planned_amount: String(form.get("planned_amount") ?? ""),
        start_date: String(form.get("start_date") ?? "") || null,
        end_date: String(form.get("end_date") ?? "") || null,
        category_budgets: categories
          .map((item) => ({ category: item.category.trim(), amount: item.amount || "0" }))
          .filter((item) => item.category),
      });
      onSaved();
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      onSubmit={save}
      aria-label={t("agile.costs.budget_label")}
      className="space-y-3 rounded border border-strong p-4"
    >
      <fieldset disabled={saving} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-13 text-primary">
            {t("agile.costs.currency")}
            <input
              name="currency"
              required
              minLength={3}
              maxLength={3}
              pattern="[A-Za-z]{3}"
              placeholder="e.g. INR"
              defaultValue={budget?.currency ?? ""}
              className={planningInput}
            />
          </label>
          <label className="block space-y-1 text-13 text-primary">
            {t("agile.costs.planned_budget")}
            <input
              name="planned_amount"
              type="number"
              min={0}
              max={1e12}
              step="0.01"
              required
              defaultValue={budget?.planned_amount ?? "0"}
              className={planningInput}
            />
          </label>
        </div>
        <p className="text-13 text-secondary">One currency per project. It is locked while any expenses exist.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-13 text-primary">
            Budget starts (optional)
            <input name="start_date" type="date" defaultValue={budget?.start_date ?? ""} className={planningInput} />
          </label>
          <label className="block space-y-1 text-13 text-primary">
            Budget ends (optional)
            <input name="end_date" type="date" defaultValue={budget?.end_date ?? ""} className={planningInput} />
          </label>
        </div>
        <p className="text-13 text-secondary">
          With both dates, the report draws the planned spend line and forecasts the end.
        </p>
        <fieldset className="space-y-2">
          <legend className="text-13 font-medium text-primary">Budget per category (optional)</legend>
          {categories.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- rows have no id and are edited in place
            <div key={index} className="grid grid-cols-[1fr_9rem_auto] items-end gap-2">
              <label className="block min-w-0 space-y-1 text-12 text-secondary">
                Category
                <input
                  value={item.category}
                  maxLength={80}
                  required
                  onChange={(event) => setCategory(index, { category: event.target.value })}
                  className={planningInput}
                />
              </label>
              <label className="block min-w-0 space-y-1 text-12 text-secondary">
                Amount
                <input
                  value={item.amount}
                  type="number"
                  min={0}
                  max={1e12}
                  step="0.01"
                  required
                  onChange={(event) => setCategory(index, { amount: event.target.value })}
                  className={planningInput}
                />
              </label>
              <button
                type="button"
                className={planningButton}
                aria-label={`Remove ${item.category || "category"}`}
                onClick={() => setCategories((list) => list.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </div>
          ))}
          {categories.length < 30 && (
            <button
              type="button"
              className={planningButton}
              onClick={() => setCategories((list) => [...list, { category: "", amount: "" }])}
            >
              Add category
            </button>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="text-13 text-primary">
            {error}
          </p>
        )}
        <button type="submit" className={planningPrimaryButton}>
          {saving ? t("agile.config.saving") : t("agile.costs.save_budget")}
        </button>
      </fieldset>
    </form>
  );
}

export function ExpenseForm({
  workspaceSlug,
  projectId,
  onSaved,
  onCancel,
  currency,
  initial,
  categories = [],
}: Props & { onCancel: () => void; currency: string; initial?: ProjectExpense; categories?: string[] }) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError(null);
    try {
      await costsService.saveExpense(
        workspaceSlug,
        projectId,
        {
          spent_on: String(form.get("spent_on") ?? ""),
          amount: String(form.get("amount") ?? ""),
          category: String(form.get("category") ?? "").trim(),
          description: String(form.get("description") ?? "").trim(),
        },
        initial?.id
      );
      onSaved();
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      onSubmit={save}
      aria-label={initial ? t("agile.costs.edit_expense") : t("agile.costs.new_expense")}
      className="space-y-3 rounded border border-strong p-4"
    >
      <fieldset disabled={saving} className="space-y-3">
        <label className="block space-y-1 text-13 text-primary">
          {t("agile.costs.expense_description")}
          <textarea
            name="description"
            rows={2}
            maxLength={2000}
            required
            defaultValue={initial?.description ?? ""}
            className={planningInput}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block min-w-0 space-y-1 text-13 text-primary">
            {t("agile.costs.amount", { currency })}
            <input
              name="amount"
              type="number"
              min="0.01"
              max={1e12}
              step="0.01"
              required
              defaultValue={initial?.amount ?? ""}
              className={planningInput}
            />
          </label>
          <label className="block min-w-0 space-y-1 text-13 text-primary">
            {t("agile.costs.expense_date")}
            <input
              name="spent_on"
              type="date"
              required
              max={format(new Date(), "yyyy-MM-dd")}
              defaultValue={initial?.spent_on ?? format(new Date(), "yyyy-MM-dd")}
              className={planningInput}
            />
          </label>
          <label className="block min-w-0 space-y-1 text-13 text-primary">
            {t("agile.costs.category")}
            <input
              name="category"
              maxLength={80}
              list="expense-categories"
              defaultValue={initial?.category ?? ""}
              className={planningInput}
            />
            <datalist id="expense-categories">
              {categories.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </label>
        </div>
        {error && (
          <p role="alert" className="text-13 text-primary">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={planningPrimaryButton}>
            {saving ? t("agile.config.saving") : t("agile.costs.save_expense")}
          </button>
          <button type="button" className={planningButton} onClick={onCancel}>
            {t("agile.costs.cancel")}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
