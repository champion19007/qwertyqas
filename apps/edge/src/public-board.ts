// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// Public pages, readable without signing in (no script; every value escaped; the response's
// Content-Security-Policy allows nothing but inline styles):
// - a published project (/spaces/issues/<anchor>): work items grouped by state, as a board or a
//   list, with a like button, Taiga's "looking for people" note and an optional contact form;
// - one of its work items (/spaces/issues/<anchor>/<KEY-12>);
// - Discover (/spaces/discover): the published projects their admins chose to list.

type TBoard = {
  anchor: string;
  project: { name: string; identifier: string; description: string };
  contact: boolean;
  lookingForPeople: string | null;
  layout: "kanban" | "list";
  states: { id: string; name: string; state_group: string; color: string }[];
  items: {
    key: string;
    name: string;
    stateId: string;
    priority: string;
    labels: string[];
    targetDate: string | null;
  }[];
};

type TItemPage = {
  anchor: string;
  project: TBoard["project"];
  item: TBoard["items"][number];
  state: string;
  description: string;
};

type TDirectoryEntry = {
  anchor: string;
  name: string;
  description: string;
  lookingForPeople: number;
  lookingNote: string;
  featured: number;
  activity: number;
  likes: number;
};

export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const GROUP_ORDER = ["backlog", "unstarted", "started", "completed", "cancelled"];
const COLOR = /^#[0-9a-f]{3,8}$/i;

const STYLE = `
:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#1d2433;--muted:#667085;--card:#fff;--line:#e4e7ec;--brand:#047857;--brand-fg:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#111318;--fg:#e8eaef;--muted:#98a2b3;--card:#1b1e25;--line:#2b2f38;--brand:#10b981;--brand-fg:#052e1f}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--fg)}
a{color:inherit}header{padding:20px 16px 8px;max-width:1400px;margin:0 auto}h1{font-size:20px;margin:0}
header p{margin:4px 0 0;color:var(--muted)}.desc{white-space:pre-wrap;max-width:70ch}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.pill{border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12px;background:var(--card)}
.looking{border-color:var(--brand);color:var(--brand)}
button,.button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:8px;padding:4px 12px;cursor:pointer;text-decoration:none}
.primary{background:var(--brand);color:var(--brand-fg);border-color:var(--brand)}
.notice{margin:10px 0 0;padding:8px 12px;border-radius:8px;background:var(--card);border:1px solid var(--line)}
main{padding:8px 16px 32px;max-width:1400px;margin:0 auto;display:grid;gap:12px}
main.kanban{grid-auto-flow:column;grid-auto-columns:minmax(260px,1fr);overflow-x:auto}
.col{background:transparent}h2{font-size:13px;margin:8px 0;display:flex;align-items:center;gap:8px}
.dot{width:10px;height:10px;border-radius:50%;display:inline-block}.count{color:var(--muted);font-weight:400}
ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px}
.card a{text-decoration:none}.card a:hover .name{text-decoration:underline}
.key{color:var(--muted);font-size:12px}.pri{text-transform:capitalize}.name{margin-top:2px;overflow-wrap:anywhere}
.meta{margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;font-size:12px;color:var(--muted)}
.label{border:1px solid var(--line);border-radius:999px;padding:0 8px}.empty{color:var(--muted);font-size:12px;padding:4px 0}
form.contact{display:grid;gap:8px;max-width:520px}form.contact input,form.contact textarea{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg)}
.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
section.page{max-width:900px}article.item{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px}
.search{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.search input{font:inherit;padding:4px 8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
footer{text-align:center;color:var(--muted);font-size:12px;padding:0 16px 24px}
`;

const page = (title: string, header: string, main: string, mainClass = "") => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header>${header}</header>
<main class="${mainClass}">${main}</main>
<footer>Shared from Friday · <a href="/spaces/discover">Discover public projects</a></footer>
</body>
</html>`;

const NOTICES: Record<string, string> = {
  sent: "Thanks, your message was sent to the project's admins.",
  liked: "Thanks for the like.",
  unliked: "Like removed.",
  limit: "Too many messages from your network. Please try again later.",
  invalid: "Please give a valid email address and a message.",
  failed: "The message could not be sent. Please try again later.",
};

const workItemPath = (anchor: string, key: string) =>
  `/spaces/issues/${encodeURIComponent(anchor)}/${encodeURIComponent(key)}`;

/** A published project's page; `likes` and `notice` come from the request, not the cached board. */
export const renderBoard = (board: TBoard, likes = 0, notice = "") => {
  const states = board.states.toSorted(
    (a, b) => GROUP_ORDER.indexOf(a.state_group) - GROUP_ORDER.indexOf(b.state_group)
  );
  const column = (state: TBoard["states"][number]) => {
    const items = board.items.filter((item) => item.stateId === state.id);
    const cards = items
      .map(
        (item) => `<li class="card"><a href="${workItemPath(board.anchor, item.key)}">
  <div class="key">${escapeHtml(item.key)}${item.priority !== "none" ? ` · <span class="pri">${escapeHtml(item.priority)}</span>` : ""}</div>
  <div class="name">${escapeHtml(item.name)}</div></a>
  ${item.labels.length > 0 || item.targetDate ? `<div class="meta">${item.labels.map((label) => `<span class="label">${escapeHtml(label)}</span>`).join("")}${item.targetDate ? `<span class="due">Due ${escapeHtml(item.targetDate)}</span>` : ""}</div>` : ""}
</li>`
      )
      .join("");
    const color = COLOR.test(state.color) ? state.color : "#888888";
    return `<section class="col"><h2><span class="dot" style="background:${color}"></span>${escapeHtml(state.name)} <span class="count">${items.length}</span></h2><ul>${cards || '<li class="empty">Nothing here</li>'}</ul></section>`;
  };
  const anchor = encodeURIComponent(board.anchor);
  const header = `<h1>${escapeHtml(board.project.name)}</h1>
${board.project.description ? `<p class="desc">${escapeHtml(board.project.description)}</p>` : ""}
<p>${board.items.length} work items · read-only</p>
<div class="bar">
  <form method="post" action="/spaces/like/${anchor}"><button type="submit" title="Sign in to like this project">♥ Like · ${likes}</button></form>
  ${board.lookingForPeople ? `<span class="pill looking">Looking for people: ${escapeHtml(board.lookingForPeople)}</span>` : ""}
</div>
${NOTICES[notice] ? `<p class="notice" role="status">${escapeHtml(NOTICES[notice])}</p>` : ""}`;
  const contact = board.contact
    ? `<section class="col" style="grid-column:1/-1"><h2>Contact the project</h2>
<form class="contact" method="post" action="/spaces/contact/${anchor}">
  <input name="name" maxlength="100" placeholder="Your name" aria-label="Your name">
  <input name="email" type="email" maxlength="254" required placeholder="Your email (for the reply)" aria-label="Your email">
  <textarea name="message" required maxlength="4000" rows="4" placeholder="Your message" aria-label="Your message"></textarea>
  <div class="trap" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
  <button class="primary" type="submit">Send to the project's admins</button>
</form></section>`
    : "";
  if (board.layout === "list" || !contact) {
    return page(board.project.name, header, `${states.map(column).join("")}${contact}`, board.layout);
  }
  // On a board, the contact form goes below the columns rather than becoming one.
  return page(board.project.name, header, states.map(column).join(""), board.layout).replace(
    "</main>",
    `</main><main>${contact}</main>`
  );
};

/** One work item of a published project. */
export const renderItem = (data: TItemPage) => {
  const back = `/spaces/issues/${encodeURIComponent(data.anchor)}`;
  const header = `<p><a href="${back}">← ${escapeHtml(data.project.name)}</a></p><h1>${escapeHtml(data.item.name)}</h1>
<div class="bar"><span class="pill">${escapeHtml(data.item.key)}</span><span class="pill">${escapeHtml(data.state)}</span>
${data.item.priority !== "none" ? `<span class="pill">Priority: ${escapeHtml(data.item.priority)}</span>` : ""}
${data.item.targetDate ? `<span class="pill">Due ${escapeHtml(data.item.targetDate)}</span>` : ""}
${data.item.labels.map((label) => `<span class="pill">${escapeHtml(label)}</span>`).join("")}</div>`;
  const body = `<section class="page"><article class="item">${
    data.description ? `<p class="desc">${escapeHtml(data.description)}</p>` : '<p class="empty">No description.</p>'
  }</article></section>`;
  return page(`${data.item.key} ${data.item.name}`, header, body);
};

const SORTS: [string, string][] = [
  ["", "Featured"],
  ["liked", "Most liked"],
  ["active", "Most active"],
  ["new", "Newest"],
];

/** Discover: the published projects listed by their admins, searched and sorted. */
export const renderDiscover = (entries: TDirectoryEntry[], search: string, sort: string) => {
  const header = `<h1>Discover public projects</h1>
<p>Projects whose teams chose to share them. Anyone can read them; signed-in people can like them.</p>
<form class="search" method="get" action="/spaces/discover">
  <input name="q" value="${escapeHtml(search)}" maxlength="100" placeholder="Search projects" aria-label="Search projects">
  <select name="sort" aria-label="Sort">${SORTS.map(([value, label]) => `<option value="${value}"${value === sort ? " selected" : ""}>${label}</option>`).join("")}</select>
  <button type="submit">Search</button>
</form>`;
  const cards = entries
    .map(
      (entry) => `<li class="card"><a href="/spaces/issues/${encodeURIComponent(entry.anchor)}">
  <div class="name"><strong>${escapeHtml(entry.name)}</strong>${entry.featured ? ' <span class="pill">Featured</span>' : ""}</div>
  ${entry.description ? `<div class="desc key">${escapeHtml(entry.description)}</div>` : ""}
  <div class="meta"><span>♥ ${entry.likes}</span><span>${entry.activity} updates in 30 days</span>
  ${entry.lookingForPeople ? `<span class="label looking">Looking for people${entry.lookingNote ? `: ${escapeHtml(entry.lookingNote)}` : ""}</span>` : ""}</div>
</a></li>`
    )
    .join("");
  return page(
    "Discover public projects",
    header,
    `<section class="page"><ul>${cards || '<li class="empty">No public projects match.</li>'}</ul></section>`
  );
};

/** Headers for a public page: cached briefly, never framed, no script or outside loads. */
export const PUBLIC_PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "public, max-age=60",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
  "referrer-policy": "no-referrer",
};
