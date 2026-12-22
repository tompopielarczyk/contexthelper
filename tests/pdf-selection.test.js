import test from 'node:test';
import assert from 'node:assert/strict';

import { probePdfSelection } from '../lib/page-probe.js';

// Rebuilt from its source, as chrome.scripting.executeScript does
const injected = new Function(`return (${probePdfSelection.toString()})`)();
const VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';

/** `replies`: message events the viewer sends back; null = a page without a viewer iframe. */
function stubPage(t, { contentType = 'application/pdf', replies = [] } = {}) {
  const saved = { document: globalThis.document, window: globalThis.window, chrome: globalThis.chrome };
  const listeners = new Set();
  const viewer = {
    postMessage(data, origin) {
      assert.deepEqual([data, origin], [{ type: 'getSelectedText' }, VIEWER]);
      for (const reply of replies) for (const fn of [...listeners]) fn(reply);
    }
  };
  globalThis.document = { contentType, body: {} };
  globalThis.window = {
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn)
  };
  globalThis.chrome = {
    dom: { openOrClosedShadowRoot: () => ({ querySelector: () => (replies ? { contentWindow: viewer } : null) }) }
  };
  t.after(() => Object.assign(globalThis, saved));
  return listeners;
}

const reply = (selectedText, origin = VIEWER) => ({ origin, data: { type: 'getSelectedTextReply', selectedText } });

test('probePdfSelection returns the text the viewer answers with', async (t) => {
  const listeners = stubPage(t, { replies: [reply('forged', 'https://evil.example'), reply('from the PDF')] });
  assert.equal(await injected(), 'from the PDF');
  assert.equal(listeners.size, 0);
});

test('probePdfSelection is null outside a PDF and empty without a viewer', async (t) => {
  stubPage(t, { contentType: 'text/html' });
  assert.equal(await injected(), null);
  stubPage(t, { replies: null });
  assert.equal(await injected(), '');
});

test('probePdfSelection gives up when the viewer does not answer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const listeners = stubPage(t);
  const result = injected();
  t.mock.timers.tick(1000);
  assert.equal(await result, '');
  assert.equal(listeners.size, 0);
});
