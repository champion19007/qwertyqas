import { Wallet } from "lucide-react";
import { useTranslation } from "@plane/i18n";
import { useState } from "react";
import useSWR from "swr";
import { formatProjectAmount as amount } from "@/helpers/project-money";
import type { CostRange, ProjectExpense } from "@/services/costs.service";
import { costsService } from "@/services/costs.service";
import {
  planningButton,
  planningPrimaryButton,
  planningTab,
  planningError,
  planningInput,
} from "@/components/planning/styles";
import { FeatureDialog } from "@/components/planning/feature-dialog";
import { BudgetForm, ExpenseForm } from "./cost-forms";
import { byCategory, byMonth, expensesCsv, fromCents, toCents } from "./cost-breakdown";
import type { TCostRow } from "./cost-breakdown";

/** Every expense in the range, all pages, for the breakdowns and the CSV. */
// ponytail: loads every page; fine for a project's expenses, add a server total per group if lists grow to thousands.
async function allExpenses(slug: string, projectId: string, range: CostRange) {
  const results: ProjectExpense[] = [];
  for (let page: number | null = 1; page; ) {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const data = await costsService.expenses(slug, projectId, page, range);
    results.push(...data.results);
    page = data.next_page;
  }
  return results;
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

/** A labelled bar per row, scaled to the largest; the value is written beside each bar. */
function CostBars({ title, rows, currency }: { title: string; rows: TCostRow[]; currency: string }) {
  const max = Math.max(1, ...rows.map((row) => row.cents));
  return (
    <section aria-label={title} className="min-w-0 space-y-3">
      <h2 className="text-13 font-semibold text-primary">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-13 text-secondary">No expenses in this range.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.label} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-13">
              <span className="truncate text-secondary" title={row.label}>
                {row.label}
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-layer-2">
                <span
                  className="block h-full rounded-full bg-accent-primary"
                  style={{ width: `${(row.cents / max) * 100}%` }}
                />
              </span>
              <span className="text-primary tabular-nums">{amount(currency, fromCents(row.cents))}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Props = { workspaceSlug: string; projectId: string };
function Pages({
  page,
  count,
  next,
  onChange,
}: {
  page: number;
  count: number;
  next: number | null;
  onChange: (page: number) => void;
}) {
  const { t } = useTranslation();
  if (page <= 1 && !next) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-13 text-secondary">
      <p>
        Page {page} · {count} total
      </p>
      <div className="flex gap-2">
        <button type="button" className={planningButton} disabled={page <= 1} onClick={() => onChange(page - 1)}>
          {t("agile.costs.previous_page")}
        </button>
        <button type="button" className={planningButton} disabled={!next} onClick={() => onChange(page + 1)}>
          {t("agile.costs.next_page")}
        </button>
      </div>
    </div>
  );
}

export function ProjectCosts({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"report" | "expenses">("report");
  const [range, setRange] = useState<CostRange>({});
  const [rangeVersion, setRangeVersion] = useState(0);
  const [expensePage, setExpensePage] = useState(1);
  const [editing, setEditing] = useState<ProjectExpense | null | undefined>();
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [budgetEditor, setBudgetEditor] = useState(false);
  const report = useSWR(["project-cost-report", workspaceSlug, projectId, range], () =>
    costsService.report(workspaceSlug, projectId, range)
  );
  const expenses = useSWR(
    report.data?.budget ? ["project-expenses", workspaceSlug, projectId, expensePage, range] : null,
    () => costsService.expenses(workspaceSlug, projectId, expensePage, range)
  );
  const everyExpense = useSWR(
    report.data?.budget && tab === "report" ? ["project-expenses-all", workspaceSlug, projectId, range] : null,
    () => allExpenses(workspaceSlug, projectId, range)
  );
  async function exportCsv(currency: string) {
    try {
      const list = everyExpense.data ?? (await allExpenses(workspaceSlug, projectId, range));
      download(
        `expenses${range.start_date ? `-from-${range.start_date}` : ""}${range.end_date ? `-to-${range.end_date}` : ""}.csv`,
        expensesCsv(list, currency)
      );
    } catch (cause) {
      setError(planningError(cause));
    }
  }
  function refresh(message: string) {
    setNotice(message);
    setEditing(undefined);
    setBudgetEditor(false);
    void report.mutate();
    void expenses.mutate();
    void everyExpense.mutate();
  }
  async function remove() {
    if (!deleting) return;
    setBusy(true);
    setError(null);
    try {
      await costsService.removeExpense(workspaceSlug, projectId, deleting);
      setDeleting(null);
      refresh(t("agile.costs.entry_removed"));
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setBusy(false);
    }
  }
  function applyRange(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const start = String(form.get("start_date") ?? "");
    const end = String(form.get("end_date") ?? "");
    setRange({ ...(start ? { start_date: start } : {}), ...(end ? { end_date: end } : {}) });
    setExpensePage(1);
  }
  const budget = report.data?.budget;
  const summary = report.data?.summary;
  return (
    <section
      aria-label={t("agile.costs.page_label")}
      className="h-full min-w-0 overflow-y-auto px-4 pt-4 pb-8 md:px-[26px]"
    >
      <div className="w-full space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-18 font-bold text-primary">{t("agile.costs.heading")}</h1>
            <p className="mt-1 text-13 text-secondary">
              Compare the project budget with recorded expenses. Only project administrators can view or change costs.
            </p>
          </div>
          {budget && (
            <button type="button" className={planningButton} onClick={() => setBudgetEditor(true)}>
              {t("agile.costs.edit_budget")}
            </button>
          )}
        </header>
        {report.isLoading && (
          <p role="status" className="text-13 text-secondary">
            {t("agile.costs.loading")}
          </p>
        )}
        {report.error ? (
          <div role="alert" className="space-y-2 text-13 text-primary">
            <p>{t("agile.costs.costs_failed")}</p>
            <button type="button" className={planningButton} onClick={() => void report.mutate()}>
              {t("agile.costs.retry_costs")}
            </button>
          </div>
        ) : (
          report.data && (
            <>
              {notice && (
                <p role="status" className="text-13 text-primary">
                  {notice}
                </p>
              )}
              {error && (
                <p role="alert" className="text-13 text-primary">
                  {error}
                </p>
              )}
              {!budget ? (
                // The same empty state as Views, Goals and Boards: icon, what it is for, the next step.
                <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-subtle px-6 py-10 text-center">
                  <span className="grid size-10 place-items-center rounded-lg bg-layer-2 text-secondary">
                    <Wallet className="size-5" />
                  </span>
                  <div>
                    <h2 className="text-14 font-bold text-primary">{t("agile.costs.set_budget_title")}</h2>
                    <p className="mt-1 max-w-xl text-13 leading-6 text-secondary">
                      Choose a currency and a planned amount to start comparing expenses with your budget.
                    </p>
                  </div>
                  <button type="button" className={planningPrimaryButton} onClick={() => setBudgetEditor(true)}>
                    {t("agile.costs.set_budget")}
                  </button>
                </div>
              ) : (
                <>
                  <nav aria-label={t("agile.costs.views")} className="flex gap-6 border-b border-subtle">
                    {(["report", "expenses"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        disabled={editing !== undefined || busy}
                        aria-pressed={tab === value}
                        className={planningTab}
                        onClick={() => {
                          setTab(value);
                          setDeleting(null);
                          setError(null);
                        }}
                      >
                        {t(`agile.costs.tab_${value}`)}
                      </button>
                    ))}
                  </nav>
                  {tab === "expenses" && (
                    <button
                      type="button"
                      className={planningPrimaryButton}
                      onClick={() => {
                        setEditing(null);
                        setNotice("");
                      }}
                    >
                      {t("agile.costs.new_expense")}
                    </button>
                  )}
                  <form
                    key={rangeVersion}
                    onSubmit={applyRange}
                    aria-label={t("agile.costs.date_range")}
                    className="flex flex-wrap items-end gap-3 rounded-md bg-layer-1 p-3"
                  >
                    <label className="block space-y-1 text-13 text-primary">
                      From date (optional)
                      <input
                        type="date"
                        name="start_date"
                        defaultValue={range.start_date ?? ""}
                        className={planningInput}
                      />
                    </label>
                    <label className="block space-y-1 text-13 text-primary">
                      To date (optional)
                      <input
                        type="date"
                        name="end_date"
                        defaultValue={range.end_date ?? ""}
                        className={planningInput}
                      />
                    </label>
                    <button type="submit" className={planningButton}>
                      {t("agile.costs.apply_dates")}
                    </button>
                    <button
                      type="button"
                      className={planningButton}
                      onClick={() => {
                        setRange({});
                        setExpensePage(1);
                        setRangeVersion((value) => value + 1);
                      }}
                    >
                      {t("agile.costs.all_dates")}
                    </button>
                  </form>
                  <p className="text-13 text-secondary">
                    {range.start_date || range.end_date
                      ? t("agile.costs.range", {
                          start: range.start_date ?? t("agile.costs.earliest"),
                          end: range.end_date ?? t("agile.costs.latest"),
                        })
                      : t("agile.costs.range_all")}
                  </p>
                  {tab === "report" && summary && (
                    <section
                      aria-label={t("agile.costs.summary")}
                      className="grid gap-6 border-b border-subtle py-5 sm:grid-cols-3"
                    >
                      {[
                        [t("agile.costs.planned_budget"), budget.planned_amount],
                        [t("agile.costs.expense_cost"), summary.expense_cost],
                        [t("agile.costs.remaining"), summary.remaining],
                      ].map(([label, value]) => (
                        <div key={label} className="min-w-0">
                          <h2 className="text-13 text-secondary">{label}</h2>
                          <p className="mt-2 text-20 font-semibold break-words text-primary">
                            {amount(budget.currency, value)}
                          </p>
                        </div>
                      ))}
                    </section>
                  )}
                  {tab === "report" &&
                    summary &&
                    (() => {
                      const planned = toCents(budget.planned_amount);
                      const spent = toCents(summary.expense_cost);
                      const used = planned > 0 ? Math.round((spent / planned) * 100) : 0;
                      const tone =
                        used > 100 ? "bg-danger-primary" : used >= 80 ? "bg-warning-primary" : "bg-accent-primary";
                      return (
                        <>
                          {planned > 0 && (
                            <section aria-label="Budget used" className="space-y-2">
                              <div className="flex flex-wrap items-baseline justify-between gap-2 text-13">
                                <span className="font-semibold text-primary">{used}% of the budget used</span>
                                <span className="text-secondary">
                                  {used > 100
                                    ? `Over budget by ${amount(budget.currency, fromCents(spent - planned))}`
                                    : used >= 80
                                      ? "Close to the budget"
                                      : "Within budget"}
                                </span>
                              </div>
                              <div
                                role="progressbar"
                                aria-valuenow={used}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-label="Budget used"
                                className="h-2.5 overflow-hidden rounded-full bg-layer-2"
                              >
                                <div
                                  className={`h-full rounded-full ${tone}`}
                                  style={{ width: `${Math.min(used, 100)}%` }}
                                />
                              </div>
                            </section>
                          )}
                          {everyExpense.data && (
                            <div className="grid gap-8 md:grid-cols-2">
                              <CostBars
                                title="By category"
                                rows={byCategory(everyExpense.data)}
                                currency={budget.currency}
                              />
                              <CostBars title="By month" rows={byMonth(everyExpense.data)} currency={budget.currency} />
                            </div>
                          )}
                          <div>
                            <button
                              type="button"
                              className={planningButton}
                              onClick={() => void exportCsv(budget.currency)}
                            >
                              Export expenses (CSV)
                            </button>
                          </div>
                        </>
                      );
                    })()}
                  {tab === "expenses" && (
                    <>
                      {editing !== undefined && (
                        <FeatureDialog
                          title={editing ? t("agile.costs.edit_expense") : t("agile.costs.new_expense")}
                          onClose={() => setEditing(undefined)}
                        >
                          <ExpenseForm
                            key={editing?.id ?? "new"}
                            workspaceSlug={workspaceSlug}
                            projectId={projectId}
                            currency={budget.currency}
                            initial={editing ?? undefined}
                            onSaved={() => refresh(t("agile.costs.expense_saved"))}
                            onCancel={() => setEditing(undefined)}
                          />
                        </FeatureDialog>
                      )}
                      {expenses.isLoading && (
                        <p role="status" className="text-13 text-secondary">
                          {t("agile.costs.loading_expenses")}
                        </p>
                      )}
                      {expenses.error ? (
                        <div role="alert" className="space-y-2 text-13 text-primary">
                          <p>{t("agile.costs.expenses_failed")}</p>
                          <button type="button" className={planningButton} onClick={() => void expenses.mutate()}>
                            {t("agile.costs.retry_expenses")}
                          </button>
                        </div>
                      ) : (
                        expenses.data && (
                          <>
                            {expenses.data.count === 0 && (
                              <p className="text-13 text-secondary">{t("agile.costs.no_expenses")}</p>
                            )}
                            <ul className="divide-y divide-(--border-subtle)">
                              {expenses.data.results.map((expense) => (
                                <li key={expense.id} className="space-y-2 py-4 text-13 text-primary">
                                  <div className="flex flex-wrap justify-between gap-2">
                                    <p className="font-medium break-words">{expense.description}</p>
                                    <p>{amount(budget.currency, expense.amount)}</p>
                                  </div>
                                  <p className="text-secondary">
                                    {expense.spent_on}
                                    {expense.category ? ` · ${expense.category}` : ""}
                                  </p>
                                  <div className="flex flex-wrap gap-2">
                                    <button
                                      type="button"
                                      disabled={editing !== undefined}
                                      aria-label={t("agile.costs.edit_expense_named", {
                                        description: expense.description,
                                      })}
                                      className={planningButton}
                                      onClick={() => setEditing(expense)}
                                    >
                                      {t("agile.costs.edit")}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={editing !== undefined}
                                      aria-label={t("agile.costs.remove_expense_named", {
                                        description: expense.description,
                                      })}
                                      className={planningButton}
                                      onClick={() => setDeleting(expense.id)}
                                    >
                                      {t("agile.costs.remove")}
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                            {expenses.data.count > 0 && (
                              <Pages
                                page={expensePage}
                                count={expenses.data.count}
                                next={expenses.data.next_page}
                                onChange={setExpensePage}
                              />
                            )}
                          </>
                        )
                      )}
                    </>
                  )}
                  {deleting && (
                    <section role="alert" className="space-y-3 rounded border border-strong p-4 text-13 text-primary">
                      <p>Remove this expense?</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy} className={planningButton} onClick={() => void remove()}>
                          {t("agile.costs.confirm_removal")}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className={planningButton}
                          onClick={() => setDeleting(null)}
                        >
                          {t("agile.costs.cancel_removal")}
                        </button>
                      </div>
                    </section>
                  )}
                </>
              )}
            </>
          )
        )}
        {budgetEditor && report.data && (
          <FeatureDialog
            title={budget ? t("agile.costs.edit_budget_title") : t("agile.costs.set_budget_dialog")}
            onClose={() => setBudgetEditor(false)}
          >
            <BudgetForm
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              budget={budget ?? null}
              onSaved={() => refresh(t("agile.costs.budget_saved"))}
            />
          </FeatureDialog>
        )}
      </div>
    </section>
  );
}
