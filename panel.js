import { getSettings, onSettingsChanged, loadRejectedTuning } from './lib/storage.js';
import { callAI } from './lib/api-client.js';
import {
  ASK_ACTION_ID, shouldStream, createThrottle, isRetryableError, stripEchoedFence, resultConversation
} from './lib/chat.js';
import { buildPanelRequest } from './lib/panel.js';
import { resolveTheme, THEME_BOOT_KEY } from './lib/theme.js';

const RENDER_THROTTLE_MS = 100;

const $ = (id) => document.getElementById(id);
const systemDarkMedia = window.matchMedia('(prefers-color-scheme: dark)');

let themePreference = 'auto';
let controller = null; // AbortController of the run in progress
let lastSpec = null;   // what Retry repeats
let conversation = null; // what a follow-up continues, null when it cannot

// ── Settings ────────────────────────────────────────
async function loadSettings() {
  const { actions, darkMode } = await getSettings();
  themePreference = darkMode;
  try {
    localStorage.setItem(THEME_BOOT_KEY, darkMode); // read by theme-boot.js on the next open
  } catch { /* storage blocked — boot falls back to the system theme */ }
  applyTheme();

  $('actions').replaceChildren(...actions.map((action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary';
    button.textContent = action.name;
    button.addEventListener('click', () => start({ actionId: action.id, label: action.name }));
    return button;
  }));
}

function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme(themePreference, systemDarkMedia.matches);
}

// ── View ────────────────────────────────────────────
function showText(text) {
  // shortcut: the result is plain text, render Markdown when actions start asking models for it
  $('result').textContent = text;
  $('result').hidden = !text;
}

function render({ status = '', text = '', error = '', retryable = false, running = false }) {
  const focused = document.activeElement;
  $('status').textContent = status;
  showText(text);
  $('error').textContent = error;
  $('error').hidden = !error;
  $('retryBtn').hidden = !retryable;
  $('settingsBtn').hidden = !error || retryable;
  $('spinner').hidden = $('cancelBtn').hidden = !running;
  $('copyBtn').hidden = running || !text;
  $('followForm').hidden = running || !conversation;

  // Keep keyboard focus when the control that had it just disappeared
  if (focused?.closest('[hidden]')) {
    const next = ['cancelBtn', 'retryBtn', 'settingsBtn', 'instruction', 'copyBtn', 'sourceText'];
    $(next.find(id => !$(id).closest('[hidden]'))).focus();
  }
}

// ── Runs ────────────────────────────────────────────
function start(spec) {
  const text = $('sourceText').value;
  if (!text.trim()) {
    $('status').textContent = 'Paste some text first';
    $('sourceText').focus();
    return;
  }
  run({ ...spec, text });
}

// One run at a time: a new run aborts the previous one, whose signal then
// keeps everything it still delivers off the page
async function run(spec) {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  lastSpec = spec;
  conversation = null;
  render({ status: `${spec.label}…`, running: true });

  let partialText = '';
  const throttle = createThrottle((text) => { if (!signal.aborted) showText(text); }, RENDER_THROTTLE_MS);
  try {
    const settings = await getSettings();
    await loadRejectedTuning();
    if (signal.aborted) return;

    const { config, messages, prompt, systemPrompt, targetLang } = buildPanelRequest(settings, spec);
    const { provider, apiKey, model, baseUrl, effort } = config;
    const streaming = shouldStream({ provider, displayMode: 'tooltip', editable: false });
    const answer = await callAI({
      provider, apiKey, model, baseUrl, effort, messages, prompt, systemPrompt, targetLang, signal,
      onDelta: streaming ? (text) => { partialText = text; throttle.call(text); } : undefined
    });
    if (signal.aborted) return;

    const text = messages ? stripEchoedFence(answer) : answer;
    conversation = messages ? resultConversation(messages, text) : null;
    $('instruction').value = '';
    render({ status: 'Done', text });
  } catch (err) {
    if (signal.aborted) return;
    stopWith({
      text: partialText,
      error: err?.message || 'An unknown error occurred',
      retryable: isRetryableError(err)
    });
  } finally {
    throttle.cancel();
  }
}

// A run that ended without an answer. A follow-up falls back to the answer
// it was about, which can then be followed up again.
function stopWith(view) {
  conversation = lastSpec.conversation ?? null;
  render({ ...view, text: conversation ? conversation.at(-1).content : view.text });
}

// ── Events ──────────────────────────────────────────
$('askForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const question = $('question').value;
  if (question.trim()) start({ actionId: ASK_ACTION_ID, label: 'Ask', question });
});

$('followForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const instruction = $('instruction').value;
  if (instruction.trim()) run({ ...lastSpec, conversation, instruction });
});

$('cancelBtn').addEventListener('click', () => {
  controller.abort();
  stopWith({ status: 'Cancelled', text: $('result').textContent });
});

$('retryBtn').addEventListener('click', () => run(lastSpec));

$('settingsBtn').addEventListener('click', () => chrome.runtime.openOptionsPage());

$('copyBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('result').textContent);
    $('status').textContent = 'Copied';
  } catch {
    $('status').textContent = 'Copy failed. Select the text and press Ctrl+C';
  }
});

systemDarkMedia.addEventListener('change', applyTheme);
onSettingsChanged((changes) => {
  if (changes.actions || changes.darkMode) loadSettings();
});
loadSettings();
