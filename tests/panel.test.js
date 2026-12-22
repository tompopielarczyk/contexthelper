import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPanelRequest } from '../lib/panel.js';
import { ASK_ACTION_ID } from '../lib/chat.js';

const llm = { id: 'm1', provider: 'anthropic', model: 'x', apiKey: 'k' };
const deepl = { id: 'd1', provider: 'deepl', model: '', apiKey: 'k' };

function settings({ configs = [llm, deepl], ...action } = {}) {
  return {
    systemPrompt: 'SYS',
    modelConfigs: configs,
    actions: [{ id: 'a1', name: 'Fix', template: 'Fix:\n\n{{text}}', modelConfigId: 'm1', ...action }]
  };
}

test('an action run renders the template around the fenced text', () => {
  assert.deepEqual(buildPanelRequest(settings(), { actionId: 'a1', text: 'hi' }), {
    config: llm,
    messages: [{ role: 'user', content: 'Fix:\n\n<text>\nhi\n</text>' }],
    systemPrompt: 'SYS'
  });
});

test('page context and page placeholders are empty: the text is not from the active tab', () => {
  const s = settings({ includePageContext: true, template: '{{text}}|{{pageTitle}}|{{pageUrl}}|' });
  const { messages } = buildPanelRequest(s, { actionId: 'a1', text: 'hi' });
  assert.equal(messages[0].content, '<text>\nhi\n</text>|||');
});

test('Ask uses the first LLM config, also when DeepL is listed first', () => {
  const s = settings({ configs: [deepl, llm] });
  const request = buildPanelRequest(s, { actionId: ASK_ACTION_ID, text: 'hi', question: ' Why? ' });
  assert.equal(request.config, llm);
  assert.equal(request.messages[0].content, 'Why?\n\n<text>\nhi\n</text>');
});

test('DeepL gets the raw text and the target language, no messages', () => {
  const s = settings({ modelConfigId: 'd1', targetLang: 'PL' });
  assert.deepEqual(buildPanelRequest(s, { actionId: 'a1', text: '<text> hi' }), {
    config: deepl, prompt: '<text> hi', targetLang: 'PL'
  });
});

test('a follow-up continues the conversation', () => {
  const conversation = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }];
  const { messages } = buildPanelRequest(settings(), { actionId: 'a1', text: 'hi', conversation, instruction: ' more ' });
  assert.deepEqual(messages, [...conversation, { role: 'user', content: 'more' }]);
});

test('configuration problems throw a readable error', () => {
  const run = (s, spec) => () => buildPanelRequest(s, { actionId: 'a1', text: 'hi', ...spec });
  const conversation = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }];
  assert.throws(run(settings({ configs: [], modelConfigId: '' })), /No model configured/);
  assert.throws(run(settings({ modelConfigId: 'gone' })), /model was removed/);
  assert.throws(run(settings({ configs: [{ ...llm, apiKey: '' }] })), /Missing API key/);
  assert.throws(run(settings({ modelConfigId: 'd1' })), /No target language/);
  assert.throws(run(settings(), { actionId: 'gone' }), /no longer exists/);
  assert.throws(run(settings({ configs: [deepl] }), { actionId: ASK_ACTION_ID, question: 'q' }), /Ask needs an LLM/);
  assert.throws(run(settings({ modelConfigId: 'd1', targetLang: 'PL' }), { conversation, instruction: 'x' }), /not available for DeepL/);
  assert.throws(run(settings(), { conversation: [{ role: 'user', content: 'q' }], instruction: 'x' }), /no longer be refined/);
});
