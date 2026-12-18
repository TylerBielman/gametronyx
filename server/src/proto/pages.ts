// The two pages proto.gametronyx.com draws itself: the password page and the list of prototypes. Plain HTML with the
// site's colours (DESIGN §4.4), sized for phones first. Everything shown is escaped.
import type { ProtoRow } from './store.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>
  :root { --page:#cfc8b6; --paper:#f1ecdf; --field:#fbf8f0; --line:#a9a18b; --line-2:#7d7663; --char:#262521;
          --fg:#262521; --fg-3:#57524a; --fg-inverse:#ece6d6; --red:#bf3a1b; --red-text:#922b14; --lcd:#a6b389; --lcd-ink:#26301b; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { background: var(--char); color: var(--fg-inverse); padding: 14px 20px; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; font-size: 14px; }
  header span { color: var(--lcd); }
  main { max-width: 440px; margin: 0 auto; padding: 32px 20px; }
  .panel { background: var(--paper); border: 1px solid var(--line); border-radius: 10px; padding: 22px; }
  h1 { font-size: 20px; text-transform: uppercase; letter-spacing: .08em; margin: 0 0 6px; }
  p { margin: 0 0 16px; color: var(--fg-3); }
  label { display: block; font-size: 14px; font-weight: 600; margin: 14px 0 6px; }
  input { width: 100%; font: inherit; padding: 12px; background: var(--field); border: 1px solid var(--line-2); border-radius: 6px; color: var(--fg); }
  button, .btn { display: inline-block; width: 100%; margin-top: 20px; padding: 13px; font: inherit; font-weight: 700; letter-spacing: .08em;
    text-transform: uppercase; text-align: center; text-decoration: none; color: #fff; background: var(--red); border: 0; border-radius: 6px; cursor: pointer; }
  .err { color: var(--red-text); font-weight: 600; }
  ul { list-style: none; margin: 0; padding: 0; }
  li + li { margin-top: 12px; }
  li a.game { display: block; padding: 16px; background: var(--char); color: var(--fg-inverse); border-radius: 8px; text-decoration: none; }
  li a.game strong { display: block; color: var(--lcd); letter-spacing: .06em; text-transform: uppercase; }
  li a.game small { color: var(--fg-inverse); opacity: .8; }
  .foot { margin-top: 24px; font-size: 14px; text-align: center; }
  .foot a { color: var(--red-text); }
</style>
</head>
<body>
<header>Gametronyx <span>Prototypes</span></header>
<main>${body}</main>
</body>
</html>`;
}

export function passwordPage({ next, error, name, ready }: { next: string; error?: string; name?: string; ready: boolean }): string {
  if (!ready) {
    return page(
      'Gametronyx prototypes',
      `<div class="panel"><h1>Not open yet</h1><p>Tyler hasn't set the password for prototypes yet.</p></div>`,
    );
  }
  return page(
    'Gametronyx prototypes',
    `<form class="panel" method="post" action="/enter">
  <h1>Private prototype</h1>
  <p>Enter the password Tyler gave you.</p>
  ${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
  <input type="hidden" name="next" value="${esc(next)}">
  <label for="name">Your name</label>
  <input id="name" name="name" autocomplete="nickname" maxlength="24" required value="${esc(name ?? '')}" placeholder="What the other player sees">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Enter</button>
</form>`,
  );
}

export function listPage({ name, protos }: { name: string; protos: ProtoRow[] }): string {
  const items = protos.length
    ? `<ul>${protos
        .map((p) => `<li><a class="game" href="/${esc(p.slug)}/"><strong>${esc(p.title)}</strong><small>Build ${p.version} · ${esc(p.updated_at.slice(0, 10))}</small></a></li>`)
        .join('')}</ul>`
    : '<p>No prototypes yet.</p>';
  return page(
    'Gametronyx prototypes',
    `<div class="panel"><h1>Prototypes</h1><p>Signed in as ${esc(name)}.</p>${items}</div>
<p class="foot"><a href="/leave">Sign out</a></p>`,
  );
}

export function notFoundPage(): string {
  return page('Not found', `<div class="panel"><h1>Not here</h1><p>There's no prototype at this address.</p><a class="btn" href="/">See the prototypes</a></div>`);
}
