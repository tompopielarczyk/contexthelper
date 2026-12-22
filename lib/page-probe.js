// The functions injected into pages (chrome.scripting.executeScript):
// probePageText reads the whole page for the page questions; probeSelection
// reads the selection, probePdfSelection the one inside Chrome's PDF viewer. Used by the keyboard paths
// (getSelectionFromTab), the page-context placeholders (getPageContext) and
// the context-menu sensitive-field check in background.js.

/**
 * Data half of the selection rule, passed to probeSelection as `rules`
 * (the injected function cannot import anything).
 * - `textInputTypes`: <input> types whose selection is text;
 * - `sensitiveAutocompleteSource`: RegExp source (case-insensitive) for
 *   `autocomplete` values that mark a password or payment field.
 */
export const SELECTION_RULES = Object.freeze({
  textInputTypes: Object.freeze(['text', 'search', 'url', 'email', 'tel']),
  sensitiveAutocompleteSource: 'password|(?:^|\\s)cc-'
});

/**
 * Read the current selection in the page (or frame) it runs in.
 *
 * MUST stay self-contained: executeScript serializes this function, so it
 * may reference only its parameters and page globals (document, window) —
 * nothing from this module.
 *
 * - The focused element is found through open shadow roots.
 * - A focused <input type=password>, or an input/textarea whose
 *   `autocomplete` matches the sensitive rule, returns `sensitive: true`
 *   with no text when it holds the selection: its selectionEnd >
 *   selectionStart, or its offsets are unreadable and the page selection
 *   is empty. Otherwise it is treated like any non-text control (falls
 *   through to the page selection). The value of such a field is never
 *   read.
 * - A text-capable control (textarea, input of a text type) with a
 *   non-empty selection returns that selection; with `withContext` its
 *   whole value is the block.
 * - `inspected` is true only when the resolved focused element is an
 *   input/textarea or contenteditable — false e.g. on the host of a closed
 *   shadow root, where nothing about the real field can be known.
 * - Anything else (other controls, no control selection) falls through to
 *   window.getSelection(); with `withContext` the block is the selection's
 *   nearest paragraph-like ancestor and start/end are offsets in it. A short
 *   paragraph/list item (< 600 chars) is joined ("\n\n") with visible sibling
 *   text blocks up to ~1500 chars; a heading stops the walk.
 *
 * @param {{ textInputTypes: string[], sensitiveAutocompleteSource: string }} rules  SELECTION_RULES
 * @param {boolean} withContext  also compute blockText/start/end
 * @returns {{ text: string, editable: boolean, sensitive: boolean, inspected: boolean,
 *   blockText: string, start: number, end: number, title: string, url: string }}
 */
export function probeSelection(rules, withContext) {
  const title = String(document.title || '');
  const url = String((window.location && window.location.href) || '');
  const result = { text: '', editable: false, sensitive: false, inspected: false, blockText: '', start: 0, end: 0, title, url };

  // Focus inside an open shadow root is retargeted to its host — walk down
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;

  const tag = el && el.tagName ? String(el.tagName).toUpperCase() : '';
  // Reached the editable element itself. A closed shadow root stops the walk
  // at its host (a custom element), which is neither — callers that expect
  // an editable selection must then fail closed
  result.inspected = tag === 'INPUT' || tag === 'TEXTAREA' || !!(el && el.isContentEditable);
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    // Sensitivity from attributes only, before anything touches the value
    const type = tag === 'TEXTAREA' ? 'textarea' : String(el.type || el.getAttribute('type') || 'text').toLowerCase();
    const autocomplete = String(el.getAttribute('autocomplete') || '');
    const sensitiveField = type === 'password' || new RegExp(rules.sensitiveAutocompleteSource, 'i').test(autocomplete);
    if (sensitiveField) {
      // Block only when the field holds the selection: its offsets show
      // one, or they can't be read and the page has no selection either
      let selStart = null;
      let selEnd = null;
      try {
        selStart = el.selectionStart;
        selEnd = el.selectionEnd;
      } catch { /* unreadable */ }
      const readable = typeof selStart === 'number' && typeof selEnd === 'number';
      const pageSel = window.getSelection ? window.getSelection() : null;
      const pageText = pageSel ? String(pageSel.toString() || '') : '';
      if (readable ? selEnd > selStart : !pageText) {
        result.sensitive = true;
        return result;
      }
      // Otherwise the field is just focused: use the page selection below
    } else if (tag === 'TEXTAREA' || rules.textInputTypes.includes(type)) {
      let start = null;
      let end = null;
      try {
        start = el.selectionStart;
        end = el.selectionEnd;
      } catch { /* no text selection on this control */ }
      if (start != null && end != null && end > start) {
        const value = String(el.value || '');
        result.text = value.slice(start, end);
        result.editable = !el.readOnly && !el.disabled;
        if (withContext) {
          result.blockText = value;
          result.start = start;
          result.end = end;
        }
        return result;
      }
    }
  }

  const sel = window.getSelection ? window.getSelection() : null;
  result.text = sel ? String(sel.toString() || '') : '';
  result.editable = !!(el && el.isContentEditable);
  if (!withContext || !sel || !sel.rangeCount) return result;

  const range = sel.getRangeAt(0);
  if (!range || range.collapsed) return result;
  let node = range.commonAncestorContainer;
  if (node && node.nodeType !== 1) node = node.parentElement; // 1 = ELEMENT_NODE
  const block = (node && node.closest && node.closest('p,li,td,th,blockquote,pre,dd,article,section,div'))
    || document.body;
  if (!block) return result;
  const pre = document.createRange();
  pre.selectNodeContents(block);
  pre.setEnd(range.startContainer, range.startOffset);
  result.blockText = block.textContent || '';
  result.start = pre.toString().length;
  result.end = result.start + range.toString().length;

  // A short paragraph or list item says little on its own: add the visible
  // sibling text blocks around it (nearest first, alternating after/before)
  // until about 1500 characters. A heading ends the walk in its direction;
  // other siblings (figures, nav, ads) are skipped.
  const TEXT_BLOCK = /^(P|LI|BLOCKQUOTE|DD)$/;
  const HEADING = /^H[1-6]$/;
  const tagOf = (n) => String((n && n.tagName) || '').toUpperCase();
  if (TEXT_BLOCK.test(tagOf(block)) && result.blockText.trim().length < 600) {
    // innerText: only rendered text — hidden descendants and visibility:hidden
    // blocks contribute nothing (textContent would include them)
    const textOf = (n) => {
      if (!TEXT_BLOCK.test(tagOf(n)) || !n.getClientRects || !n.getClientRects().length) return '';
      return String((typeof n.innerText === 'string' ? n.innerText : n.textContent) || '').trim();
    };
    let prev = block.previousElementSibling;
    let next = block.nextElementSibling;
    let before = '';
    let after = '';
    let total = result.blockText.length;
    for (let steps = 0; total < 1500 && (prev || next) && steps < 40; steps++) {
      if (next) {
        if (HEADING.test(tagOf(next))) next = null;
        else {
          const t = textOf(next);
          if (t) { after += '\n\n' + t; total += t.length + 2; }
          next = next.nextElementSibling;
        }
      }
      if (total >= 1500) break;
      if (prev) {
        if (HEADING.test(tagOf(prev))) prev = null;
        else {
          const t = textOf(prev);
          if (t) { before = t + '\n\n' + before; total += t.length + 2; }
          prev = prev.previousElementSibling;
        }
      }
    }
    result.blockText = before + result.blockText + after;
    result.start += before.length;
    result.end += before.length;
  }
  return result;
}

/**
 * The page's main text for "Ask about this page" / "Summarize page": the only
 * <article>, else <main>, else the body. innerText = rendered text only, so no
 * hidden text and no form field values. Self-contained, like probeSelection.
 * @returns {{ text: string, title: string, url: string }}
 */
export function probePageText() {
  const minChars = 200; // less is a placeholder or a widget, not the content
  const textOf = (el) => el?.innerText || '';
  const articles = document.querySelectorAll('article');
  const candidates = [
    articles.length === 1 ? textOf(articles[0]) : '', // several = a feed or teasers
    textOf(document.querySelector('main, [role="main"]'))
  ];
  return {
    text: candidates.find(text => text.trim().length >= minChars) || textOf(document.body),
    title: document.title,
    url: location.href
  };
}

/**
 * The selected text of a PDF open in Chrome's viewer, for the keyboard paths.
 * The page itself has no selection there: the viewer sits in an iframe inside
 * a closed shadow root and answers this message, which Chrome does not
 * document. No answer (the viewer changed, a file:// PDF) gives ''.
 * Self-contained, like probeSelection.
 * @returns {Promise<string | null>}  null when the frame is not a PDF
 */
export async function probePdfSelection() {
  if (document.contentType !== 'application/pdf') return null;
  const viewerOrigin = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';
  const viewer = chrome.dom.openOrClosedShadowRoot(document.body)?.querySelector('iframe')?.contentWindow;
  if (!viewer) return '';
  return new Promise((resolve) => {
    const finish = (text) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(text);
    };
    const onMessage = (e) => {
      if (e.origin === viewerOrigin && e.data?.type === 'getSelectedTextReply') finish(String(e.data.selectedText || ''));
    };
    const timer = setTimeout(finish, 1000, '');
    window.addEventListener('message', onMessage);
    viewer.postMessage({ type: 'getSelectedText' }, viewerOrigin);
  });
}
