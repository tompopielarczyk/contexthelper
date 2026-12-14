import test from 'node:test';
import assert from 'node:assert/strict';

import { exportSettings, parseSettingsExport, importSettings, getSettings } from '../lib/storage.js';

// In-memory chrome.storage; `writes` counts set() calls
function installStorage({ sync = {}, local = {} } = {}) {
  const state = { writes: 0 };
  const area = (data) => ({
    get: async (defaults) => structuredClone({ ...defaults, ...Object.fromEntries(
      Object.entries(data).filter(([key]) => key in defaults)) }),
    set: async (payload) => { state.writes++; Object.assign(data, structuredClone(payload)); },
    remove: async (keys) => { for (const key of keys) delete data[key]; }
  });
  globalThis.chrome = { storage: { sync: area(sync), local: area(local) } };
  return state;
}

const SOURCE = {
  sync: {
    actions: [{
      id: 'act_1', name: 'Fix', template: 'Fix:\n\n{{text}}', displayMode: 'tooltip',
      modelConfigId: 'mc_2', targetLang: '', shortcutSlot: '2', includePageContext: true
    }],
    tooltipSettings: { bgColor: '#111111', fontColor: '#eeeeee', fontSize: 18, position: 'above', width: 500, height: 300 },
    floatingButtonSettings: { delayMs: 300, actionId: 'act_1', emoji: '🚀', bgColor: '#222222', domains: ['example.com'], allSites: false },
    systemPrompt: 'Custom prompt',
    darkMode: 'dark'
  },
  local: {
    modelConfigs: [
      { id: 'mc_1', name: 'Claude', provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-secret', effort: 'low' },
      { id: 'mc_2', name: 'Ollama', provider: 'custom', model: 'llama', apiKey: '', effort: '', baseUrl: 'http://localhost:11434/v1' }
    ],
    webhooks: [{
      id: 'wh_1', name: 'n8n', url: 'https://n8n.example.com/hook', method: 'POST',
      headers: [{ key: 'Authorization', value: 'Bearer token' }], template: '{"r":"{{result}}"}'
    }],
    modelListCache: { openrouter: { models: [{ id: 'x', name: 'x' }], fetchedAt: 1 } }
  }
};

async function exportSource(mutate = () => {}) {
  installStorage(structuredClone(SOURCE));
  const file = JSON.parse(await exportSettings());
  mutate(file.settings, file);
  return JSON.stringify(file);
}

test('an exported file restores every setting, secrets included, in an empty browser', async () => {
  const text = await exportSource();
  const original = await getSettings();

  installStorage();
  await importSettings(parseSettingsExport(text));

  assert.deepEqual(await getSettings(), original);
  assert.equal(original.modelConfigs[0].apiKey, 'sk-secret');
});

test('the export leaves out the model list cache', async () => {
  assert.doesNotMatch(await exportSource(), /modelListCache/);
});

test('import replaces the current settings instead of merging', async () => {
  const text = await exportSource(settings => { settings.webhooks = []; });

  installStorage({ local: { modelConfigs: [], webhooks: [{ id: 'old', name: 'Old' }] } });
  await importSettings(parseSettingsExport(text));

  assert.deepEqual((await getSettings()).webhooks, []);
});

test('allSites keeps the value of the importing browser, which holds the permission', async () => {
  const text = await exportSource(settings => { settings.floatingButtonSettings.allSites = true; });

  installStorage();
  await importSettings(parseSettingsExport(text));
  assert.equal((await getSettings()).floatingButtonSettings.allSites, false);

  installStorage({ sync: { floatingButtonSettings: { allSites: true } } });
  await importSettings(parseSettingsExport(text.replace('"allSites":true', '"allSites":false')));
  assert.equal((await getSettings()).floatingButtonSettings.allSites, true);
});

// Actions sync between devices, model configs do not, so a stored action can
// point at a config this browser never had
test('an action whose model is not in the file falls back to the default model', async () => {
  const text = await exportSource(settings => { settings.actions[0].modelConfigId = 'mc_gone'; });

  installStorage();
  await importSettings(parseSettingsExport(text));

  assert.equal((await getSettings()).actions[0].modelConfigId, '');
});

const INVALID_FILES = {
  'text that is not JSON': async () => 'not json',
  'JSON null': async () => 'null',
  'JSON from another app': async () => '{"settings":{}}',
  'a newer format version': () => exportSource((_, file) => { file.version = 2; }),
  'a missing list': () => exportSource(s => { delete s.webhooks; }),
  'a list of the wrong type': () => exportSource(s => { s.modelConfigs = {}; }),
  'a null list item': () => exportSource(s => { s.actions = [null]; }),
  'an item without an id': () => exportSource(s => { delete s.modelConfigs[0].id; }),
  'duplicate ids': () => exportSource(s => { s.modelConfigs[1].id = 'mc_1'; }),
  'a field of the wrong type': () => exportSource(s => { s.modelConfigs[0].apiKey = 5; }),
  'malformed webhook headers': () => exportSource(s => { s.webhooks[0].headers = [null]; }),
  'a system prompt that is not text': () => exportSource(s => { s.systemPrompt = 7; }),
  'missing appearance settings': () => exportSource(s => { delete s.tooltipSettings; }),
  'a missing theme': () => exportSource(s => { delete s.darkMode; })
};

for (const [name, makeText] of Object.entries(INVALID_FILES)) {
  test(`rejects ${name}`, async () => {
    const text = await makeText();
    assert.throws(() => parseSettingsExport(text), /not a valid ContextHelper settings file/i);
  });
}

test('a well-formed file that fails settings validation writes nothing', async () => {
  const text = await exportSource(s => { s.modelConfigs[0].provider = 'unknown'; });

  const state = installStorage({ local: { modelConfigs: [] } });
  await assert.rejects(() => importSettings(parseSettingsExport(text)), /Unknown provider/);
  assert.equal(state.writes, 0);
});
