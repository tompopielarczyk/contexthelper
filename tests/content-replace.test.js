import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

// content.js is an IIFE without exports: run it against a stub page and drive
// it with the background's messages
const source = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

function stubElement() {
  return {
    style: {}, dataset: {}, isConnected: true,
    classList: { add() {} },
    appendChild() {}, append() {}, remove() {}, setAttribute() {}, addEventListener() {},
    contains: () => true,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 10, height: 10 }),
    attachShadow: () => ({ appendChild() {}, querySelector: () => null })
  };
}

function loadPage({ execCommand }) {
  class HTMLTextAreaElement {
    get value() { return this._value; }
    set value(v) { this._value = v; this.setterCalls++; }
  }
  const field = Object.assign(new HTMLTextAreaElement(), {
    tagName: 'TEXTAREA', isConnected: true, selectionStart: 0, selectionEnd: 5, _value: 'teh cat', setterCalls: 0,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 10, height: 10 }),
    dispatchEvent() {},
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  });
  let onMessage;
  const event = { addListener() {} };
  const window = {
    innerWidth: 800, innerHeight: 600,
    getSelection: () => null, addEventListener() {}, removeEventListener() {}
  };
  vm.runInNewContext(source, {
    window, console, setTimeout: () => 0, clearTimeout() {}, performance,
    HTMLTextAreaElement, InputEvent: class {}, Event: class {}, location: { hostname: 'example.com' },
    document: {
      activeElement: field, body: stubElement(), createElement: stubElement,
      addEventListener() {}, removeEventListener() {},
      execCommand: (...args) => execCommand(field, ...args)
    },
    chrome: {
      runtime: { onMessage: { addListener: (fn) => { onMessage = fn; } }, sendMessage: async () => {} },
      storage: { sync: { get: async () => ({}) }, onChanged: event }
    }
  });
  return { field, send: (message) => onMessage(message) };
}

function runInsert(page) {
  page.send({ type: 'AI_PROCESSING_START', requestId: 'r1' });
  page.send({ type: 'AI_RESULT', requestId: 'r1', text: 'the c', displayMode: 'insert', editable: true });
}

test('replacing text in a textarea goes through execCommand, so Ctrl+Z restores the original', () => {
  const calls = [];
  const page = loadPage({
    execCommand: (field, ...args) => { calls.push(args); field._value = 'the cat'; return true; }
  });
  runInsert(page);
  assert.deepEqual(calls, [['insertText', false, 'the c']]);
  assert.equal(page.field.setterCalls, 0, 'the native setter would wipe the undo history');
});

test('a textarea that refuses execCommand still gets the text through the native setter', () => {
  const page = loadPage({ execCommand: () => false });
  runInsert(page);
  assert.equal(page.field.setterCalls, 1);
  assert.equal(page.field.value, 'the cat');
});
