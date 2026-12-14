import { getSettings, saveSettings, actionsSyncUsage, getDefaultActions, getDefaultTooltipSettings, getDefaultFloatingButtonSettings, getDefaultSystemPrompt, generateConfigId, generateWebhookId, generateActionId, getCachedModelList, setCachedModelList, customOrigins, exportSettings, parseSettingsExport, importSettings } from './lib/storage.js';
import { getAvailableModels, getDefaultModel, callAI, fetchAvailableModels, getDeepLUsage, fetchDeepLTargetLanguages, normalizeBaseUrl, DEEPL_TARGET_LANGUAGES } from './lib/api-client.js';
import { testWebhook, requestWebhookPermission, buildRestoreOrigins, originPatternForUrl, DEFAULT_WEBHOOK_TEMPLATE } from './lib/webhook.js';
import { resolveTheme, THEME_BOOT_KEY } from './lib/theme.js';
import { shouldWarnUnknownModel, modelCacheKey, keyFingerprint, deeplLangsCacheKey, targetLangOptions } from './lib/model-list.js';
import { createDeepLLanguageLoader, newTargetLangState, syncTargetLangState, invalidateTargetLangState } from './lib/deepl-languages.js';

// ── DOM refs ────────────────────────────────────────
const modelConfigsList = document.getElementById('modelConfigsList');
const addModelConfigBtn = document.getElementById('addModelConfig');
const webhooksList = document.getElementById('webhooksList');
const addWebhookBtn = document.getElementById('addWebhook');
const actionsList = document.getElementById('actionsList');
const addActionBtn = document.getElementById('addAction');
const restoreDefaultsBtn = document.getElementById('restoreDefaults');
const saveBtn = document.getElementById('saveBtn');
const importFile = document.getElementById('importFile');
const saveStatus = document.getElementById('saveStatus');
const actionTemplate = document.getElementById('actionTemplate');
const modelConfigTemplate = document.getElementById('modelConfigTemplate');
const webhookTemplate = document.getElementById('webhookTemplate');
const webhookHeaderTemplate = document.getElementById('webhookHeaderTemplate');
const tabButtons = document.querySelectorAll('.tab-btn');
const tabPanels = document.querySelectorAll('.tab-panel');
const darkModeToggle = document.getElementById('darkModeToggle');
const tooltipBgColor = document.getElementById('tooltipBgColor');
const tooltipBgSwatches = document.getElementById('tooltipBgSwatches');
const tooltipFontColor = document.getElementById('tooltipFontColor');
const tooltipFontSwatches = document.getElementById('tooltipFontSwatches');
const tooltipPreview = document.getElementById('tooltipPreview');
const tooltipFontSize = document.getElementById('tooltipFontSize');
const tooltipFontSizeValue = document.getElementById('tooltipFontSizeValue');
const tooltipPosition = document.getElementById('tooltipPosition');
const floatingAction = document.getElementById('floatingAction');
const floatingBgColor = document.getElementById('floatingBgColor');
const floatingEmojiPicker = document.getElementById('floatingEmojiPicker');
const floatingPreview = document.getElementById('floatingPreview');
const floatingEmojiBtn = document.getElementById('floatingEmojiBtn');
const floatingPreviewEmoji = document.getElementById('floatingPreviewEmoji');
const floatingPreviewLabel = document.getElementById('floatingPreviewLabel');
const floatingSwatches = document.getElementById('floatingSwatches');
const floatingDelay = document.getElementById('floatingDelay');
const floatingDelayValue = document.getElementById('floatingDelayValue');
const floatingAllSites = document.getElementById('floatingAllSites');
const floatingDomainsList = document.getElementById('floatingDomainsList');
const systemPromptInput = document.getElementById('systemPrompt');

// ── State ───────────────────────────────────────────
let draggedCard = null;
let saveStatusTimeoutId = 0;
let floatingAllSitesStored = false; // last persisted allSites value
let floatingEmojiValue = '✨';      // button appearance state (no form inputs)
let floatingBgValue = '#ffffff';

const ALL_SITE_ORIGINS = ['http://*/*', 'https://*/*'];

const SHORTCUT_SLOTS = ['1', '2', '3', '4'];
const COMMAND_SLOT_RE = /^run-action-([1-4])$/;
const commandShortcuts = new Map(); // slot -> current key combo ('' when unbound)

// ── Init ────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', init);

let darkModeState = 'auto';
const systemDarkMedia = window.matchMedia('(prefers-color-scheme: dark)');

async function init() {
  const settings = await getSettings();

  // Load current key combos before rendering action cards (labels depend on them)
  try {
    for (const command of await chrome.commands.getAll()) {
      const slot = COMMAND_SLOT_RE.exec(command.name)?.[1];
      if (slot) commandShortcuts.set(slot, command.shortcut || '');
    }
  } catch {
    // commands API unavailable — selects fall back to "(not set)" labels
  }

  // Tabs
  initTabs();
  initPlaceholderChips();
  initActionDragAndDrop();
  initActionsUsage();

  // Dark mode (tri-state: 'auto' | 'light' | 'dark')
  darkModeState = settings.darkMode || 'auto';
  persistThemeBootValue(darkModeState);
  applyDarkMode();
  systemDarkMedia.addEventListener('change', () => {
    if (darkModeState === 'auto') applyDarkMode();
  });
  darkModeToggle.addEventListener('click', cycleDarkMode);

  // Tooltip settings
  const ts = settings.tooltipSettings || getDefaultTooltipSettings();
  tooltipFontSize.value = ts.fontSize;
  tooltipFontSizeValue.textContent = `${ts.fontSize}px`;
  tooltipPosition.value = ts.position;

  initSwatchGroup(tooltipBgSwatches, TOOLTIP_BG_PRESETS, tooltipBgColor, updateTooltipPreview)
    .select(ts.bgColor);
  initSwatchGroup(tooltipFontSwatches, TOOLTIP_FONT_PRESETS, tooltipFontColor, updateTooltipPreview)
    .select(ts.fontColor);

  tooltipFontSize.addEventListener('input', () => {
    tooltipFontSizeValue.textContent = `${tooltipFontSize.value}px`;
    updateTooltipPreview();
  });
  tooltipPosition.addEventListener('change', () => {
    updateTooltipPreview();
    // Re-appear at the new spot (order flips don't transition)
    playPreviewIn(tooltipPreview);
  });

  // System prompt
  systemPromptInput.value = settings.systemPrompt ?? getDefaultSystemPrompt();

  // Model configurations
  for (const config of settings.modelConfigs) {
    addModelConfigCard(config);
  }
  addModelConfigBtn.addEventListener('click', () => {
    addModelConfigCard({
      id: generateConfigId(),
      name: '',
      provider: 'anthropic',
      model: '',
      apiKey: ''
    });
  });

  // Webhooks
  for (const webhook of settings.webhooks || []) {
    addWebhookCard(webhook);
  }
  addWebhookBtn.addEventListener('click', () => {
    addWebhookCard({
      id: generateWebhookId(),
      name: '',
      url: '',
      method: 'POST',
      headers: [],
      template: DEFAULT_WEBHOOK_TEMPLATE
    });
  });

  // Actions
  renderActions(settings.actions || getDefaultActions());

  addActionBtn.addEventListener('click', () => {
    addActionCard({ name: '', template: '{{text}}', displayMode: 'auto', modelConfigId: '', targetLang: '', shortcutSlot: '' });
  });

  // Floating button (domains are owned by the page context-menu toggle)
  const fb = settings.floatingButtonSettings || getDefaultFloatingButtonSettings();
  floatingAllSitesStored = fb.allSites;
  floatingDelay.value = fb.delayMs;
  floatingDelayValue.textContent = `${fb.delayMs} ms`;
  floatingAllSites.checked = fb.allSites;
  refreshFloatingActionSelect(fb.actionId || '');
  renderFloatingDomains(fb.domains);
  syncFloatingVisibility();
  initFloatingAppearance(fb);

  floatingDelay.addEventListener('input', () => {
    floatingDelayValue.textContent = `${floatingDelay.value} ms`;
  });
  floatingAllSites.addEventListener('change', syncFloatingVisibility);
  // Re-populate from the live action cards right before the dropdown opens,
  // so freshly added/renamed (unsaved) actions are pickable too.
  floatingAction.addEventListener('mousedown', () => {
    refreshFloatingActionSelect(floatingAction.value);
  });
  floatingAction.addEventListener('change', () => {
    updateFloatingPreview();
    syncFloatingVisibility();
  });

  // chrome:// URLs are blocked as plain anchors — open via tabs API
  document.getElementById('openShortcutsPage').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  // Restore defaults
  restoreDefaultsBtn.addEventListener('click', onRestoreDefaults);

  // Save
  saveBtn.addEventListener('click', onSave);

  // Export / import
  document.getElementById('exportBtn').addEventListener('click', onExport);
  document.getElementById('importBtn').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', onImport);
}

// ── Tabs ───────────────────────────────────────────
// Template placeholders (Actions tab): a click copies the token
function initPlaceholderChips() {
  for (const chip of document.querySelectorAll('.placeholder-chip')) {
    chip.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(chip.dataset.copy);
      } catch {
        return;
      }
      chip.classList.add('copied');
      chip.textContent = 'Copied';
      clearTimeout(chip._copiedTimer);
      chip._copiedTimer = setTimeout(() => {
        chip.classList.remove('copied');
        chip.textContent = chip.dataset.copy;
      }, 1200);
    });
  }
}

function initTabs() {
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  }
}

function activateTab(tabId) {
  for (const btn of tabButtons) {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  for (const panel of tabPanels) {
    const active = panel.dataset.tab === tabId;
    panel.classList.toggle('active', active);
    panel.hidden = !active;
  }
  // The preview's indent is measured, which gives 0 while the tab is hidden
  if (tabId === 'appearance') updateTooltipPreview();
}

// ── Dark Mode ──────────────────────────────────────
function resolvedDarkMode() {
  return resolveTheme(darkModeState, systemDarkMedia.matches) === 'dark';
}

// Mirror the saved preference into localStorage so theme-boot.js can apply it
// synchronously on the next open. Only ever called with a persisted value —
// mirroring an unsaved toggle would make the next open flash the wrong theme.
function persistThemeBootValue(preference) {
  try {
    localStorage.setItem(THEME_BOOT_KEY, preference);
  } catch {
    // storage unavailable (e.g. blocked) — boot falls back to the media query
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeSvgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const THEME_ICON_BUILDERS = {
  auto: () => [
    makeSvgEl('rect', { x: 2, y: 3, width: 20, height: 14, rx: 2, ry: 2 }),
    makeSvgEl('line', { x1: 8, y1: 21, x2: 16, y2: 21 }),
    makeSvgEl('line', { x1: 12, y1: 17, x2: 12, y2: 21 })
  ],
  light: () => [
    makeSvgEl('circle', { cx: 12, cy: 12, r: 4 }),
    makeSvgEl('line', { x1: 12, y1: 2, x2: 12, y2: 5 }),
    makeSvgEl('line', { x1: 12, y1: 19, x2: 12, y2: 22 }),
    makeSvgEl('line', { x1: 2, y1: 12, x2: 5, y2: 12 }),
    makeSvgEl('line', { x1: 19, y1: 12, x2: 22, y2: 12 }),
    makeSvgEl('line', { x1: 4.2, y1: 4.2, x2: 6.3, y2: 6.3 }),
    makeSvgEl('line', { x1: 17.7, y1: 17.7, x2: 19.8, y2: 19.8 }),
    makeSvgEl('line', { x1: 4.2, y1: 19.8, x2: 6.3, y2: 17.7 }),
    makeSvgEl('line', { x1: 17.7, y1: 6.3, x2: 19.8, y2: 4.2 })
  ],
  dark: () => [
    makeSvgEl('path', { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' })
  ]
};

function applyDarkMode() {
  document.documentElement.dataset.theme = resolvedDarkMode() ? 'dark' : 'light';
  const labels = { auto: 'Theme: System (click to change)', light: 'Theme: Light (click to change)', dark: 'Theme: Dark (click to change)' };
  darkModeToggle.title = labels[darkModeState];
  darkModeToggle.dataset.mode = darkModeState;
  const icon = document.getElementById('darkModeIcon');
  if (icon) {
    icon.textContent = '';
    for (const child of THEME_ICON_BUILDERS[darkModeState]()) icon.appendChild(child);
  }
}

function cycleDarkMode() {
  darkModeState = darkModeState === 'auto' ? 'light'
    : darkModeState === 'light' ? 'dark'
    : 'auto';
  applyDarkMode();
}

// ── Model Configurations ───────────────────────────
function addModelConfigCard(config) {
  const fragment = modelConfigTemplate.content.cloneNode(true);
  const card = fragment.querySelector('.model-config-card');
  card.dataset.configId = config.id;

  const nameInput = card.querySelector('.model-config-name');
  const providerSelect = card.querySelector('.model-config-provider');
  const modelInput = card.querySelector('.model-config-model');
  const modelDatalist = card.querySelector('.model-config-datalist');
  const modelHint = card.querySelector('.model-config-model-hint');
  const modelWarn = card.querySelector('.model-config-model-warn');
  const refreshBtn = card.querySelector('.model-config-refresh');
  const apiKeyInput = card.querySelector('.model-config-apikey');
  const apiKeyLabel = card.querySelector('.model-config-apikey-label');
  const baseUrlField = card.querySelector('.model-config-baseurl');
  const baseUrlInput = card.querySelector('.model-config-baseurl-input');
  const effortField = card.querySelector('.model-config-effort-field');
  const effortSelect = card.querySelector('.model-config-effort');
  const toggleKeyBtn = card.querySelector('.model-config-toggle-key');
  const testBtn = card.querySelector('.model-config-test');
  const testResult = card.querySelector('.model-config-test-result');
  const deleteBtn = card.querySelector('.model-config-delete');

  nameInput.value = config.name;
  providerSelect.value = config.provider;
  apiKeyInput.value = config.apiKey;
  baseUrlInput.value = config.baseUrl || '';
  effortSelect.value = config.effort || '';

  modelDatalist.id = `model-list-${config.id}`;
  modelInput.setAttribute('list', modelDatalist.id);
  modelInput.value = config.model || getDefaultModel(config.provider);
  // True while the field still holds an auto-filled default (never a user/saved value) —
  // only then may a stale default be swapped for the closest live model
  let modelAutoFilled = !config.model;

  // Live-list state of this card: `seq` drops superseded list work, `source`
  // says what the datalist holds ('builtin' never warns), `verified` is the
  // provider|key|baseUrl|model tuple a successful Test confirmed
  const listState = { seq: 0, source: 'builtin', verified: null };
  const cardTuple = () => JSON.stringify([
    providerSelect.value, apiKeyInput.value.trim(), baseUrlInput.value.trim(), modelInput.value.trim()
  ]);
  // A Test result also depends on the effort it sent
  const testTuple = () => JSON.stringify([cardTuple(), effortSelect.value]);
  effortSelect.addEventListener('change', () => {
    testResult.hidden = true;
  });

  // Flag models missing from the provider's live list (retired IDs, typos) before
  // Test/save. Non-blocking, and never against the dated built-in list.
  const validateModel = () => {
    const value = modelInput.value.trim();
    const ids = Array.from(modelDatalist.options, o => o.value);
    const unknown = shouldWarnUnknownModel(value, ids, listState.source, listState.verified === cardTuple());
    modelWarn.hidden = !unknown;
    if (unknown) {
      const providerName = providerSelect.selectedOptions[0]?.textContent.trim() || providerSelect.value;
      modelWarn.textContent = `⚠ "${value}" is not on the list returned by ${providerName} — check the ID`;
    }
  };
  // No validation mid-typing — warn only once editing is done (change/blur)
  modelInput.addEventListener('input', () => {
    modelAutoFilled = false;
    listState.verified = null;
    modelWarn.hidden = true;
    testResult.hidden = true;
  });
  modelInput.addEventListener('change', validateModel);

  // A provider, key or base URL edit makes the shown list and any Test result
  // belong to another identity: drop in-flight list work at once (the refetch
  // may be debounced) and stop warning against the old list
  const invalidateModelList = () => {
    listState.seq++;
    listState.source = 'builtin';
    listState.verified = null;
    modelWarn.hidden = true;
    testResult.hidden = true;
    // Swap the old identity's list for the built-in one (custom: the
    // placeholder) right away — the refetch may still be debounced
    refreshModels(false, { renderOnly: true });
  };

  const onListUpdate = () => {
    const ids = Array.from(modelDatalist.options, o => o.value);
    if (modelAutoFilled && ids.length > 0 && !ids.includes(modelInput.value.trim())) {
      const replacement = closestModelId(modelInput.value.trim(), ids);
      if (replacement) modelInput.value = replacement;
    }
    if (document.activeElement !== modelInput) validateModel();
  };

  const refreshModels = (forceFetch, { renderOnly = false } = {}) => populateModelDatalist({
    datalist: modelDatalist,
    hintEl: modelHint,
    state: listState,
    provider: providerSelect.value,
    apiKey: apiKeyInput.value.trim(),
    baseUrl: baseUrlInput.value.trim(),
    forceFetch,
    renderOnly,
    onUpdate: onListUpdate
  });
  refreshModels(false);

  refreshBtn.addEventListener('click', async () => {
    refreshBtn.disabled = true;
    try {
      await refreshModels(true);
    } finally {
      refreshBtn.disabled = false;
    }
  });

  // Test calls this with the tuple captured at click. A confirmed model never
  // warns, and the key that just worked may unlock (or change) the live list.
  // A Test that finished after the card changed confirms nothing.
  const markVerified = (testedTuple) => {
    if (testedTuple !== cardTuple()) return;
    // A confirmed model is the user's choice — the live list must not swap it
    modelAutoFilled = false;
    listState.verified = testedTuple;
    modelWarn.hidden = true;
    refreshModels(true);
  };

  // DeepL has no model — hide the whole Model field; only custom has a base
  // URL, and its key is optional (local servers need none)
  const modelField = modelInput.closest('.field');
  const syncProviderFields = () => {
    const isCustom = providerSelect.value === 'custom';
    modelField.hidden = providerSelect.value === 'deepl';
    effortField.hidden = providerSelect.value === 'deepl';
    baseUrlField.hidden = !isCustom;
    apiKeyLabel.textContent = isCustom ? 'API Key (optional)' : 'API Key';
  };
  syncProviderFields();

  providerSelect.addEventListener('change', () => {
    invalidateModelList();
    if (providerSelect.value !== 'deepl') {
      modelInput.value = getDefaultModel(providerSelect.value);
      modelAutoFilled = true;
      refreshModels(false);
    }
    syncProviderFields();
    refreshActionModelSelectors();
  });

  // A freshly entered key (or custom base URL) may unlock the live list —
  // refetch after typing settles
  let modelFetchTimer = 0;
  const scheduleModelRefetch = () => {
    clearTimeout(modelFetchTimer);
    modelFetchTimer = setTimeout(() => {
      refreshModels(true);
      // DeepL has no model list, but its key's target languages feed the action cards
      if (providerSelect.value === 'deepl') syncAllActionCardModes(apiKeyInput.value.trim());
    }, 600);
  };
  const onIdentityInput = () => {
    invalidateModelList();
    // The action cards on this DeepL key drop its pending language loads now
    if (providerSelect.value === 'deepl') invalidateDeepLActionCards(card.dataset.configId);
    scheduleModelRefetch();
  };
  apiKeyInput.addEventListener('input', onIdentityInput);
  baseUrlInput.addEventListener('input', onIdentityInput);

  toggleKeyBtn.addEventListener('click', () => {
    const isPassword = apiKeyInput.type === 'password';
    apiKeyInput.type = isPassword ? 'text' : 'password';
    toggleKeyBtn.title = isPassword ? 'Hide key' : 'Show key';
  });

  testBtn.addEventListener('click', async () => {
    const btnText = testBtn.querySelector('.btn-text');
    const btnSpinner = testBtn.querySelector('.btn-spinner');
    // Snapshot the whole request before any await — the permission prompt and
    // the call itself take time, and the card may be edited meanwhile
    const provider = providerSelect.value;
    const apiKey = apiKeyInput.value.trim();
    const model = modelInput.value.trim();
    const effort = effortSelect.value;
    const testedTuple = cardTuple();
    const testedRequest = testTuple();
    // A result for a request the card no longer shows (identity, model or effort edited) is not rendered
    const showResult = (message, success) => {
      if (testedRequest === testTuple()) showTestResultInCard(testResult, message, success);
    };

    // Custom endpoints need a runtime grant for their origin. Request it
    // before any await — chrome.permissions.request needs the click gesture.
    let baseUrl;
    let origin;
    let grantedPromise;
    if (provider === 'custom') {
      try {
        baseUrl = normalizeBaseUrl(baseUrlInput.value);
        origin = new URL(baseUrl).origin;
      } catch (err) {
        showTestResultInCard(testResult, err.message, false);
        return;
      }
      if (!model) {
        showTestResultInCard(testResult, 'Enter a model ID', false);
        return;
      }
      grantedPromise = chrome.permissions.request({ origins: [origin + '/*'] }).catch(() => false);
    } else if (!apiKey) {
      showTestResultInCard(testResult, 'Enter an API key', false);
      return;
    }

    btnText.textContent = 'Testing...';
    btnSpinner.hidden = false;
    testBtn.disabled = true;
    testResult.hidden = true;

    try {
      if (provider === 'custom' && !await grantedPromise) {
        showResult(`Permission for ${origin} denied`, false);
        return;
      }
      if (provider === 'deepl') {
        const usage = await getDeepLUsage(apiKey);
        const fmt = n => n.toLocaleString('pl-PL');
        showResult(`Connection OK — ${fmt(usage.characterCount)} / ${fmt(usage.characterLimit)} characters used`, true);
        // The key works — action cards whose language load failed retry it
        if (testedRequest === testTuple()) syncAllActionCardModes(apiKey);
      } else {
        await callAI({
          provider,
          apiKey,
          model,
          baseUrl,
          effort,
          prompt: 'Say OK'
        });
        showResult('Connection OK', true);
        markVerified(testedTuple);
      }
    } catch (err) {
      showResult(err.message, false);
    } finally {
      btnText.textContent = 'Test';
      btnSpinner.hidden = true;
      testBtn.disabled = false;
    }
  });

  deleteBtn.addEventListener('click', () => {
    if (nameInput.value.trim() === '' || confirm('Delete this model configuration?')) {
      card.style.opacity = '0';
      card.style.transform = 'translateY(-4px)';
      setTimeout(() => {
        card.remove();
        refreshActionModelSelectors();
      }, 150);
    }
  });

  // Update action selectors when name changes
  nameInput.addEventListener('input', () => {
    refreshActionModelSelectors();
  });

  modelConfigsList.appendChild(card);
  refreshActionModelSelectors();
}

function showTestResultInCard(el, message, success) {
  el.textContent = message;
  el.className = `test-result model-config-test-result ${success ? 'success' : 'error'}`;
  el.hidden = false;
}

// Heals a retired default within its model family (e.g. gemini-3.1-flash-lite →
// gemini-3.2-flash-lite once 3.1 drops off the list). Longest common prefix wins;
// ties broken by shared name tokens so "-flash-lite" beats "-pro" of the same generation.
function closestModelId(target, ids) {
  const targetTokens = new Set(target.split(/[^a-z0-9]+/i).filter(Boolean));
  let best = null;
  let bestPrefix = 0;
  let bestTokens = -1;
  for (const id of ids) {
    let prefix = 0;
    const max = Math.min(id.length, target.length);
    while (prefix < max && id[prefix] === target[prefix]) prefix++;
    if (prefix === 0) continue;
    const tokens = id.split(/[^a-z0-9]+/i).filter(t => targetTokens.has(t)).length;
    if (prefix > bestPrefix || (prefix === bestPrefix && tokens > bestTokens)) {
      bestPrefix = prefix;
      bestTokens = tokens;
      best = id;
    }
  }
  return best;
}

// Cache keys whose live list was fetched during this page session — their
// cached copy is as good as live, so only forceFetch fetches them again. A
// cache key already names the whole list identity (provider + key
// fingerprint, openrouter, custom base URL + key fingerprint).
const liveFetchedModelLists = new Set();

// Strictly increasing fetch-start stamps, tagged with this page's session id:
// the cache drops a list whose fetch started before the stored one's in the
// same session (an older request that finished last); another session's
// stamps are not comparable, so its entries are always replaced
const MODEL_FETCH_SESSION_ID = crypto.randomUUID();
let lastModelFetchStamp = 0;
const nextModelFetchStamp = () => (lastModelFetchStamp = Math.max(Date.now(), lastModelFetchStamp + 1));

// Fill a card's datalist, stale-while-revalidate: the built-in list at once,
// then the cached list for this key, then a live fetch — always on the first
// run per cache key in this page session, and on every forceFetch (↻, key
// edit, successful Test). `state` is the card's listState: each run takes a
// new `seq` (the card also bumps it on provider/key/base-URL edits), and a
// superseded run never touches the list, the hint or `state.source`.
// `renderOnly` stops after the built-in list (an identity edit whose refetch
// is still debounced must not keep offering the old key's list).
async function populateModelDatalist({ datalist, hintEl, state, provider, apiKey, baseUrl, forceFetch, onUpdate, renderOnly }) {
  const seq = ++state.seq;
  const isCurrent = () => state.seq === seq;
  if (provider === 'deepl') return;

  const setHint = (label, title = '') => {
    if (!isCurrent()) return;
    hintEl.textContent = label;
    hintEl.title = title;
    hintEl.hidden = false;
  };
  const setList = (models, label, source) => {
    if (!isCurrent()) return;
    datalist.textContent = '';
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m.id;
      if (m.name && m.name !== m.id) opt.label = m.name;
      datalist.appendChild(opt);
    }
    state.source = source;
    setHint(label);
    if (onUpdate) onUpdate();
  };

  // A custom endpoint has no built-in list; its live list is cached per base URL
  let normalizedBaseUrl = '';
  if (provider === 'custom') {
    try {
      normalizedBaseUrl = normalizeBaseUrl(baseUrl);
    } catch {
      setList([], 'Enter a valid base URL to load the model list', 'builtin');
      return;
    }
    setList([], 'No model list yet — type the model ID', 'builtin');
  } else {
    setList(getAvailableModels(provider), 'Built-in list', 'builtin');
  }
  if (renderOnly) return;

  // OpenRouter's list is public; local custom servers usually need no key.
  // The others are cached per key fingerprint — a key may see its own models
  // (a custom endpoint too, when it has a key).
  const keyRequired = provider !== 'openrouter' && provider !== 'custom';
  if (keyRequired && !apiKey) return;
  const hashKey = provider !== 'openrouter' && Boolean(apiKey);
  let cacheKey = null;
  try {
    cacheKey = modelCacheKey(provider, hashKey ? await keyFingerprint(apiKey) : '', normalizedBaseUrl);
  } catch {
    // no crypto.subtle — still fetch, just don't cache
  }
  if (!isCurrent()) return;

  const cached = cacheKey ? await getCachedModelList(cacheKey).catch(() => null) : null;
  if (!isCurrent()) return;
  const fetchedThisSession = Boolean(cached) && liveFetchedModelLists.has(cacheKey);
  if (cached) {
    const age = fetchedThisSession ? 'from API' : cached.stale ? 'cached, may be outdated' : 'cached';
    setList(cached.models, `${cached.models.length} models · ${age}`, fetchedThisSession ? 'live' : 'cache');
    if (fetchedThisSession && !forceFetch) return;
  }

  const startedAt = nextModelFetchStamp();
  try {
    const models = await fetchAvailableModels(provider, apiKey, undefined, normalizedBaseUrl || undefined);
    if (models && models.length > 0) {
      setList(models, `${models.length} models · from API`, 'live');
      if (cacheKey) {
        // The list belongs to its own key, so it is cached even if this run was
        // superseded — unless a later-started fetch already stored a newer one.
        // Only a stored list counts as fetched this session.
        await setCachedModelList(cacheKey, models, { startedAt, sessionId: MODEL_FETCH_SESSION_ID }).then(
          (stored) => { if (stored) liveFetchedModelLists.add(cacheKey); },
          () => {}
        );
      }
    }
  } catch (err) {
    // Keep whatever list is showing, but say the live list is missing
    const reason = err?.message || 'Unknown error';
    if (state.source !== 'builtin') {
      setHint(`${datalist.options.length} models · cached — couldn't refresh`, reason);
    } else if (provider === 'custom') {
      setHint("Couldn't load the endpoint's model list — type the model ID", reason);
    } else {
      setHint("Built-in list — couldn't load the live list", reason);
    }
  }
}

// ── Webhooks ───────────────────────────────────────
function addWebhookCard(webhook) {
  const fragment = webhookTemplate.content.cloneNode(true);
  const card = fragment.querySelector('.webhook-card');
  card.dataset.webhookId = webhook.id;

  const nameInput = card.querySelector('.webhook-name');
  const methodSelect = card.querySelector('.webhook-method');
  const urlInput = card.querySelector('.webhook-url');
  const headersList = card.querySelector('.webhook-headers-list');
  const addHeaderBtn = card.querySelector('.webhook-add-header');
  const payloadTemplateInput = card.querySelector('.webhook-payload-template');
  const testBtn = card.querySelector('.webhook-test');
  const testResult = card.querySelector('.webhook-test-result');
  const deleteBtn = card.querySelector('.webhook-delete');

  nameInput.value = webhook.name || '';
  methodSelect.value = webhook.method || 'POST';
  urlInput.value = webhook.url || '';
  payloadTemplateInput.value = webhook.template || DEFAULT_WEBHOOK_TEMPLATE;

  for (const header of webhook.headers || []) {
    addWebhookHeaderRow(headersList, header);
  }

  addHeaderBtn.addEventListener('click', () => {
    addWebhookHeaderRow(headersList, { key: '', value: '' });
  });

  testBtn.addEventListener('click', async () => {
    await runWebhookTest(card, testBtn, testResult);
  });

  deleteBtn.addEventListener('click', () => {
    if (nameInput.value.trim() === '' || confirm('Delete this webhook?')) {
      card.style.opacity = '0';
      card.style.transform = 'translateY(-4px)';
      setTimeout(() => card.remove(), 150);
    }
  });

  webhooksList.appendChild(card);
}

function addWebhookHeaderRow(container, header) {
  const fragment = webhookHeaderTemplate.content.cloneNode(true);
  const row = fragment.querySelector('.webhook-header-row');
  row.querySelector('.webhook-header-key').value = header.key || '';
  row.querySelector('.webhook-header-value').value = header.value || '';
  row.querySelector('.webhook-header-delete').addEventListener('click', () => row.remove());
  container.appendChild(row);
}

function collectWebhookFromCard(card) {
  const headers = [];
  for (const row of card.querySelectorAll('.webhook-header-row')) {
    const key = row.querySelector('.webhook-header-key').value.trim();
    const value = row.querySelector('.webhook-header-value').value;
    if (key) headers.push({ key, value });
  }
  return {
    id: card.dataset.webhookId,
    name: card.querySelector('.webhook-name').value.trim(),
    url: card.querySelector('.webhook-url').value.trim(),
    method: card.querySelector('.webhook-method').value,
    headers,
    template: card.querySelector('.webhook-payload-template').value.trim() || DEFAULT_WEBHOOK_TEMPLATE
  };
}

function collectWebhooks() {
  const cards = webhooksList.querySelectorAll('.webhook-card');
  return [...cards].map(collectWebhookFromCard);
}

async function runWebhookTest(card, testBtn, testResult) {
  const config = collectWebhookFromCard(card);
  const btnText = testBtn.querySelector('.btn-text');
  const btnSpinner = testBtn.querySelector('.btn-spinner');

  if (!config.url) {
    showTestResult(testResult, 'Enter a URL first', false);
    return;
  }
  const origin = originPatternForUrl(config.url);
  if (!origin) {
    showTestResult(testResult, 'Invalid URL (use http/https)', false);
    return;
  }

  // chrome.permissions.request requires user activation — call before any await
  // chains away the gesture. Already-granted origins resolve immediately.
  const grantedPromise = requestWebhookPermission(config.url);

  btnText.textContent = 'Testing...';
  btnSpinner.hidden = false;
  testBtn.disabled = true;
  testResult.hidden = true;

  try {
    const granted = await grantedPromise;
    if (!granted) {
      showTestResult(testResult, 'Permission denied for this origin', false);
      return;
    }

    const result = await testWebhook(config);
    if (result.error) {
      showTestResult(testResult, `${result.error} (${result.durationMs}ms)`, false);
    } else if (result.ok) {
      const snippet = result.body ? ` — ${truncate(result.body, 80)}` : '';
      showTestResult(testResult, `${result.status} OK (${result.durationMs}ms)${snippet}`, true);
    } else {
      const snippet = result.body ? ` — ${truncate(result.body, 80)}` : '';
      showTestResult(testResult, `HTTP ${result.status}${snippet}`, false);
    }
  } catch (err) {
    showTestResult(testResult, err.message || 'Test failed', false);
  } finally {
    btnText.textContent = 'Test';
    btnSpinner.hidden = true;
    testBtn.disabled = false;
  }
}

function showTestResult(el, message, success) {
  el.textContent = message;
  el.className = `test-result webhook-test-result ${success ? 'success' : 'error'}`;
  el.hidden = false;
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// ── Action Model Selectors Sync ────────────────────
function collectModelConfigs() {
  const cards = modelConfigsList.querySelectorAll('.model-config-card');
  const configs = [];
  for (const card of cards) {
    const provider = card.querySelector('.model-config-provider').value;
    const model = provider === 'deepl'
      ? ''
      : card.querySelector('.model-config-model').value.trim();

    const config = {
      id: card.dataset.configId,
      name: card.querySelector('.model-config-name').value.trim(),
      provider,
      model,
      apiKey: card.querySelector('.model-config-apikey').value.trim(),
      effort: provider === 'deepl' ? '' : card.querySelector('.model-config-effort').value
    };
    if (provider === 'custom') {
      config.baseUrl = card.querySelector('.model-config-baseurl-input').value.trim();
    }
    configs.push(config);
  }
  return configs;
}

function refreshActionModelSelectors() {
  const configs = collectModelConfigs();
  const selectors = actionsList.querySelectorAll('.action-model-config');
  for (const select of selectors) {
    const currentValue = select.value;
    select.textContent = '';

    if (configs.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(no models configured)';
      select.appendChild(opt);
    } else {
      for (const config of configs) {
        const opt = document.createElement('option');
        opt.value = config.id;
        opt.textContent = config.name || '(unnamed)';
        if (config.id === currentValue) opt.selected = true;
        select.appendChild(opt);
      }
    }

    syncActionCardMode(select.closest('.action-card'), configs);
  }
}

function slotLabel(slot) {
  const combo = commandShortcuts.get(slot);
  return combo ? `Shortcut ${slot} (${combo})` : `Shortcut ${slot} (not set)`;
}

// DeepL-backed actions have no template — swap the textarea for a target-language select.
// The textarea stays in the DOM (hidden) so its value survives switching configs.
// `forceKey` (a DeepL key) bypasses the loader's failure cooldown for cards on
// that key — passed only by explicit retries (key edit, successful DeepL Test)
function syncActionCardMode(card, configs, { forceKey } = {}) {
  const config = actionCardConfig(card, configs);
  const isDeepL = config?.provider === 'deepl';
  card.querySelector('.action-template').hidden = isDeepL;
  card.querySelector('.action-page-row').hidden = isDeepL;
  card.querySelector('.action-target-lang').hidden = !isDeepL;
  const langState = targetLangStates.get(card);
  if (!langState) return;
  if (isDeepL) {
    const force = Boolean(forceKey) && config.apiKey.trim() === forceKey;
    syncTargetLangState(langState, config.apiKey, targetLangDeps(card), { force });
  } else if (langState.identity !== null) {
    // Off DeepL: pending loads must not render; coming back reuses a finished load
    invalidateTargetLangState(langState);
  }
}

// The config an action card runs on (the first one when none is picked)
function actionCardConfig(card, configs) {
  const select = card.querySelector('.action-model-config');
  return configs.find(c => c.id === select.value) || configs[0];
}

// Re-run syncActionCardMode on every action card — after a DeepL key edit
// (the model card's debounce) or a successful DeepL Test, cards on that key
// load (or retry, past the failure cooldown) its languages
function syncAllActionCardModes(forceKey) {
  const configs = collectModelConfigs();
  for (const card of actionsList.querySelectorAll('.action-card')) syncActionCardMode(card, configs, { forceKey });
}

// A DeepL key is being edited: drop the old key's pending loads in the cards
// on that config at once (the refetch itself stays debounced) and show the
// built-in list meanwhile
function invalidateDeepLActionCards(configId) {
  const configs = collectModelConfigs();
  for (const card of actionsList.querySelectorAll('.action-card')) {
    const langState = targetLangStates.get(card);
    if (!langState || actionCardConfig(card, configs)?.id !== configId) continue;
    invalidateTargetLangState(langState);
    renderTargetLanguages(card, DEEPL_TARGET_LANGUAGES);
  }
}

// ── DeepL target languages ─────────────────────────
// Per action card state (newTargetLangState in lib/deepl-languages.js)
const targetLangStates = new WeakMap();

// One load per DeepL key per page session, shared by every action card on that
// key; a failed or empty load is dropped, so the next sync retries
const loadDeepLLanguages = createDeepLLanguageLoader({
  readCached: async (apiKey) => {
    const key = deeplLangsCacheKey(await keyFingerprint(apiKey));
    return key ? (await getCachedModelList(key))?.models || null : null;
  },
  fetchLive: async (apiKey) => {
    const startedAt = nextModelFetchStamp();
    const langs = await fetchDeepLTargetLanguages(apiKey);
    if (langs.length > 0) {
      const key = await keyFingerprint(apiKey).then(deeplLangsCacheKey, () => null);
      if (key) await setCachedModelList(key, langs, { startedAt, sessionId: MODEL_FETCH_SESSION_ID }).catch(() => {});
    }
    return langs;
  }
});

const targetLangDeps = (card) => ({
  load: loadDeepLLanguages,
  render: (list) => renderTargetLanguages(card, list),
  fallback: DEEPL_TARGET_LANGUAGES
});

// Rebuild the select from `list`, keeping the saved and the selected value
function renderTargetLanguages(card, list) {
  const select = card.querySelector('.action-target-lang');
  const { options, value } = targetLangOptions(list, {
    saved: targetLangStates.get(card)?.saved,
    current: select.value
  });
  select.textContent = '';
  for (const lang of options) {
    const opt = document.createElement('option');
    opt.value = lang.id;
    opt.textContent = lang.name;
    select.appendChild(opt);
  }
  select.value = value;
}

// ── Actions ─────────────────────────────────────────
function renderActions(actions) {
  actionsList.textContent = '';
  for (const action of actions) {
    addActionCard(action);
  }
}

function addActionCard(action) {
  const fragment = actionTemplate.content.cloneNode(true);
  const card = fragment.querySelector('.action-card');
  card.dataset.actionId = action.id || generateActionId();

  const nameInput = card.querySelector('.action-name');
  const templateInput = card.querySelector('.action-template');
  const targetLangSelect = card.querySelector('.action-target-lang');
  const displayModeSelect = card.querySelector('.action-display-mode');
  const modelConfigSelect = card.querySelector('.action-model-config');
  const shortcutSelect = card.querySelector('.action-shortcut');
  const deleteBtn = card.querySelector('.action-delete');

  nameInput.value = action.name;
  templateInput.value = action.template;
  displayModeSelect.value = action.displayMode || 'auto';

  card.querySelector('.action-include-page').checked = action.includePageContext === true;

  // Rendered for every card (the value is collected even when hidden);
  // syncActionCardMode loads the live list once the config is DeepL
  targetLangStates.set(card, newTargetLangState(action.targetLang));
  renderTargetLanguages(card, DEEPL_TARGET_LANGUAGES);

  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'No shortcut';
  shortcutSelect.appendChild(noneOpt);
  for (const slot of SHORTCUT_SLOTS) {
    const opt = document.createElement('option');
    opt.value = slot;
    opt.textContent = slotLabel(slot);
    if (slot === action.shortcutSlot) opt.selected = true;
    shortcutSelect.appendChild(opt);
  }

  // A slot binds to one action — picking a taken slot steals it (radio-like);
  // saveSettings rejects duplicates as the backstop.
  shortcutSelect.addEventListener('change', () => {
    if (!shortcutSelect.value) return;
    for (const other of actionsList.querySelectorAll('.action-shortcut')) {
      if (other !== shortcutSelect && other.value === shortcutSelect.value) other.value = '';
    }
  });

  // Populate model config selector
  const configs = collectModelConfigs();
  if (configs.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(no models configured)';
    modelConfigSelect.appendChild(opt);
  } else {
    for (const config of configs) {
      const opt = document.createElement('option');
      opt.value = config.id;
      opt.textContent = config.name || '(unnamed)';
      if (config.id === action.modelConfigId) opt.selected = true;
      modelConfigSelect.appendChild(opt);
    }
  }

  syncActionCardMode(card, configs);
  modelConfigSelect.addEventListener('change', () => {
    syncActionCardMode(card, collectModelConfigs());
  });

  deleteBtn.addEventListener('click', () => {
    if (card.querySelector('.action-name').value.trim() === '' || confirm('Delete this action?')) {
      card.style.opacity = '0';
      card.style.transform = 'translateY(-4px)';
      setTimeout(() => card.remove(), 150);
    }
  });

  // Drag & drop — only armed when grabbed via the dedicated handle
  const dragHandle = card.querySelector('.action-drag-handle');
  const disarmDrag = () => { card.draggable = false; };
  dragHandle.addEventListener('mousedown', () => {
    card.draggable = true;
    document.addEventListener('mouseup', disarmDrag, { once: true });
  });
  card.addEventListener('dragend', disarmDrag);

  card.addEventListener('dragstart', onDragStart);
  card.addEventListener('dragend', onDragEnd);

  actionsList.appendChild(card);
}

// ── Drag & Drop ─────────────────────────────────────
function onDragStart(e) {
  draggedCard = e.currentTarget;
  draggedCard.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  // Required for Firefox
  e.dataTransfer.setData('text/plain', '');
}

function clearDropIndicator() {
  for (const card of actionsList.querySelectorAll('.drop-before, .drop-after')) {
    card.classList.remove('drop-before', 'drop-after');
  }
}

function onDragEnd() {
  if (draggedCard) {
    draggedCard.classList.remove('dragging');
    draggedCard = null;
  }
  clearDropIndicator();
}

// Where the dragged card would land for a pointer at `clientY`: before the
// first other card whose middle is below the pointer, else after the last
// one. Null when the drop would leave the order unchanged.
function dropTarget(clientY) {
  if (!draggedCard) return null;
  const others = [...actionsList.children].filter(c => c !== draggedCard);
  if (!others.length) return null;
  const below = others.find(c => {
    const rect = c.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2;
  });
  const target = below
    ? { card: below, position: 'before' }
    : { card: others[others.length - 1], position: 'after' };
  const unchanged = target.position === 'before'
    ? target.card.previousElementSibling === draggedCard
    : target.card.nextElementSibling === draggedCard;
  return unchanged ? null : target;
}

// ── Actions storage meter ──────────────────────────
// All actions share one chrome.storage.sync item (8 KB). Show the share
// while editing so a too-long prompt is caught before Save fails.
const actionsUsageEl = document.getElementById('actionsUsage');
let actionsUsageTimer = null;

function updateActionsUsage() {
  const usage = actionsSyncUsage(collectActions());
  const kb = (bytes) => (bytes / 1024).toFixed(1);
  const ratio = usage.bytes / usage.limit;
  actionsUsageEl.classList.toggle('over', ratio > 1);
  actionsUsageEl.classList.toggle('near', ratio > 0.85 && ratio <= 1);
  let text = `Actions use ${kb(usage.bytes)} KB of the 8 KB synced storage.`;
  if (ratio > 1) {
    const longest = [...usage.actions].sort((a, b) => b.bytes - a.bytes)[0];
    text += ` Over the limit — Save will fail. Shorten the longest prompts${longest ? ` (e.g. "${longest.name}", ${kb(longest.bytes)} KB)` : ''}.`;
  } else if (ratio > 0.85) {
    text += ' Close to the limit — keep new prompts short.';
  }
  actionsUsageEl.textContent = text;
}

function scheduleActionsUsage() {
  clearTimeout(actionsUsageTimer);
  actionsUsageTimer = setTimeout(updateActionsUsage, 150);
}

function initActionsUsage() {
  actionsList.addEventListener('input', scheduleActionsUsage);
  actionsList.addEventListener('change', scheduleActionsUsage);
  // Cards added, removed, reordered or re-rendered
  new MutationObserver(scheduleActionsUsage).observe(actionsList, { childList: true });
  updateActionsUsage();
}

// One set of list-level listeners: the gaps between cards count too
function initActionDragAndDrop() {
  actionsList.addEventListener('dragover', (e) => {
    if (!draggedCard) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const target = dropTarget(e.clientY);
    if (target && target.card.classList.contains(`drop-${target.position}`)) return;
    clearDropIndicator();
    if (target) target.card.classList.add(`drop-${target.position}`);
  });
  actionsList.addEventListener('dragleave', (e) => {
    if (!actionsList.contains(e.relatedTarget)) clearDropIndicator();
  });
  actionsList.addEventListener('drop', (e) => {
    if (!draggedCard) return;
    e.preventDefault();
    const target = dropTarget(e.clientY);
    clearDropIndicator();
    if (!target) return;
    actionsList.insertBefore(draggedCard, target.position === 'before' ? target.card : target.card.nextSibling);
  });
}

// ── Floating Button ─────────────────────────────────
const FLOATING_EMOJI_CHOICES = [
  '✨', '🌐', '🔤', '📝', '✏️', '🖊️', '📖', '📚',
  '🧠', '🤖', '💬', '🗨️', '💡', '🔍', '🔎', '🎯',
  '⚡', '🚀', '🔧', '🛠️', '📋', '📌', '⭐', '❤️',
  '🔥', '✅', '❓', '❗', '➡️', '🔁', '🌍', '🗣️',
  '👁️', '🧪', '🧾', '🧹', '🎓', '🪄', '📤', '🎨'
];

const FLOATING_BG_PRESETS = ['#ffffff', '#f3f4f6', '#1f2937', '#f97316', '#fef3c7', '#dbeafe', '#dcfce7'];
const TOOLTIP_BG_PRESETS = FLOATING_BG_PRESETS;
const TOOLTIP_FONT_PRESETS = ['#1f2937', '#374151', '#6b7280', '#f9fafb', '#ffffff', '#f97316'];

// Fade-in/scale like on a page. Not a CSS animation: that would replay every
// time the Appearance tab is shown.
function playPreviewIn(el) {
  el.animate(
    [{ opacity: 0, transform: 'scale(0.85)' }, { opacity: 1, transform: 'scale(1)' }],
    { duration: 150, easing: 'ease-out' },
  );
}

// Live tooltip preview in the scene — same fields content.js applies on the
// page; the position select moves the preview around the fake selection
function updateTooltipPreview() {
  tooltipPreview.style.background = tooltipBgColor.value;
  tooltipPreview.style.color = tooltipFontColor.value;
  tooltipPreview.style.fontSize = `${tooltipFontSize.value}px`;
  const pos = tooltipPosition.value || 'below';
  tooltipPreview.className = `tooltip-preview pos-${pos}`;
  const scene = tooltipPreview.closest('.floating-scene');
  scene.classList.toggle('scene-horizontal', pos === 'left' || pos === 'right');

  // The real tooltip opens aligned with the selection's left edge — mirror
  // that for above/below by indenting to the fake selection's position
  if (pos === 'below' || pos === 'above') {
    const mark = scene.querySelector('.floating-scene-selection');
    const text = scene.querySelector('.floating-scene-text');
    const offset = Math.max(0, mark.getBoundingClientRect().left - text.getBoundingClientRect().left);
    tooltipPreview.style.marginLeft = `${offset}px`;
  } else {
    tooltipPreview.style.marginLeft = '';
  }
}

// Live preview pill (click = emoji grid) + background swatches; state lives in
// floatingEmojiValue/floatingBgValue, no form inputs.
function initFloatingAppearance(fb) {
  floatingEmojiValue = fb.emoji;
  floatingBgValue = fb.bgColor;
  floatingBgColor.value = fb.bgColor;

  for (const emoji of FLOATING_EMOJI_CHOICES) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'emoji-picker-item';
    item.textContent = emoji;
    item.addEventListener('click', () => {
      floatingEmojiValue = emoji;
      floatingEmojiPicker.hidden = true;
      updateFloatingPreview();
    });
    floatingEmojiPicker.appendChild(item);
  }

  floatingEmojiBtn.addEventListener('click', () => {
    floatingEmojiPicker.hidden = !floatingEmojiPicker.hidden;
  });

  document.addEventListener('click', (e) => {
    if (floatingEmojiPicker.hidden) return;
    if (!floatingEmojiPicker.contains(e.target) && !floatingEmojiBtn.contains(e.target)) {
      floatingEmojiPicker.hidden = true;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') floatingEmojiPicker.hidden = true;
  });

  initSwatchGroup(floatingSwatches, FLOATING_BG_PRESETS, floatingBgColor, (color) => {
    floatingBgValue = color;
    updateFloatingPreview();
  }).select(fb.bgColor);
}

// Preset circles + a "custom" swatch backed by a hidden native color input.
// select(color) marks the matching preset (or custom) active and fires onPick.
function initSwatchGroup(container, presets, colorInput, onPick) {
  const select = (color) => {
    colorInput.value = color;
    for (const swatch of container.querySelectorAll('.floating-swatch')) {
      const isCustom = swatch.classList.contains('floating-swatch-custom');
      swatch.classList.toggle('active', isCustom
        ? !presets.includes(color)
        : swatch.dataset.color === color);
    }
    onPick(color);
  };

  for (const color of presets) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'floating-swatch';
    swatch.dataset.color = color;
    swatch.style.background = color;
    swatch.title = color;
    swatch.addEventListener('click', () => select(color));
    container.appendChild(swatch);
  }

  const custom = document.createElement('button');
  custom.type = 'button';
  custom.className = 'floating-swatch floating-swatch-custom';
  custom.title = 'Custom color';
  custom.addEventListener('click', () => colorInput.click());
  container.appendChild(custom);

  colorInput.addEventListener('input', () => select(colorInput.value));

  return { select };
}

// Mirrors the content.js button: custom background inline + auto-contrast label
function updateFloatingPreview() {
  playPreviewIn(floatingPreview);

  floatingPreviewEmoji.textContent = floatingEmojiValue || '✨';
  floatingEmojiBtn.textContent = floatingEmojiValue || '✨';
  const selected = floatingAction.options[floatingAction.selectedIndex];
  floatingPreviewLabel.textContent = floatingAction.value && selected ? selected.textContent : 'no action';
  floatingPreview.style.background = floatingBgValue;
  const r = parseInt(floatingBgValue.slice(1, 3), 16);
  const g = parseInt(floatingBgValue.slice(3, 5), 16);
  const b = parseInt(floatingBgValue.slice(5, 7), 16);
  const dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
  floatingPreviewLabel.style.color = dark ? '#f9fafb' : '#374151';
  floatingPreview.style.borderColor = dark ? 'rgba(255, 255, 255, 0.3)' : '';
}

function refreshFloatingActionSelect(selectedId) {
  floatingAction.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = '(no action pinned)';
  floatingAction.appendChild(none);
  for (const action of collectActions()) {
    const opt = document.createElement('option');
    opt.value = action.id;
    opt.textContent = action.name;
    if (action.id === selectedId) opt.selected = true;
    floatingAction.appendChild(opt);
  }
}

function renderFloatingDomains(domains) {
  floatingDomainsList.textContent = '';
  if (!domains?.length) {
    const empty = document.createElement('span');
    empty.className = 'floating-domains-empty';
    empty.textContent = 'No domains enabled yet';
    floatingDomainsList.appendChild(empty);
    return;
  }
  for (const host of domains) {
    const chip = document.createElement('span');
    chip.className = 'floating-domain-chip';
    const name = document.createElement('span');
    name.textContent = host;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'floating-domain-remove';
    removeBtn.title = `Remove ${host}`;
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', () => removeFloatingDomain(host));
    chip.appendChild(name);
    chip.appendChild(removeBtn);
    floatingDomainsList.appendChild(chip);
  }
}

// Applied immediately (not on Save) — mirrors the page context-menu toggle,
// which also writes straight to storage.
async function removeFloatingDomain(host) {
  const { floatingButtonSettings: fb, webhooks, modelConfigs } = await getSettings();
  const domains = (fb.domains || []).filter(d => d !== host);
  await saveSettings({ floatingButtonSettings: { ...fb, domains } });
  const usedByWebhook = (webhooks || []).some(w => {
    try { return new URL(w.url).hostname.toLowerCase() === host; } catch { return false; }
  });
  // Removing a host covered by a required manifest pattern would subtract it
  // from the active set and break API fetches (see onSave)
  const isApiHost = chrome.runtime.getManifest().host_permissions
    .some(pattern => pattern.includes(`//${host}/`));
  // A custom model endpoint on this host still needs its grant
  const usedByCustom = customOrigins(modelConfigs).some(pattern => new URL(pattern).hostname === host);
  if (!usedByWebhook && !isApiHost && !usedByCustom) {
    try {
      await chrome.permissions.remove({ origins: [`https://${host}/*`, `http://${host}/*`] });
    } catch { /* keep the grant */ }
  }
  renderFloatingDomains(domains);
}

// No pinned action → only the Action row (and the bare scene) stay visible;
// all-sites on → the domain list is irrelevant and disappears entirely
function syncFloatingVisibility() {
  const hasAction = !!floatingAction.value;
  floatingPreview.hidden = !hasAction;
  for (const row of document.querySelectorAll('.floating-extra')) {
    row.hidden = !hasAction;
  }
  document.querySelector('.floating-domains-field').hidden = !hasAction || floatingAllSites.checked;
}

// ── Restore Defaults ────────────────────────────────
function onRestoreDefaults() {
  if (!confirm('Restore default actions? Current actions will be replaced.')) return;
  renderActions(getDefaultActions());
  // The default actions rely on the default system prompt (shared writing
  // rules, <text> fencing) — offer it too, without forcing a custom one away
  if (systemPromptInput.value.trim() !== getDefaultSystemPrompt().trim()
    && confirm('Also restore the default system prompt? The default actions rely on its shared rules.')) {
    systemPromptInput.value = getDefaultSystemPrompt();
  }
}

// ── Save ────────────────────────────────────────────
async function onSave() {
  const modelConfigs = collectModelConfigs();
  const webhooks = collectWebhooks();
  const actions = collectActions();
  const systemPrompt = systemPromptInput.value;
  const darkMode = darkModeState;

  // Grant webhook and custom-endpoint origins while we still have the click
  // gesture (before any await), in one prompt — otherwise the first tooltip
  // send or custom-model run would fail with a network error.
  const webhookUrls = webhooks.map(w => w.url).filter(Boolean);
  const customOriginList = customOrigins(modelConfigs);
  // (They are requested by the one combined restore request below — a second,
  // concurrent chrome.permissions.request would show two prompts or fail.)

  // The all-sites grant/cleanup needs the same gesture — start before any
  // await too. Removing the broad https://*/* grant SUBTRACTS everything it
  // contains from the active/granted permission sets, INCLUDING the required
  // API host_permissions from the manifest AND the per-domain opt-in grants
  // (Chromium collapses pattern sets) — fetches then hit CORS and the button
  // dies on listed domains. The repair: one combined re-request of the
  // manifest hosts plus every listed domain right after the remove (a single
  // prompt at most; silent when everything is still granted). It runs on
  // every save as a self-heal for profiles already affected.
  const wantAllSites = floatingAllSites.checked;
  // Domains read from the rendered chips — the storage read comes only after
  // an await, which would forfeit the click gesture
  const domainOrigins = [...floatingDomainsList.querySelectorAll('.floating-domain-chip > span:first-child')]
    .flatMap(el => [`https://${el.textContent}/*`, `http://${el.textContent}/*`]);
  const allSitesPromise = (async () => {
    let granted = true;
    if (wantAllSites && !floatingAllSitesStored) {
      granted = await chrome.permissions.request({ origins: ALL_SITE_ORIGINS }).catch(() => false);
    } else if (!wantAllSites && floatingAllSitesStored) {
      await chrome.permissions.remove({ origins: ALL_SITE_ORIGINS }).catch(() => { /* keep the grant */ });
    }
    // Everything the remove may have subtracted, webhook origins included
    const restored = await chrome.permissions.request({
      origins: buildRestoreOrigins({
        manifestHosts: chrome.runtime.getManifest().host_permissions,
        domains: domainOrigins,
        webhookUrls,
        customOrigins: customOriginList
      })
    }).catch(() => false); // e.g. gesture consumed by a prompt above — next save repairs
    return { granted, restored };
  })();

  // width/height are owned by the tooltip's resize handle (content.js), and
  // domains by the page context-menu toggle — re-read them fresh so saving
  // options doesn't reset them.
  const { tooltipSettings: currentTs, floatingButtonSettings: currentFb } = await getSettings();

  const tooltipSettings = {
    bgColor: tooltipBgColor.value,
    fontColor: tooltipFontColor.value,
    fontSize: parseInt(tooltipFontSize.value, 10),
    position: tooltipPosition.value,
    width: currentTs.width,
    height: currentTs.height
  };

  const { granted: allSitesGranted, restored: permissionsRestored } = await allSitesPromise;
  if (!allSitesGranted) floatingAllSites.checked = false;

  const floatingButtonSettings = {
    delayMs: parseInt(floatingDelay.value, 10),
    actionId: floatingAction.value || null,
    emoji: floatingEmojiValue,
    bgColor: floatingBgValue,
    domains: currentFb.domains,
    allSites: wantAllSites && allSitesGranted
  };

  try {
    await saveSettings({ modelConfigs, webhooks, actions, tooltipSettings, floatingButtonSettings, systemPrompt, darkMode });
    persistThemeBootValue(darkMode);
    // The stored target language changed — later re-renders must not bring
    // back the old one. Taken from the persisted snapshot, not the live select.
    const savedTargetLangs = new Map(actions.map(a => [a.id, a.targetLang]));
    for (const card of actionsList.querySelectorAll('.action-card')) {
      const langState = targetLangStates.get(card);
      if (langState && savedTargetLangs.has(card.dataset.actionId)) {
        langState.saved = savedTargetLangs.get(card.dataset.actionId) || '';
      }
    }
    floatingAllSitesStored = floatingButtonSettings.allSites;
    syncFloatingVisibility();
    // Check what the combined request left granted
    const hasOrigins = (origins) => {
      const unique = [...new Set(origins.filter(Boolean))];
      return unique.length ? chrome.permissions.contains({ origins: unique }).catch(() => false) : true;
    };
    const webhooksGranted = await hasOrigins(webhookUrls.map(originPatternForUrl));
    const customGranted = await hasOrigins(customOriginList);
    const warnings = [];
    if (!webhooksGranted) warnings.push('webhook origin permission not granted, sending will fail');
    if (!customGranted) warnings.push('custom endpoint permission not granted');
    if (wantAllSites && !allSitesGranted) warnings.push('all-sites permission denied — floating button stays per-domain');
    if (!permissionsRestored && webhooksGranted && customGranted) warnings.push('some permissions could not be restored — click Save again');
    showSaveStatus(warnings.length ? `Saved — ${warnings.join('; ')}` : 'Saved', warnings.length === 0);
  } catch (err) {
    showSaveStatus(err.message, false);
  }
}

// ── Export / Import ─────────────────────────────────
async function onExport() {
  if (!confirm('The file will contain your API keys and webhook tokens in plain text. Keep it private and delete it after importing.\n\nOnly saved settings are exported. Continue?')) return;
  try {
    const url = URL.createObjectURL(new Blob([await exportSettings()], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `contexthelper-settings-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (err) {
    showSaveStatus(err.message, false);
  }
}

async function onImport() {
  const [file] = importFile.files;
  if (!file) return;
  try {
    const imported = parseSettingsExport(await file.text());
    // A file from someone else could point a model or webhook at their server
    const servers = buildRestoreOrigins({
      // Parsed here: buildRestoreOrigins passes pattern-like strings through raw
      webhookUrls: imported.webhooks.map(w => originPatternForUrl(w.url)),
      customOrigins: customOrigins(imported.modelConfigs)
    }).map(origin => origin.replace('/*', ''));
    if (!confirm('Replace ALL current settings, including models and API keys, with the ones from this file? Import only files you trust.'
      + (servers.length ? `\n\nIt sets up these custom model and webhook servers, which can receive your selected text:\n${servers.join('\n')}` : ''))) return;
    await importSettings(imported);

    // Site permissions cannot be requested here (the click gesture is gone
    // after reading the file) — the Save button requests all of them
    const saved = await getSettings();
    const origins = buildRestoreOrigins({
      manifestHosts: chrome.runtime.getManifest().host_permissions,
      domains: saved.floatingButtonSettings.domains.flatMap(d => [`https://${d}/*`, `http://${d}/*`]),
      webhookUrls: saved.webhooks.map(w => w.url),
      customOrigins: customOrigins(saved.modelConfigs)
    });
    if (!await chrome.permissions.contains({ origins }).catch(() => false)) {
      alert('Settings imported. Click "Save settings" once to grant this browser access to your webhook, custom model and floating button sites.');
    }
    location.reload();
  } catch (err) {
    alert(`Import failed.\n\n${err.message}`);
  } finally {
    importFile.value = ''; // the same file can be picked again
  }
}

function collectActions() {
  const cards = actionsList.querySelectorAll('.action-card');
  const actions = [];
  for (const card of cards) {
    const name = card.querySelector('.action-name').value.trim();
    const template = card.querySelector('.action-template').value;
    const displayMode = card.querySelector('.action-display-mode').value;
    const modelConfigId = card.querySelector('.action-model-config').value;
    const targetLang = card.querySelector('.action-target-lang').value;
    const shortcutSlot = card.querySelector('.action-shortcut')?.value || '';
    const includePageContext = card.querySelector('.action-include-page')?.checked === true;
    if (name) {
      actions.push({ id: card.dataset.actionId || generateActionId(), name, template, displayMode, modelConfigId, targetLang, shortcutSlot, includePageContext });
    }
  }
  return actions;
}

function showSaveStatus(message, success) {
  if (saveStatusTimeoutId) clearTimeout(saveStatusTimeoutId);
  saveStatus.textContent = message;
  saveStatus.className = `save-status ${success ? 'success' : 'error'}`;
  saveStatus.hidden = false;
  saveStatusTimeoutId = setTimeout(() => { saveStatus.hidden = true; }, 3000);
}
