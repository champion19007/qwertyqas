import { LayoutDashboard } from "lucide-react";
import { useTranslation } from "@plane/i18n";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import useSWR from "swr";
import type { BoardCard, BoardField } from "@/services/boards.service";
import { boardsService } from "@/services/boards.service";
import { planningButton, planningPrimaryButton, planningError, planningInput } from "@/components/planning/styles";
import { FeatureDialog } from "@/components/planning/feature-dialog";
import { BoardCardEditor } from "./card-editor";
import { BoardSettings } from "./board-settings";

type Props = { workspaceSlug: string; projectId: string; boardId?: string };

export function ProjectBoards({ workspaceSlug, projectId, boardId }: Props) {
  return boardId ? (
    <BoardDetail key={boardId} workspaceSlug={workspaceSlug} projectId={projectId} boardId={boardId} />
  ) : (
    <BoardList workspaceSlug={workspaceSlug} projectId={projectId} />
  );
}

function Pagination({
  page,
  count,
  nextPage,
  onChange,
  disabled = false,
}: {
  page: number;
  count: number;
  nextPage: number | null;
  onChange: (page: number) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  if (page <= 1 && !nextPage) return null;
  return (
    <footer className="flex flex-wrap items-center justify-between gap-3 text-13 text-secondary">
      <p>
        Page {page} · {count} total
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          className={planningButton}
          disabled={disabled || page <= 1}
          onClick={() => onChange(page - 1)}
        >
          {t("agile.boards.previous_page")}
        </button>
        <button
          type="button"
          className={planningButton}
          disabled={disabled || !nextPage}
          onClick={() => onChange(page + 1)}
        >
          {t("agile.boards.next_page")}
        </button>
      </div>
    </footer>
  );
}

function BoardList({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boards = useSWR(["boards", workspaceSlug, projectId, page], () =>
    boardsService.list(workspaceSlug, projectId, page)
  );
  const templates = useSWR(["board-templates", workspaceSlug, projectId], () =>
    boardsService.templates(workspaceSlug, projectId)
  );
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError(null);
    try {
      const board = await boardsService.create(workspaceSlug, projectId, {
        name: String(form.get("name") ?? "").trim(),
        description: String(form.get("description") ?? ""),
        template_id: String(form.get("template") ?? "kanban"),
      });
      navigate(`/${workspaceSlug}/projects/${projectId}/boards/${board.id}`);
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <section
      aria-label={t("agile.boards.project_boards")}
      className="h-full min-w-0 overflow-y-auto px-4 pt-4 pb-8 md:px-[26px]"
    >
      <div className="w-full space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-18 font-bold text-primary">{t("agile.boards.heading")}</h1>
            <p className="mt-1 text-13 text-secondary">{t("agile.boards.intro")}</p>
          </div>
          {!creating && (
            <button className={planningPrimaryButton} type="button" onClick={() => setCreating(true)}>
              {t("agile.boards.new_board")}
            </button>
          )}
        </header>
        {creating && (
          <FeatureDialog
            title={t("agile.boards.new_board")}
            busy={saving}
            onClose={() => {
              setCreating(false);
              setError(null);
            }}
          >
            <form
              onSubmit={create}
              aria-label={t("agile.boards.new_board")}
              className="space-y-4 rounded border border-strong p-4"
            >
              <fieldset disabled={saving} className="space-y-4">
                <label className="block space-y-1 text-13 text-primary">
                  {t("agile.boards.board_name")}
                  <input name="name" required maxLength={255} className={planningInput} />
                </label>
                <label className="block space-y-1 text-13 text-primary">
                  {t("agile.boards.board_description")}
                  <textarea name="description" maxLength={10000} rows={2} className={planningInput} />
                </label>
                <label className="block space-y-1 text-13 text-primary">
                  {t("agile.boards.board_template")}
                  <select name="template" className={planningInput}>
                    {templates.data?.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </select>
                </label>
                {templates.error && (
                  <p role="alert" className="text-13 text-primary">
                    Templates could not be loaded.{" "}
                    <button type="button" className={planningButton} onClick={() => void templates.mutate()}>
                      {t("agile.boards.retry_templates")}
                    </button>
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={!templates.data} className={planningPrimaryButton}>
                    {saving ? t("agile.workbench.creating") : t("agile.boards.create_board")}
                  </button>
                  <button
                    type="button"
                    className={planningButton}
                    onClick={() => {
                      setCreating(false);
                      setError(null);
                    }}
                  >
                    {t("agile.boards.cancel")}
                  </button>
                </div>
              </fieldset>
              {error && (
                <p role="alert" className="mt-3 text-13 text-primary">
                  {error}
                </p>
              )}
            </form>
          </FeatureDialog>
        )}
        {error && !creating && (
          <p role="alert" className="text-13 text-primary">
            {error}
          </p>
        )}
        {boards.isLoading && (
          <p role="status" className="text-13 text-secondary">
            {t("agile.boards.loading_boards")}
          </p>
        )}
        {boards.error ? (
          <div role="alert" className="space-y-2 text-13 text-primary">
            <p>{t("agile.boards.boards_failed")}</p>
            <button type="button" className={planningButton} onClick={() => void boards.mutate()}>
              {t("agile.boards.retry")}
            </button>
          </div>
        ) : (
          boards.data && (
            <>
              {boards.data.count === 0 && (
                // The same empty state as Views and Goals: icon, what it is for, the next step.
                <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-subtle px-6 py-10 text-center">
                  <span className="grid size-10 place-items-center rounded-lg bg-layer-2 text-secondary">
                    <LayoutDashboard className="size-5" />
                  </span>
                  <div>
                    <h2 className="text-14 font-bold text-primary">{t("agile.boards.first_board")}</h2>
                    <p className="mt-1 max-w-xl text-13 leading-6 text-secondary">
                      {t("agile.boards.first_board_body")}
                    </p>
                  </div>
                  <button type="button" className={planningPrimaryButton} onClick={() => setCreating(true)}>
                    {t("agile.boards.choose_template")}
                  </button>
                </div>
              )}
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {boards.data.results.map((board) => (
                  <li
                    key={board.id}
                    className="group relative space-y-1 rounded-lg border border-subtle p-4 transition-colors hover:border-strong hover:bg-layer-1"
                  >
                    <Link
                      to={`/${workspaceSlug}/projects/${projectId}/boards/${board.id}`}
                      className="font-medium break-words text-primary after:absolute after:inset-0 after:rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-strong"
                    >
                      {board.name}
                    </Link>
                    {board.is_archived && (
                      <span className="ml-3 text-13 text-secondary">{t("agile.boards.archived")}</span>
                    )}
                    <p className="text-13 break-words text-secondary">
                      {board.description || `${board.fields.length} card properties`}
                    </p>
                  </li>
                ))}
              </ul>
              {boards.data.count > 0 && (
                <Pagination
                  page={page}
                  count={boards.data.count}
                  nextPage={boards.data.next_page}
                  onChange={setPage}
                  disabled={creating}
                />
              )}
            </>
          )
        )}
      </div>
    </section>
  );
}

/** A card's properties with the grouping field set to a column's value (null: "Not set"). */
const movedProperties = (properties: BoardCard["properties"], fieldId: string, value: string | null) => {
  const { [fieldId]: _old, ...rest } = properties;
  return value === null ? rest : { ...rest, [fieldId]: value };
};

function displayValue(value: string | number | boolean | undefined, t: (key: string) => string): string {
  return typeof value === "boolean"
    ? t(value ? "agile.boards.yes" : "agile.boards.no")
    : value === undefined
      ? t("agile.boards.not_set")
      : String(value);
}

function BoardDetail({ workspaceSlug, projectId, boardId }: Required<Props>) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"board" | "table">("board");
  const [groupId, setGroupId] = useState<string | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState<BoardCard | null | undefined>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [converting, setConverting] = useState<string | null>(null);
  // Dragging a card onto another column sets the grouping field to that column's value.
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  const board = useSWR(["board", workspaceSlug, projectId, boardId], () =>
    boardsService.board(workspaceSlug, projectId, boardId)
  );
  const cards = useSWR(["board-cards", workspaceSlug, projectId, boardId, page, search], () =>
    boardsService.cards(workspaceSlug, projectId, boardId, page, search)
  );
  const grouping = board.data?.fields.find(
    (field) => field.type === "select" && (groupId === undefined || field.id === groupId)
  );
  async function convert(card: BoardCard) {
    setConverting(card.id);
    setError(null);
    try {
      const result = await boardsService.convert(workspaceSlug, projectId, boardId, card.id);
      setNotice(t("agile.boards.linked", { identifier: result.work_item?.identifier ?? "" }));
      void cards.mutate();
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      setConverting(null);
    }
  }
  async function move(cardId: string, value: string | null) {
    const card = cards.data?.results.find((item) => item.id === cardId);
    if (!grouping || !card || (card.properties[grouping.id] ?? null) === value) return;
    const properties = { [grouping.id]: value };
    setError(null);
    // Move it on screen at once; the save below confirms or puts it back.
    void cards.mutate(
      (data) =>
        data && {
          ...data,
          results: data.results.map((item) =>
            item.id === cardId ? { ...item, properties: movedProperties(item.properties, grouping.id, value) } : item
          ),
        },
      { revalidate: false }
    );
    try {
      await boardsService.saveCard(workspaceSlug, projectId, boardId, { properties }, cardId);
      setNotice(t("agile.boards.card_saved"));
    } catch (cause) {
      setError(planningError(cause));
    } finally {
      void cards.mutate();
    }
  }
  function saved() {
    setEditing(undefined);
    setNotice(t("agile.boards.card_saved"));
    void cards.mutate();
  }
  function controls(card: BoardCard) {
    return (
      card.can_edit && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={editing !== undefined || board.data?.is_archived}
            aria-label={t("agile.boards.edit_card_named", { title: card.title })}
            className={planningButton}
            onClick={() => {
              setEditing(card);
              setNotice("");
            }}
          >
            {t("agile.boards.edit")}
          </button>
          {!card.work_item && !card.is_archived && (
            <button
              type="button"
              disabled={editing !== undefined || !!converting || board.data?.is_archived}
              className={planningButton}
              onClick={() => void convert(card)}
            >
              {converting === card.id ? t("agile.workbench.creating") : t("agile.boards.create_work_item")}
            </button>
          )}
        </div>
      )
    );
  }
  function workItem(card: BoardCard) {
    return (
      card.work_item && (
        <Link
          to={`/${workspaceSlug}/browse/${card.work_item.identifier}/`}
          className="text-13 break-words text-accent-primary hover:underline"
        >
          {card.work_item.identifier} · {card.work_item.name}
        </Link>
      )
    );
  }
  const canDrag = (card: BoardCard) =>
    !!grouping && card.can_edit && !card.is_archived && !board.data?.is_archived && editing === undefined;
  function cardContent(card: BoardCard, fields: BoardField[]) {
    return (
      <article
        key={card.id}
        aria-label={card.title}
        draggable={canDrag(card)}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", card.id);
          event.dataTransfer.effectAllowed = "move";
          setDragging(card.id);
        }}
        onDragEnd={() => {
          setDragging(null);
          setDropColumn(null);
        }}
        className={`min-w-0 space-y-3 rounded border border-strong bg-surface-1 p-4 ${canDrag(card) ? "cursor-grab active:cursor-grabbing" : ""} ${dragging === card.id ? "opacity-50" : ""}`}
      >
        <h3 className="font-medium break-words text-primary">
          {card.title}
          {card.is_archived && <span className="ml-2 text-13 text-secondary">{t("agile.boards.archived")}</span>}
        </h3>
        {card.description && <p className="text-13 break-words whitespace-pre-wrap text-primary">{card.description}</p>}
        <dl className="space-y-1 text-13 text-secondary">
          {fields
            .filter((field) => card.properties[field.id] !== undefined && card.properties[field.id] !== "")
            .map((field) => (
              <div key={field.id} className="break-words">
                <dt className="inline font-medium">{field.name}: </dt>
                <dd className="inline">{displayValue(card.properties[field.id], t)}</dd>
              </div>
            ))}
        </dl>
        {workItem(card)}
        {controls(card)}
      </article>
    );
  }
  return (
    <section
      aria-label={t("agile.boards.board_workspace")}
      className="h-full min-w-0 overflow-y-auto px-4 pt-4 pb-8 md:px-[26px]"
    >
      <div className="w-full space-y-5">
        <Link
          to={`/${workspaceSlug}/projects/${projectId}/boards`}
          className="text-13 text-accent-primary hover:underline"
        >
          {t("agile.boards.all_boards")}
        </Link>
        {board.isLoading && (
          <p role="status" className="text-13 text-secondary">
            {t("agile.boards.loading_board")}
          </p>
        )}
        {board.error ? (
          <div role="alert" className="space-y-2 text-13 text-primary">
            <p>{t("agile.boards.board_failed")}</p>
            <button type="button" className={planningButton} onClick={() => void board.mutate()}>
              {t("agile.boards.retry_board")}
            </button>
          </div>
        ) : (
          board.data && (
            <>
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="text-18 font-bold break-words text-primary">{board.data.name}</h1>
                  <p className="mt-1 text-13 break-words text-secondary">{board.data.description}</p>
                  {board.data.is_archived && (
                    <p className="mt-2 text-13 font-medium text-primary">{t("agile.boards.archived_board")}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {board.data.can_edit && (
                    <button
                      type="button"
                      className={planningButton}
                      onClick={() => {
                        setSettingsOpen(true);
                        setNotice("");
                      }}
                    >
                      {t("agile.boards.settings")}
                    </button>
                  )}
                  {editing === undefined && (
                    <button
                      type="button"
                      disabled={board.data.is_archived}
                      className={planningPrimaryButton}
                      onClick={() => {
                        setEditing(null);
                        setNotice("");
                      }}
                    >
                      {t("agile.boards.new_card")}
                    </button>
                  )}
                </div>
              </header>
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
              {settingsOpen && board.data.can_edit && (
                <FeatureDialog title={t("agile.boards.settings")} onClose={() => setSettingsOpen(false)}>
                  {notice && (
                    <p role="status" className="mb-4 text-13 text-primary">
                      {notice}
                    </p>
                  )}
                  <BoardSettings
                    workspaceSlug={workspaceSlug}
                    projectId={projectId}
                    board={board.data}
                    onSaved={() => {
                      setNotice(t("agile.boards.settings_saved"));
                      void board.mutate();
                    }}
                  />
                </FeatureDialog>
              )}
              {editing !== undefined && (
                <FeatureDialog
                  title={editing ? t("agile.boards.edit_card") : t("agile.boards.new_card")}
                  onClose={() => setEditing(undefined)}
                >
                  <BoardCardEditor
                    key={editing?.id ?? "new"}
                    workspaceSlug={workspaceSlug}
                    projectId={projectId}
                    board={board.data}
                    initial={editing ?? undefined}
                    onSaved={saved}
                    onCancel={() => setEditing(undefined)}
                  />
                </FeatureDialog>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <label className="block min-w-0 space-y-1 text-13 text-primary">
                  {t("agile.boards.find_cards")}
                  <input
                    type="search"
                    maxLength={255}
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(1);
                    }}
                    className={planningInput}
                  />
                </label>
                <label className="block space-y-1 text-13 text-primary">
                  {t("agile.boards.view")}
                  <select
                    value={view}
                    onChange={(event) => setView(event.target.value as "board" | "table")}
                    className={planningInput}
                  >
                    <option value="board">{t("agile.boards.view_board")}</option>
                    <option value="table">{t("agile.boards.view_table")}</option>
                  </select>
                </label>
                {view === "board" && (
                  <label className="block min-w-0 space-y-1 text-13 text-primary">
                    {t("agile.boards.group_by")}
                    <select
                      value={grouping?.id ?? ""}
                      onChange={(event) => setGroupId(event.target.value)}
                      className={planningInput}
                    >
                      <option value="">{t("agile.boards.no_grouping")}</option>
                      {board.data.fields
                        .filter((field) => field.type === "select")
                        .map((field) => (
                          <option key={field.id} value={field.id}>
                            {field.name}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </div>
              <p className="text-13 text-secondary">{t("agile.boards.archived_hint")}</p>
              {cards.isLoading && (
                <p role="status" className="text-13 text-secondary">
                  {t("agile.boards.loading_cards")}
                </p>
              )}
              {cards.error ? (
                <div role="alert" className="space-y-2 text-13 text-primary">
                  <p>{t("agile.boards.cards_failed")}</p>
                  <button type="button" className={planningButton} onClick={() => void cards.mutate()}>
                    {t("agile.boards.retry_cards")}
                  </button>
                </div>
              ) : (
                cards.data && (
                  <>
                    {cards.data.count === 0 && (
                      <p className="text-13 text-secondary">
                        {search ? t("agile.boards.no_matching_cards") : t("agile.boards.no_cards")}
                      </p>
                    )}
                    {view === "table" ? (
                      <div className="overflow-x-auto rounded border border-strong">
                        <table className="min-w-full text-left text-13 text-primary">
                          <caption className="sr-only">{board.data.name} cards</caption>
                          <thead>
                            <tr className="border-b border-strong">
                              <th scope="col" className="p-3">
                                {t("agile.boards.col_card")}
                              </th>
                              {board.data.fields.map((field) => (
                                <th key={field.id} scope="col" className="p-3 whitespace-nowrap">
                                  {field.name}
                                </th>
                              ))}
                              <th scope="col" className="p-3">
                                {t("agile.boards.col_work_item")}
                              </th>
                              <th scope="col" className="p-3">
                                {t("agile.boards.col_actions")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {cards.data.results.map((card) => (
                              <tr key={card.id} className="border-b border-subtle">
                                <th scope="row" className="min-w-44 p-3 font-medium">
                                  {card.title}
                                  {card.is_archived && (
                                    <p className="font-normal text-secondary">{t("agile.boards.archived")}</p>
                                  )}
                                </th>
                                {board.data?.fields.map((field) => (
                                  <td key={field.id} className="max-w-64 p-3 break-words">
                                    {displayValue(card.properties[field.id], t)}
                                  </td>
                                ))}
                                <td className="min-w-44 p-3">{workItem(card)}</td>
                                <td className="min-w-44 p-3">{controls(card)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <>
                        {grouping && !board.data?.is_archived && (
                          <p className="text-12 text-tertiary">
                            Drag a card to another column to change its {grouping.name.toLowerCase()}.
                          </p>
                        )}
                        <div className="flex items-start gap-4 overflow-x-auto pb-4">
                          {(grouping ? [...(grouping.options ?? []), null] : [null]).map((value) => {
                            const label = value ?? (grouping ? t("agile.boards.not_set") : t("agile.boards.cards"));
                            const items = (cards.data?.results ?? []).filter(
                              (card) => !grouping || (card.properties[grouping.id] ?? null) === value
                            );
                            const column = value === null ? "unset" : `value:${value}`;
                            return (
                              <section
                                key={column}
                                aria-label={`${label} cards`}
                                onDragOver={(event) => {
                                  if (!dragging) return;
                                  event.preventDefault();
                                  event.dataTransfer.dropEffect = "move";
                                  setDropColumn(column);
                                }}
                                onDragLeave={(event) => {
                                  if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropColumn(null);
                                }}
                                onDrop={(event) => {
                                  event.preventDefault();
                                  setDropColumn(null);
                                  setDragging(null);
                                  void move(event.dataTransfer.getData("text/plain"), value);
                                }}
                                className={`w-80 shrink-0 space-y-3 rounded-md bg-layer-1 p-3 transition-colors ${dropColumn === column ? "bg-accent-subtle outline-2 outline-offset-2 outline-accent-strong" : ""}`}
                              >
                                <h2 className="font-semibold text-primary">
                                  {label} ({items.length})
                                </h2>
                                {items.length === 0 && (
                                  <p className="text-13 text-secondary">{t("agile.boards.group_empty")}</p>
                                )}
                                {items.map((card) =>
                                  cardContent(
                                    card,
                                    board.data?.fields.filter((field) => field.id !== grouping?.id) ?? []
                                  )
                                )}
                              </section>
                            );
                          })}
                        </div>
                      </>
                    )}
                    {cards.data.count > 0 && (
                      <Pagination
                        page={page}
                        count={cards.data.count}
                        nextPage={cards.data.next_page}
                        onChange={setPage}
                        disabled={editing !== undefined}
                      />
                    )}
                  </>
                )
              )}
            </>
          )
        )}
      </div>
    </section>
  );
}
