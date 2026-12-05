// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026-present Qwertyqas contributors

// A small branded page for the few moments the Worker answers a browser directly (a Google
// sign-in that could not finish). Same look as apps/web/public/auth/magic-link.html.

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const STYLE = `:root{--bg:#fafaf9;--card:#fff;--text:#1c1917;--muted:#57534e;--line:#e7e5e4;--brand:#047857;--brand-text:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--card:#1c1917;--text:#f5f5f4;--muted:#a8a29e;--line:#292524;--brand:#10b981;--brand-text:#052e1f}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem 1rem;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:100%;max-width:26rem;padding:2rem;border:1px solid var(--line);border-radius:1rem;background:var(--card);text-align:center}
.mark{width:3rem;height:3rem;margin:0 auto 1.25rem;display:block}h1{margin:0 0 .5rem;font-size:1.35rem}p{margin:0 0 1.5rem;color:var(--muted)}
a{display:inline-flex;justify-content:center;width:100%;padding:.75rem 1rem;border-radius:.6rem;background:var(--brand);color:var(--brand-text);font-weight:600;text-decoration:none}
a:focus-visible{outline:2px solid var(--brand);outline-offset:2px}`;

const MARK = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="var(--brand)"/><circle cx="30" cy="30" r="17" fill="none" stroke="#fff" stroke-width="6"/><path d="m38 38 14 14" stroke="#fff" stroke-width="6" stroke-linecap="round"/></svg>`;

/** A page with a title, one sentence and a button back to the sign-in page. */
export const messagePage = (title: string, message: string, status: number, headers: HeadersInit = {}) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="robots" content="noindex"><title>${escapeHtml(title)} · Friday</title><style>${STYLE}</style></head>` +
      `<body><main>${MARK}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a href="/">Back to sign-in</a></main></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } }
  );
