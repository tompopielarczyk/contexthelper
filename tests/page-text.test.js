import test from 'node:test';
import assert from 'node:assert/strict';

import { probePageText } from '../lib/page-probe.js';
import { buildPageText, MAX_PAGE_CHARS } from '../lib/prompt.js';

// Rebuilt from its source, as chrome.scripting.executeScript does
const injected = new Function(`return (${probePageText.toString()})`)();
const LONG = 'Article body. '.repeat(30);

function readPage(t, { articles = [], main = null, body = 'Menu ' + LONG }) {
  const saved = { document: globalThis.document, location: globalThis.location };
  const el = (innerText) => ({ innerText });
  globalThis.document = {
    title: 'T',
    body: body === null ? null : el(body),
    querySelectorAll: () => articles.map(el),
    querySelector: () => (main === null ? null : el(main))
  };
  globalThis.location = { href: 'https://example.com/a' };
  t.after(() => Object.assign(globalThis, saved));
  return injected();
}

test('probePageText prefers the only article, then main, then body', (t) => {
  assert.equal(readPage(t, { articles: [LONG], main: 'Main ' + LONG }).text, LONG);
  assert.equal(readPage(t, { articles: [LONG, LONG], main: 'Main ' + LONG }).text, 'Main ' + LONG);
  assert.equal(readPage(t, {}).text, 'Menu ' + LONG);
});

test('probePageText skips a nearly empty article or main', (t) => {
  assert.equal(readPage(t, { articles: ['Ad'], main: 'Loading' }).text, 'Menu ' + LONG);
});

test('probePageText gives empty text without a body, plus title and URL', (t) => {
  assert.deepEqual(readPage(t, { body: null }), { text: '', title: 'T', url: 'https://example.com/a' });
});

test('buildPageText puts title and URL first and tidies whitespace, keeping line breaks', () => {
  assert.deepEqual(buildPageText({ title: 'T', url: 'https://e.com', text: ' a \t b\n\n\n\n c\nd ' }), {
    text: 'Page title: T\nPage URL: https://e.com\n\na b\n\nc\nd',
    truncated: false
  });
});

test('buildPageText cuts a long page and reports it', () => {
  const r = buildPageText({ title: '', url: '', text: 'x'.repeat(MAX_PAGE_CHARS + 1) });
  assert.equal(r.text, 'x'.repeat(MAX_PAGE_CHARS) + '…');
  assert.equal(r.truncated, true);
});

test('buildPageText is null for a page without text', () => {
  assert.equal(buildPageText({ title: 'T', url: 'u', text: ' \n ' }), null);
  assert.equal(buildPageText(null), null);
});
