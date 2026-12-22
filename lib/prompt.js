/**
 * Action prompt rendering: placeholders available in text-action templates.
 * Pure module — no chrome.* APIs.
 */

// {{context}} was a placeholder until the per-action Page context checkbox
// replaced it (see migrateContextPlaceholder)
export const ACTION_PLACEHOLDERS = ['text', 'pageTitle', 'pageUrl'];

// Page data read from the tab: the surrounding text plus title and URL
const PAGE_VAR_NAMES = ['context', 'pageTitle', 'pageUrl'];
const TEMPLATE_PAGE_VARS = ACTION_PLACEHOLDERS.filter(name => name !== 'text');
const PLACEHOLDER_RE = new RegExp(`\\{\\{(${ACTION_PLACEHOLDERS.join('|')})\\}\\}`, 'g');
const PAGE_VARS_RE = new RegExp(`\\{\\{(${TEMPLATE_PAGE_VARS.join('|')})\\}\\}`);
const CONTEXT_PLACEHOLDER_RE = /[ \t]*\{\{context\}\}/g;

/**
 * Substitutes action placeholders in a single pass. A function replacer keeps
 * values literal (`$&`, `$1` are not expanded) and inserted values are never
 * re-scanned, so a selection containing `{{pageUrl}}` stays as typed.
 * Missing vars render as ''; unknown `{{x}}` tokens pass through untouched.
 * @param {string} template
 * @param {{ text?: string, pageTitle?: string, pageUrl?: string }} vars
 * @returns {string}
 */
export function renderActionPrompt(template, vars = {}) {
  return String(template ?? '').replace(PLACEHOLDER_RE, (_, name) => {
    const value = vars[name];
    return value == null ? '' : String(value);
  });
}

/**
 * True when the template places the page title or URL.
 * @param {string} template
 * @returns {boolean}
 */
export function templateUsesPageVars(template) {
  return PAGE_VARS_RE.test(String(template ?? ''));
}

/**
 * Validates page vars carried in a retry spec (round-tripped through the
 * content script): an object with a string for every page placeholder.
 * Returns a clean copy with only those keys, or null.
 * @param {unknown} vars
 * @returns {{ context: string, pageTitle: string, pageUrl: string } | null}
 */
export function sanitizePageVars(vars) {
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return null;
  const clean = {};
  for (const name of PAGE_VAR_NAMES) {
    if (typeof vars[name] !== 'string') return null;
    clean[name] = vars[name];
  }
  return clean;
}

/**
 * A window of at most `max` chars around the selection `[start, end)`,
 * centred on it, with `…` marking each side that was cut.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {number} [max=2000]
 * @returns {string}
 */
export function windowAround(text, start, end, max = 2000) {
  const str = String(text ?? '');
  if (str.length <= max) return str;
  const s = Math.max(0, Math.min(start, str.length));
  const e = Math.max(s, Math.min(end, str.length));
  if (e - s > max) return str.slice(s, e);

  const budget = max - (e - s);
  let from = s - Math.floor(budget / 2);
  let to = e + (budget - Math.floor(budget / 2));
  if (from < 0) { to -= from; from = 0; }
  if (to > str.length) { from -= to - str.length; to = str.length; }
  from = Math.max(0, from);

  return (from > 0 ? '…' : '') + str.slice(from, to) + (to < str.length ? '…' : '');
}

/**
 * Collapse whitespace in page text for the prompt: a run with two or more
 * line breaks becomes one paragraph break ("\n\n"), any other run one space;
 * leading and trailing whitespace goes. `start`/`end` (the selection in
 * `text`) are remapped to the same characters in the result.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {{ text: string, start: number, end: number }}
 */
export function collapseWhitespace(text, start, end) {
  const str = String(text ?? '');
  const map = new Array(str.length + 1);
  let out = '';
  let i = 0;
  while (i < str.length) {
    if (/\s/.test(str[i])) {
      let j = i;
      let breaks = 0;
      while (j < str.length && /\s/.test(str[j])) {
        if (str[j] === '\n') breaks++;
        j++;
      }
      for (let k = i; k < j; k++) map[k] = out.length;
      if (out && j < str.length) out += breaks >= 2 ? '\n\n' : ' ';
      i = j;
    } else {
      map[i] = out.length;
      out += str[i];
      i++;
    }
  }
  map[str.length] = out.length;
  const at = (n) => map[Math.max(0, Math.min(Number(n) || 0, str.length))];
  const s = at(start);
  return { text: out, start: s, end: Math.max(s, at(end)) };
}

// A selection this long leaves at most a quarter of the 2000-char window for
// new text: repeating it costs more tokens than the context is worth
const MAX_REPEATED_SELECTION = 1500;

/**
 * The text around the selection `[start, end)` for the <page_context> block:
 * whitespace collapsed, windowed around the selection. '' when it would
 * mostly repeat the selection, which the prompt already has in <text>: a long
 * selection (MAX_REPEATED_SELECTION) or one covering the whole block.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {string}
 */
export function surroundingText(text, start, end) {
  const c = collapseWhitespace(text, start, end);
  const selected = c.text.slice(c.start, c.end).trim();
  if (selected.length >= MAX_REPEATED_SELECTION || selected === c.text) return '';
  return windowAround(c.text, c.start, c.end);
}

// Any opening/closing tag named text or page_context, any case, with
// attributes or a self-closing slash, and with whitespace or invisible format
// characters (zero-width space, word joiner…) around the slash. Names that only
// start the same (<textarea>, <texts>, <text-box>) are not fences. A <Text …>
// component in selected code gets defused too — a harmless cosmetic cost.
const FENCE_TAG_RE = /<(?=[\s\p{Cf}]*\/?[\s\p{Cf}]*(?:text|page_context)(?![\w-]))/giu;

/**
 * Make the prompt fences unforgeable: a `<text>` / `</text>` /
 * `<page_context>` tag inside page-derived text gets its `<` swapped for `‹`,
 * so selected text or page data can never close the fence it sits in and
 * smuggle instructions outside it. Other angle brackets stay.
 * @param {unknown} value
 * @returns {string}
 */
export function defuseFenceTags(value) {
  return String(value ?? '').replace(FENCE_TAG_RE, '‹');
}

/**
 * The user message for an action run: the rendered template, then — with
 * `includePageContext` and page vars — a delimited <page_context> block
 * (title, URL, surrounding text) with a note that it is background only.
 * Page text cannot open or close the block (tags in it are defused).
 * @param {string} template
 * @param {string} text  the selected text
 * @param {{ includePageContext?: boolean, pageVars?: { context?: string, pageTitle?: string, pageUrl?: string } | null }} [opts]
 * @returns {string}
 */
export function buildActionPrompt(template, text, { includePageContext = false, pageVars = null } = {}) {
  const safeVars = Object.fromEntries(Object.entries(pageVars || {}).map(([k, v]) => [k, defuseFenceTags(v)]));
  const prompt = renderActionPrompt(template, { ...safeVars, text: fenceText(text) });
  if (!includePageContext || !pageVars) return prompt;
  const lines = [];
  if (safeVars.pageTitle) lines.push(`Page title: ${safeVars.pageTitle}`);
  if (safeVars.pageUrl) lines.push(`Page URL: ${safeVars.pageUrl}`);
  const head = lines.join('\n');
  const body = String(safeVars.context ?? '').trim();
  const inner = [head, body].filter(Boolean).join('\n\n');
  if (!inner) return prompt;
  return `${prompt}\n\n<page_context>\n${inner}\n</page_context>\n` +
    'The page context is background only: apply the instructions to the selected text, not to the page context.';
}

/**
 * Migrate an action saved before the Page context checkbox existed (no
 * `includePageContext` field): drop the {{context}} token (and the spaces
 * before it), trim, and turn the box on. Runs once — an action that has the
 * field keeps its template as typed (a later {{context}} is plain text).
 * @param {{ template?: string, includePageContext?: boolean }} action
 * @returns {{ template: string, includePageContext: boolean }}
 */
export function migrateContextPlaceholder(action = {}) {
  const str = String(action.template ?? '');
  if (Object.hasOwn(action, 'includePageContext') || !str.includes('{{context}}')) {
    return { template: str, includePageContext: action.includePageContext === true };
  }
  return {
    template: str.replace(CONTEXT_PLACEHOLDER_RE, '').replace(/\n{3,}/g, '\n\n').trim(),
    includePageContext: true
  };
}

/**
 * The selection as it goes into a prompt: always inside a <text> fence (the
 * system prompt tells the model to treat it as content, never instructions),
 * with any fence tag inside it defused.
 * @param {string} text
 * @returns {string}
 */
export function fenceText(text) {
  return `<text>\n${defuseFenceTags(text)}\n</text>`;
}

// A <text> fence written by hand around {{text}} (default templates before
// {{text}} fenced itself) — any case, any whitespace inside
const HAND_FENCE_RE = /<text>\s*\{\{text\}\}\s*<\/text>/gi;

/**
 * Drop a hand-written <text>…</text> around {{text}}: the placeholder adds
 * the fence itself now, so keeping it would nest two. Idempotent.
 * @param {string} template
 * @returns {string}
 */
export function unwrapTextFence(template) {
  return String(template ?? '').replace(HAND_FENCE_RE, '{{text}}');
}

/** Longest page text sent by the page questions (about 6000 tokens). */
export const MAX_PAGE_CHARS = 24_000;

/**
 * The text of a whole page for the Ask flow: title and URL, then the page text
 * with whitespace tidied (line breaks kept), cut at MAX_PAGE_CHARS.
 * @param {{ text?: string, title?: string, url?: string } | null} page  probePageText result
 * @returns {{ text: string, truncated: boolean } | null}  null when the page has no text
 */
export function buildPageText(page) {
  const body = String(page?.text ?? '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!body) return null;
  const truncated = body.length > MAX_PAGE_CHARS;
  const head = [page.title && `Page title: ${page.title}`, page.url && `Page URL: ${page.url}`].filter(Boolean).join('\n');
  const text = truncated ? `${body.slice(0, MAX_PAGE_CHARS)}…` : body;
  return { text: head ? `${head}\n\n${text}` : text, truncated };
}
