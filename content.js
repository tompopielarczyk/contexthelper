(() => {
  'use strict';

  if (window.__contexthelper_loaded) return;

  let overlayHost = null;
  let shadowRoot = null;
  let lastSelectionRect = null;
  let activeCleanups = [];
  let activeRequestId = null; // id of the run whose UI is showing; null = none
  let activeSelectionSnapshot = null;
  // Last result tooltip, for "Reopen last result": this page's memory only
  let lastResult = null;
  // Runs the page requested itself (refine, retry) show the spinner before
  // the background's AI_PROCESSING_START; the clientId ties the two together
  let pendingClientId = null; // clientId of the spinner shown ahead of START
  const dismissedClientIds = new Set(); // dismissed before START arrived
  const MAX_DISMISSED_CLIENT_IDS = 20;
  // AI_CHUNK carries only new text at an offset: chars of the active run's
  // answer already shown, and whether a gap made the stream unusable (the
  // run then waits for AI_RESULT, which carries the full text)
  let streamShownLength = 0;
  let streamDesynced = false;
  // Watchdogs, so a lost message can never leave a spinner up forever. Never
  // resend on expiry — only tell the user. Module-level (not activeCleanups):
  // the first chunk's hideOverlay() must not clear them.
  const START_WATCHDOG_MS = 20_000; // requestRun → its AI_PROCESSING_START
  // The background sends AI_HEARTBEAT every 20 s (KEEPALIVE_INTERVAL_MS) for
  // as long as a run is alive; 60 s of silence (no heartbeat, no chunk)
  // means the worker died
  const LIVENESS_TIMEOUT_MS = 60_000;
  let startWatchdog = null;
  let completionWatchdog = null;

  // Chrome's PDF viewer is an iframe that keeps all clicks and keys made in it
  const IS_PDF = document.contentType === 'application/pdf';

  function isTextControl(el) {
    if (!el) return false;
    return el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
  }

  // `control`: the element whose own selection counts when the page has none
  // (a selection inside input/textarea is not in window.getSelection())
  function captureSelectionRect(control) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect && (rect.width > 0 || rect.height > 0)) {
        lastSelectionRect = rect;
        return;
      }
    }
    // (null offsets, e.g. a checkbox or an email input, compare as false)
    if (isTextControl(control) && control.selectionEnd > control.selectionStart) {
      lastSelectionRect = control.getBoundingClientRect();
    }
  }

  // Capture selection position on mouseup (before context menu clears it)
  // and on contextmenu for right-click
  document.addEventListener('mouseup', (e) => captureSelectionRect(e.target));
  document.addEventListener('contextmenu', (e) => captureSelectionRect(e.target));

  // Selection present at injection time (script loads after context menu click)
  captureSelectionRect(document.activeElement);

  chrome.runtime.onMessage.addListener((message) => {
    const ts = message.tooltipSettings;

    switch (message.type) {
      case 'AI_PROCESSING_START':
        if (message.clientId && dismissedClientIds.has(message.clientId)) {
          // The user closed the early spinner — stop the run, show nothing
          dismissedClientIds.delete(message.clientId);
          sendCancel(message.requestId);
          return;
        }
        // Another run took the screen before the pending request's START:
        // that request was superseded, so its START (if it still comes)
        // must only cancel it — or dismissing this run would let it reopen
        if (pendingClientId !== null && message.clientId !== pendingClientId) {
          markClientIdDismissed(pendingClientId);
        }
        // A run the page requested keeps the original selection (requestRun):
        // by now the focus may be in the tooltip's own input
        if (pendingClientId === null || message.clientId !== pendingClientId) {
          activeSelectionSnapshot = captureInsertionSnapshot();
        }
        pendingClientId = null;
        clearStartWatchdog();
        if (message.requestId !== undefined) {
          activeRequestId = message.requestId;
          armCompletionWatchdog(message.requestId, ts);
        }
        streamShownLength = 0;
        streamDesynced = false;
        hideFloatingButton();
        showLoading(ts);
        break;
      case 'AI_HEARTBEAT':
        if (activeRequestId === null || message.requestId !== activeRequestId) return;
        armCompletionWatchdog(activeRequestId, ts); // the run is alive
        break;
      case 'AI_CHUNK':
        if (activeRequestId === null || message.requestId !== activeRequestId) return;
        armCompletionWatchdog(activeRequestId, ts); // the run is alive
        if (streamDesynced || typeof message.delta !== 'string' || !message.delta) return;
        if (message.offset !== streamShownLength) {
          // A lost or reordered chunk (never expected: the background sends
          // in order) — stop appending and let AI_RESULT show the full text
          streamDesynced = true;
          return;
        }
        streamShownLength += message.delta.length;
        showStreamingTooltip(message.delta, ts);
        break;
      case 'AI_RESULT': {
        if (activeRequestId === null || message.requestId !== activeRequestId) return;
        activeRequestId = null; // run finished — later messages for it are stale
        clearCompletionWatchdog();
        // Read before hideOverlay() removes the streaming tooltip, so the
        // result opens where the stream was
        const position = getStreamingPosition();
        hideOverlay();
        const mode = message.displayMode || 'auto';
        const opts = {
          sendContext: message.webhooks?.length && message.webhookData
            ? { webhooks: message.webhooks, webhookData: message.webhookData }
            : null,
          position,
          note: message.note,
          snapshot: replaceableSnapshot(message.sourceText),
          // Not for an insert-mode fallback: refining there is not offered
          refine: message.conversation && mode !== 'insert'
            ? { actionId: message.actionId, conversation: message.conversation, sourceText: message.sourceText }
            : null
        };
        if (mode === 'tooltip') {
          showResultTooltip(message.text, ts, opts);
        } else if (mode === 'insert') {
          const replaced = replaceSelectedText(message.text, activeSelectionSnapshot) || forceReplaceInDOM(message.text, activeSelectionSnapshot);
          if (!replaced) showResultTooltip(message.text, ts, opts);
        } else {
          const replaced = message.editable ? replaceSelectedText(message.text, activeSelectionSnapshot) : false;
          if (!replaced) showResultTooltip(message.text, ts, opts);
        }
        activeSelectionSnapshot = null;
        break;
      }
      case 'AI_ERROR': {
        if (activeRequestId === null || message.requestId !== activeRequestId) return;
        activeRequestId = null;
        clearCompletionWatchdog();
        const snapshot = activeSelectionSnapshot;
        activeSelectionSnapshot = null;
        const position = getStreamingPosition();
        hideOverlay();
        showErrorTooltip(message.message, ts, {
          retry: message.retry || null,
          partialText: message.partialText || '',
          position,
          snapshot
        });
        break;
      }
      case 'ASK_PROMPT': {
        if (!message.page && (typeof message.selectionText !== 'string' || !message.selectionText.trim())) return;
        // A run still showing here would replace the input with its result
        cancelActiveRun();
        hideFloatingButton();
        showAskInput(message.page ? { page: true } : { selectionText: message.selectionText }, ts);
        break;
      }
      case 'REOPEN_RESULT':
        if (activeRequestId !== null || pendingClientId !== null) return; // never drop a paid run
        hideFloatingButton();
        if (lastResult) showResultTooltip(lastResult.text, ts, lastResult.opts);
        else showErrorTooltip('No result to reopen on this page', ts);
        break;
    }
  });

  function ensureShadowHost() {
    const root = document.body || document.documentElement;
    if (overlayHost && root.contains(overlayHost)) return;

    overlayHost = document.createElement('div');
    overlayHost.id = 'contexthelper-overlay-host';
    overlayHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:0;left:0;pointer-events:none;';
    root.appendChild(overlayHost);
    shadowRoot = overlayHost.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = getShadowStyles();
    shadowRoot.appendChild(style);
  }

  function hideOverlay() {
    // Clean up event listeners from previous overlay
    for (const cleanup of activeCleanups) {
      try { cleanup(); } catch { /* keep cleaning up the rest */ }
    }
    activeCleanups = [];

    if (!shadowRoot) return;
    const existing = shadowRoot.querySelector('.cmn-overlay');
    if (existing) existing.remove();
  }

  function getViewport() {
    const vv = window.visualViewport;
    return {
      top: vv?.offsetTop || 0,
      left: vv?.offsetLeft || 0,
      width: vv?.width || window.innerWidth,
      height: vv?.height || window.innerHeight
    };
  }

  function getPosition(preferredPosition, estimatedSize) {
    const rect = lastSelectionRect;
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      return { top: 100, left: 100 };
    }

    const margin = 8;
    const viewport = getViewport();
    const tooltipMaxWidth = estimatedSize?.width || 420;
    const tooltipEstimatedHeight = estimatedSize?.height || 200;
    const pos = preferredPosition || 'below';

    let top, left;

    if (pos === 'above') {
      top = rect.top - margin - tooltipEstimatedHeight;
      left = rect.left;
    } else if (pos === 'left') {
      top = rect.top;
      left = rect.left - margin - tooltipMaxWidth;
    } else if (pos === 'right') {
      top = rect.top;
      left = rect.right + margin;
    } else {
      // 'below' (default)
      top = rect.bottom + margin;
      // Flip above if not enough space below
      if (rect.bottom + tooltipEstimatedHeight > viewport.top + viewport.height) {
        top = rect.top - margin - tooltipEstimatedHeight;
      }
      left = rect.left;
    }

    // Clamp to viewport
    const minTop = viewport.top + margin;
    const minLeft = viewport.left + margin;
    const maxTop = Math.max(minTop, viewport.top + viewport.height - tooltipEstimatedHeight - margin);
    top = Math.min(Math.max(top, minTop), maxTop);
    const maxLeft = Math.max(minLeft, viewport.left + viewport.width - tooltipMaxWidth - margin);
    left = Math.min(Math.max(left, minLeft), maxLeft);

    return { top, left };
  }

  function appendAndClampOverlay(el, pos) {
    el.style.top = `${pos.top}px`;
    el.style.left = `${pos.left}px`;
    shadowRoot.appendChild(el);
    clampOverlay(el);
    if (IS_PDF) {
      // Take the focus from the viewer, or Esc would never get here
      el.tabIndex = -1;
      el.style.outline = 'none';
      el.focus({ preventScroll: true });
    }
  }

  // Use real rendered size instead of rough estimate to keep overlay on screen.
  function clampOverlay(el) {
    const margin = 8;
    const viewport = getViewport();
    const rect = el.getBoundingClientRect();
    const minTop = viewport.top + margin;
    const minLeft = viewport.left + margin;
    const maxTop = Math.max(minTop, viewport.top + viewport.height - rect.height - margin);
    const maxLeft = Math.max(minLeft, viewport.left + viewport.width - rect.width - margin);
    const currentTop = Number.parseFloat(el.style.top) || margin;
    const currentLeft = Number.parseFloat(el.style.left) || margin;
    const clampedTop = Math.min(Math.max(currentTop, minTop), maxTop);
    const clampedLeft = Math.min(Math.max(currentLeft, minLeft), maxLeft);

    if (clampedTop !== currentTop || clampedLeft !== currentLeft) {
      el.style.top = `${clampedTop}px`;
      el.style.left = `${clampedLeft}px`;
    }
  }

  function applyTooltipStyles(el, ts) {
    if (!ts) return;
    const validColor = (value) => /^#[0-9a-fA-F]{6}$/.test(value || '');
    if (validColor(ts.bgColor) && ts.bgColor !== '#ffffff') {
      el.style.background = ts.bgColor;
      el.style.setProperty('--cmn-bg', ts.bgColor); // the menus are tinted from it
    }
    if (validColor(ts.fontColor) && ts.fontColor !== '#1f2937') {
      el.style.color = ts.fontColor;
    }
    const fontSize = Number.parseInt(ts.fontSize, 10);
    if (Number.isFinite(fontSize) && fontSize !== 14) {
      el.style.fontSize = `${Math.min(Math.max(fontSize, 10), 24)}px`;
    }
  }

  function createCloseButton(onClick, title = '') {
    const btn = document.createElement('button');
    btn.className = 'cmn-btn cmn-btn-close';
    btn.textContent = '\u2715';
    btn.title = title;
    btn.addEventListener('click', () => onClick());
    return btn;
  }

  // Shows the outcome on the button itself for a moment
  function createCopyButton(text, label, className) {
    const btn = document.createElement('button');
    btn.className = `cmn-btn ${className}`;
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied!';
      } catch {
        btn.textContent = 'Error!';
      }
      const resetTimer = setTimeout(() => {
        if (btn.isConnected) btn.textContent = label;
      }, 1500);
      activeCleanups.push(() => clearTimeout(resetTimer));
    });
    return btn;
  }

  function showLoading(ts) {
    ensureShadowHost();
    hideOverlay();

    const pos = getPosition(ts?.position);
    const el = document.createElement('div');
    el.className = 'cmn-overlay cmn-loading';
    applyTooltipStyles(el, ts);

    const spinner = document.createElement('div');
    spinner.className = 'cmn-spinner';

    const label = document.createElement('span');
    label.textContent = 'Processing...';

    const closeBtn = createCloseButton(cancelActiveRun, 'Cancel');
    closeBtn.classList.add('cmn-loading-close');

    el.appendChild(spinner);
    el.appendChild(label);
    el.appendChild(closeBtn);
    appendAndClampOverlay(el, pos);

    // Only Esc or ✕ cancels the run. A click on the page (e.g. back into the
    // textarea an insert-mode run will write to) must not throw away a
    // request whose tokens are already being spent.
    addEscHandler(cancelActiveRun);
  }

  function addEscHandler(onEscape) {
    const escHandler = (e) => {
      if (e.key === 'Escape') onEscape();
    };
    document.addEventListener('keydown', escHandler);
    activeCleanups.push(() => document.removeEventListener('keydown', escHandler));
  }

  // Outside-click dismissal, armed after a short delay so the click that
  // started the run cannot close the overlay right away
  function addOutsideClickHandler(onOutside) {
    const ignoreOutsideClickUntil = performance.now() + 400;
    const clickHandler = (e) => {
      if (performance.now() < ignoreOutsideClickUntil) return;
      if (!overlayHost.contains(e.target)) onOutside();
    };
    // A click in the PDF viewer only shows as a blur; the document still has
    // the focus then, unlike when the user switches to another tab or window
    const blurHandler = () => {
      if (performance.now() >= ignoreOutsideClickUntil && document.hasFocus()) onOutside();
    };
    const clickTimer = setTimeout(() => {
      document.addEventListener('mousedown', clickHandler);
      activeCleanups.push(() => document.removeEventListener('mousedown', clickHandler));
      if (IS_PDF) {
        window.addEventListener('blur', blurHandler);
        activeCleanups.push(() => window.removeEventListener('blur', blurHandler));
      }
    }, 100);
    activeCleanups.push(() => clearTimeout(clickTimer));
  }

  // Dismissal of the spinner or the streaming tooltip: tell the background to
  // abort the run, then forget it so its late chunks/result are dropped.
  function cancelActiveRun() {
    const requestId = activeRequestId;
    if (requestId !== null) {
      sendCancel(requestId);
    } else if (pendingClientId !== null) {
      // START not here yet — remember the id so that START cancels the run
      markClientIdDismissed(pendingClientId);
    }
    pendingClientId = null;
    activeRequestId = null;
    activeSelectionSnapshot = null;
    clearStartWatchdog();
    clearCompletionWatchdog();
    hideOverlay();
  }

  // Ask the background to abort a run (it ignores ids it no longer runs)
  function sendCancel(requestId) {
    try {
      chrome.runtime.sendMessage({ type: 'CANCEL_ACTION', requestId }).catch(() => {});
    } catch { /* extension reloaded mid-session */ }
  }

  function clearStartWatchdog() {
    clearTimeout(startWatchdog);
    startWatchdog = null;
  }

  function clearCompletionWatchdog() {
    clearTimeout(completionWatchdog);
    completionWatchdog = null;
  }

  // Liveness watchdog: (re)armed by START and by every heartbeat or chunk
  // of the active run; cleared by its result, error or cancellation. There
  // is no overall deadline — a long reasoning run stays alive while the
  // background keeps beating. Expiry cancels the run in the background
  // (no more tokens spent if it is somehow still going), drops it here
  // (late messages for it are then ignored) and says so. Never resends.
  function armCompletionWatchdog(requestId, ts) {
    clearCompletionWatchdog();
    completionWatchdog = setTimeout(() => {
      completionWatchdog = null;
      if (activeRequestId !== requestId) return;
      sendCancel(requestId);
      activeRequestId = null;
      activeSelectionSnapshot = null;
      showErrorTooltip('No response — the request may have been interrupted', ts);
    }, LIVENESS_TIMEOUT_MS);
  }

  function markClientIdDismissed(clientId) {
    dismissedClientIds.add(clientId);
    if (dismissedClientIds.size > MAX_DISMISSED_CLIENT_IDS) {
      dismissedClientIds.delete(dismissedClientIds.values().next().value);
    }
  }

  function getStreamingPosition() {
    const el = shadowRoot?.querySelector('.cmn-streaming');
    if (!el) return null;
    const top = Number.parseFloat(el.style.top);
    const left = Number.parseFloat(el.style.left);
    return Number.isFinite(top) && Number.isFinite(left) ? { top, left } : null;
  }

  // Shared starting size of the streaming and result tooltips, so the result
  // replaces the stream without jumping
  function tooltipBox(el, ts) {
    const storedWidth = tooltipDimension(ts?.width);
    const storedHeight = tooltipDimension(ts?.height);
    const width = storedWidth || 420;
    el.style.width = `${width}px`;
    el.style.maxHeight = storedHeight ? `${storedHeight}px` : '400px';
    return { width, height: storedHeight || 200 };
  }

  // Live view of a streaming answer: created on the first chunk, then each
  // chunk's delta is appended. Plain text (markdown renders once the result
  // arrives).
  function showStreamingTooltip(delta, ts) {
    ensureShadowHost();
    let el = shadowRoot.querySelector('.cmn-streaming');
    if (!el) {
      hideOverlay(); // spinner + its Esc handler

      el = document.createElement('div');
      el.className = 'cmn-overlay cmn-tooltip cmn-streaming';
      const size = tooltipBox(el, ts);
      applyTooltipStyles(el, ts);

      const closeBtn = createCloseButton(cancelActiveRun, 'Stop');

      const content = document.createElement('div');
      content.className = 'cmn-content cmn-stream-content';
      const textEl = document.createElement('span');
      textEl.className = 'cmn-stream-text';
      const caret = document.createElement('span');
      caret.className = 'cmn-caret';
      content.appendChild(textEl);
      content.appendChild(caret);

      el.appendChild(closeBtn);
      el.appendChild(content);
      appendAndClampOverlay(el, getPosition(ts?.position, size));

      // Like the spinner: only Esc or ✕ stops the stream, never an outside click
      addEscHandler(cancelActiveRun);
    }

    const content = el.querySelector('.cmn-stream-content');
    // Follow the text only when the reader is already at the bottom
    const atBottom = content.scrollHeight - content.scrollTop - content.clientHeight <= 24;
    renderStreamDelta(el.querySelector('.cmn-stream-text'), delta);
    if (atBottom) content.scrollTop = content.scrollHeight;
    clampOverlay(el); // the tooltip grows while text arrives
  }

  // Append a chunk's new text, fading it in. A finished fade turns its span
  // back into plain text, so a long stream doesn't leave thousands of spans
  // behind.
  function renderStreamDelta(textEl, delta) {
    if (!delta) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      textEl.appendChild(document.createTextNode(delta));
      return;
    }
    const span = document.createElement('span');
    span.className = 'cmn-fade';
    span.textContent = delta;
    span.addEventListener('animationend', () => {
      span.replaceWith(document.createTextNode(span.textContent));
      textEl.normalize();
    }, { once: true });
    textEl.appendChild(span);
  }

  function tooltipDimension(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /**
   * @param {string} text
   * @param {object} ts  tooltipSettings
   * @param {{ sendContext?: object | null, position?: { top: number, left: number } | null,
   *   refine?: { actionId: string, conversation: Array, sourceText: string } | null }} [opts]
   *   `position` pins the tooltip (e.g. where the stream was); `refine`
   *   renders the refine bar (absent for DeepL and insert results).
   */
  function showResultTooltip(text, ts, opts = {}) {
    const { sendContext = null, position = null, refine = null, note, snapshot = null } = opts;
    lastResult = { text, opts };
    ensureShadowHost();
    hideOverlay();

    const el = document.createElement('div');
    el.className = 'cmn-overlay cmn-tooltip cmn-resizable';
    // Starting size; the CSS resize handle overrides via inline width/height.
    // Default max-height keeps short results compact — cleared on first drag
    // so the user can grow past it (CSS caps everything at the viewport).
    const size = tooltipBox(el, ts);
    const pos = position || getPosition(ts?.position, size);
    applyTooltipStyles(el, ts);

    const closeBtn = createCloseButton(hideOverlay);

    const content = document.createElement('div');
    content.className = 'cmn-content';
    content.appendChild(parseMarkdown(text));

    const actions = document.createElement('div');
    actions.className = 'cmn-actions';

    const copyBtn = createCopyButton(text, 'Copy', snapshot ? 'cmn-btn-send' : 'cmn-btn-primary');

    const refineControls = refine ? createRefineControls(refine, ts, snapshot) : null;
    if (refineControls) actions.appendChild(refineControls.menu);
    if (sendContext) {
      actions.appendChild(createWebhookSendControl(sendContext));
    }
    actions.appendChild(copyBtn);
    if (snapshot) actions.appendChild(createReplaceButton(text, snapshot));

    // Visible grip over the native (barely visible) resize handle
    const resizeGrip = document.createElement('div');
    resizeGrip.className = 'cmn-resize-grip';
    el.appendChild(resizeGrip);

    el.appendChild(closeBtn);
    el.appendChild(content);
    if (note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'cmn-note';
      noteEl.textContent = note;
      el.appendChild(noteEl);
    }
    if (refineControls) el.appendChild(refineControls.followUp);
    el.appendChild(actions);
    appendAndClampOverlay(el, pos);
    observeTooltipResize(el);

    // An open drop-up closes on any click outside it: inside the tooltip
    // (text, input, padding) and on the page — where the first click only
    // closes the menu, not the whole tooltip
    el.addEventListener('mousedown', (e) => {
      if (!e.composedPath().some(node => node.classList?.contains('cmn-send-wrap'))) {
        closeActionMenus(el);
      }
    });
    addEscHandler(hideOverlay);
    addOutsideClickHandler(() => {
      if (!closeActionMenus(el)) hideOverlay();
    });
  }

  // Hides every open drop-up in the tooltip; true when one was open
  function closeActionMenus(root) {
    let closed = false;
    for (const menu of root.querySelectorAll('.cmn-send-menu')) {
      if (!menu.hidden) {
        menu.hidden = true;
        closed = true;
      }
    }
    return closed;
  }

  // Ask the background for a run the page itself started (refine, retry):
  // the spinner shows at once, and the clientId lets a dismissal that lands
  // before AI_PROCESSING_START still stop the run (see cancelActiveRun).
  // `snapshot` is the original selection, kept for the result's Replace.
  function requestRun(message, ts, snapshot = null) {
    const clientId = newClientId();
    showLoading(ts);
    pendingClientId = clientId;
    activeSelectionSnapshot = snapshot;
    // Every background path must answer with START; if none comes, the
    // request was lost — show an error instead of spinning forever, and
    // mark the id dismissed so a very late START only cancels the run
    clearStartWatchdog(); // a previous request was superseded
    startWatchdog = setTimeout(() => {
      startWatchdog = null;
      if (pendingClientId !== clientId) return; // dismissed or superseded
      pendingClientId = null;
      markClientIdDismissed(clientId);
      showErrorTooltip('The request did not start — try again', ts);
    }, START_WATCHDOG_MS);
    const fail = () => {
      if (pendingClientId !== clientId) return; // dismissed or superseded
      pendingClientId = null;
      clearStartWatchdog();
      showErrorTooltip('Extension unavailable — try reloading the page', ts);
    };
    try {
      chrome.runtime.sendMessage({ ...message, clientId }).catch(fail);
    } catch {
      fail(); // extension reloaded mid-session
    }
  }

  function newClientId() {
    // randomUUID needs a secure context — plain http pages fall back
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  }

  // Refine controls for a result: a "Refine ▾" drop-up with the presets
  // (left end of the Send/Copy row) and the follow-up input on its own row
  // above. Each sends REFINE_ACTION through requestRun; presets are resolved
  // by key in the background (REFINE_PRESETS in lib/chat.js).
  function createRefineControls({ actionId, conversation, sourceText }, ts, snapshot) {
    const submit = (extra) => requestRun({
      type: 'REFINE_ACTION', actionId, conversation, sourceText, ...extra
    }, ts, snapshot);

    const menuWrap = document.createElement('div');
    menuWrap.className = 'cmn-send-wrap cmn-refine-wrap';
    const menuBtn = document.createElement('button');
    menuBtn.className = 'cmn-btn cmn-btn-send';
    menuBtn.textContent = 'Refine ▾';
    const menu = document.createElement('div');
    menu.className = 'cmn-send-menu cmn-refine-menu';
    menu.hidden = true;
    // Keys of REFINE_PRESETS (lib/chat.js)
    for (const [label, preset] of [
      ['Shorter', 'shorter'], ['Longer', 'longer'], ['Simpler', 'simpler'],
      ['More technical', 'technical'], ['Bullet points', 'bullets']
    ]) {
      const item = document.createElement('button');
      item.className = 'cmn-send-item';
      item.textContent = label;
      item.addEventListener('click', () => {
        menu.hidden = true;
        submit({ preset });
      });
      menu.appendChild(item);
    }
    menuBtn.addEventListener('click', () => toggleActionMenu(menu));
    menuWrap.appendChild(menuBtn);
    menuWrap.appendChild(menu);

    const bar = document.createElement('div');
    bar.className = 'cmn-refine';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cmn-refine-input';
    input.placeholder = 'Follow up…';
    // Keep the page's shortcuts (and the document-level Esc handler) out of
    // typing — Esc is handled here instead
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return; // IME: Enter/Esc belong to the composition
      if (e.key === 'Escape') {
        hideOverlay();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const value = input.value.trim();
        if (value) submit({ instruction: value });
      }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('keypress', (e) => e.stopPropagation());
    bar.appendChild(input);

    return { menu: menuWrap, followUp: bar };
  }

  /**
   * Single-line question input for "Ask about selection…" and "Ask about this
   * page…". Submitting sends RUN_ASK through requestRun; the answer comes back
   * through the normal AI_* messages.
   * @param {{ selectionText: string } | { page: true }} target
   * @param {object} ts  tooltipSettings
   */
  function showAskInput(target, ts) {
    // A keyboard selection (Shift+Arrow) never fires mouseup — refresh the
    // rect from the live selection first. Then store both before focusing the
    // input: focus moves the page selection, and mouseup inside the overlay
    // re-runs captureSelectionRect
    if (target.page) lastSelectionRect = null; // no selection to anchor to
    else captureSelectionRect(document.activeElement);
    const anchorRect = lastSelectionRect;
    const snapshot = target.page ? null : captureInsertionSnapshot();

    ensureShadowHost();
    hideOverlay();

    const pos = getPosition(ts?.position, { width: 360, height: 52 });
    const el = document.createElement('div');
    el.className = 'cmn-overlay cmn-ask';
    applyTooltipStyles(el, ts);

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cmn-ask-input';
    input.placeholder = target.page ? 'Ask about this page…' : 'Ask about the selection…';
    input.setAttribute('aria-label', target.page ? 'Question about this page' : 'Question about the selected text');

    const askBtn = document.createElement('button');
    askBtn.className = 'cmn-btn cmn-btn-primary';
    askBtn.textContent = 'Ask';

    const submit = () => {
      const question = input.value;
      if (!question.trim()) {
        input.focus();
        return;
      }
      // The spinner and the answer open at the selection, not at the input
      lastSelectionRect = anchorRect;
      // Early spinner + clientId, like refine/retry (requestRun hides the input)
      requestRun({ type: 'RUN_ASK', question, ...target }, ts, snapshot);
    };

    // Keys typed here must not reach page shortcuts (closed shadow root:
    // the page would see them as coming from the host element)
    const stopKeys = (e) => e.stopPropagation();
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return; // IME: Enter/Esc belong to the composition
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        hideOverlay();
      }
    });
    input.addEventListener('keyup', stopKeys);
    input.addEventListener('keypress', stopKeys);
    askBtn.addEventListener('click', submit);

    el.appendChild(input);
    el.appendChild(askBtn);
    appendAndClampOverlay(el, pos);
    input.focus();

    addOutsideClickHandler(hideOverlay);
  }

  /**
   * @param {string} message
   * @param {object} ts  tooltipSettings
   * @param {{ retry?: object | null, partialText?: string,
   *   position?: { top: number, left: number } | null, snapshot?: object | null }} [opts]
   *   `partialText` (text streamed before the failure) is shown above the
   *   error with a copy button; `retry` adds a Retry button and keeps the
   *   tooltip open until dismissed.
   */
  function showErrorTooltip(message, ts, opts = {}) {
    const { retry = null, partialText = '', position = null, snapshot = null } = opts;
    ensureShadowHost();
    hideOverlay();

    const pos = position || getPosition(ts?.position);
    const el = document.createElement('div');
    el.className = 'cmn-overlay cmn-tooltip cmn-error';

    el.appendChild(createCloseButton(hideOverlay));

    if (partialText) {
      const partial = document.createElement('div');
      partial.className = 'cmn-partial';
      partial.textContent = partialText;
      el.appendChild(partial);
    }

    const content = document.createElement('div');
    content.className = 'cmn-content';
    content.textContent = message;
    el.appendChild(content);

    if (partialText || retry) {
      const actions = document.createElement('div');
      actions.className = 'cmn-actions';

      if (partialText) {
        actions.appendChild(createCopyButton(partialText, 'Copy partial', 'cmn-btn-send'));
      }

      if (retry) {
        const retryBtn = document.createElement('button');
        retryBtn.className = 'cmn-btn cmn-btn-primary';
        retryBtn.textContent = '↻ Retry';
        // Keep page focus and selection, so an insert-mode retry can still
        // replace the original text
        retryBtn.addEventListener('mousedown', (e) => e.preventDefault());
        retryBtn.addEventListener('click', () => requestRun({ type: 'RETRY_RUN', retry }, ts, snapshot));
        actions.appendChild(retryBtn);
      }

      el.appendChild(actions);
    }

    appendAndClampOverlay(el, pos);

    // Auto-dismiss after 6s — not when a retry is offered
    if (!retry) {
      const dismissTimer = setTimeout(() => hideOverlay(), 6000);
      activeCleanups.push(() => clearTimeout(dismissTimer));
    }

    addEscHandler(hideOverlay);
  }

  // Persist the size after the user drags the native resize handle, so the
  // next tooltip opens at the same size. The initial ResizeObserver callback
  // (and programmatic sizing) is filtered out by comparing against the size
  // at attach time.
  function observeTooltipResize(el) {
    if (typeof ResizeObserver !== 'function') return;
    const initial = el.getBoundingClientRect();
    let saveTimer = null;
    const observer = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (Math.abs(width - initial.width) < 2 && Math.abs(height - initial.height) < 2) return;
      // User is dragging — release the default max-height cap so they can grow
      // past it (the CSS viewport cap still applies).
      el.style.maxHeight = '';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveTooltipSize(width, height), 400);
    });
    observer.observe(el);
    activeCleanups.push(() => {
      observer.disconnect();
      clearTimeout(saveTimer);
    });
  }

  async function saveTooltipSize(width, height) {
    try {
      const data = await chrome.storage.sync.get({ tooltipSettings: {} });
      await chrome.storage.sync.set({
        tooltipSettings: { ...data.tooltipSettings, width, height }
      });
    } catch {
      // Storage unavailable (extension reloaded mid-session) — size just won't persist
    }
  }

  // Send button (single webhook) or "Send ▾" menu (multiple) in the result
  // tooltip. Delivery goes through the background service worker (SEND_WEBHOOK),
  // which holds the webhook URL/headers — the page only sees id + name.
  function createWebhookSendControl({ webhooks, webhookData }) {
    const wrap = document.createElement('div');
    wrap.className = 'cmn-send-wrap';

    const btn = document.createElement('button');
    btn.className = 'cmn-btn cmn-btn-send';
    const multi = webhooks.length > 1;
    const idleLabel = multi ? 'Send ▾' : `Send to ${webhooks[0].name}`;
    btn.textContent = idleLabel;

    async function deliver(webhookId) {
      btn.disabled = true;
      btn.textContent = 'Sending…';
      btn.title = '';
      let response;
      try {
        response = await chrome.runtime.sendMessage({ type: 'SEND_WEBHOOK', webhookId, webhookData });
      } catch {
        response = { ok: false, error: 'Extension unavailable — try reloading the page' };
      }
      if (!btn.isConnected) return;
      if (response?.ok) {
        btn.textContent = multi ? '✓ Sent ▾' : '✓ Sent';
        btn.disabled = !multi; // multi: keep enabled to send to another target
      } else {
        btn.disabled = false;
        btn.textContent = multi ? '⚠ Failed ▾' : '⚠ Failed — retry';
        btn.title = response?.error || 'Webhook delivery failed';
      }
    }

    if (!multi) {
      btn.addEventListener('click', () => deliver(webhooks[0].id));
      wrap.appendChild(btn);
      return wrap;
    }

    const menu = document.createElement('div');
    menu.className = 'cmn-send-menu';
    menu.hidden = true;
    for (const webhook of webhooks) {
      const item = document.createElement('button');
      item.className = 'cmn-send-item';
      item.textContent = webhook.name;
      item.addEventListener('click', () => {
        menu.hidden = true;
        deliver(webhook.id);
      });
      menu.appendChild(item);
    }
    btn.addEventListener('click', () => toggleActionMenu(menu));
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  // Drop-up menus in the actions row (Refine, Send) — opening one closes the
  // other, so they never overlap
  function toggleActionMenu(menu) {
    const opening = menu.hidden;
    const row = menu.closest('.cmn-actions');
    if (opening && row) {
      for (const other of row.querySelectorAll('.cmn-send-menu')) other.hidden = true;
    }
    menu.hidden = !opening;
    if (!opening) return;
    // Fixed to the viewport: a short tooltip would cut an absolute menu off.
    // Above the button, or below it when there is no room above
    const anchor = menu.parentElement.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const above = anchor.top - height - 4;
    const left = menu.classList.contains('cmn-refine-menu') ? anchor.left : anchor.right - width;
    menu.style.top = `${above >= 8 ? above : anchor.bottom + 4}px`;
    menu.style.left = `${Math.max(8, left)}px`;
  }

  // ── Floating selection button ──
  // Lives outside the .cmn-overlay lifecycle: hideOverlay() must not remove it,
  // and it keeps its own cleanup list. Present only on pages matched by the
  // dynamically registered content script (per-domain opt-in / allSites).

  const FLOATING_MIN_SELECTION = 3;
  let floatingSettings = null;   // sanitized floatingButtonSettings + actionName
  let floatingEl = null;
  let floatingTimer = null;
  let floatingCleanups = [];
  let floatingSelectionText = '';
  let floatingMouseDown = false;

  function floatingActive() {
    return !!(floatingSettings && floatingSettings.actionId
      && (floatingSettings.allSites
        || (floatingSettings.domains || []).includes(location.hostname.toLowerCase())));
  }

  async function loadFloatingSettings() {
    try {
      const data = await chrome.storage.sync.get({ floatingButtonSettings: null, actions: [] });
      const fb = data.floatingButtonSettings;
      if (fb && typeof fb === 'object') {
        const action = (data.actions || []).find(a => a.id === fb.actionId);
        floatingSettings = { ...fb, actionName: action?.name || '' };
      } else {
        floatingSettings = null;
      }
    } catch {
      floatingSettings = null; // extension reloaded mid-session
    }
    if (!floatingActive()) hideFloatingButton();
  }

  loadFloatingSettings();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && (changes.floatingButtonSettings || changes.actions)) {
        loadFloatingSettings();
      }
    });
  } catch { /* storage API unavailable */ }

  // Valid target: real page selection of enough text, outside editable contexts
  function getFloatingSelectionText() {
    if (isTextControl(document.activeElement)) return '';
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return '';
    if (getEditableAncestor(sel.anchorNode) || getEditableAncestor(sel.focusNode)) return '';
    const text = sel.toString();
    return text.trim().length >= FLOATING_MIN_SELECTION ? text : '';
  }

  function scheduleFloatingButton() {
    if (!floatingActive()) return;
    clearTimeout(floatingTimer);
    hideFloatingButton();
    // Cheap check only (runs on every selectionchange while dragging);
    // showFloatingButton validates the selection
    if (window.getSelection()?.isCollapsed !== false) return;
    const delay = Number.isFinite(floatingSettings.delayMs) ? floatingSettings.delayMs : 800;
    floatingTimer = setTimeout(showFloatingButton, Math.max(delay, 50));
  }

  document.addEventListener('selectionchange', scheduleFloatingButton);
  document.addEventListener('mousedown', () => { floatingMouseDown = true; });
  document.addEventListener('mouseup', () => {
    floatingMouseDown = false;
    scheduleFloatingButton();
  });

  // Anchor below the end of the selection (where the mouse was released)
  function getFloatingPosition() {
    let rect = null;
    try {
      const sel = window.getSelection();
      const range = sel.getRangeAt(sel.rangeCount - 1).cloneRange();
      range.collapse(false);
      rect = range.getClientRects()[0] || range.getBoundingClientRect();
    } catch { /* fall back to the last captured rect */ }
    if (!rect || (rect.top === 0 && rect.left === 0 && rect.width === 0 && rect.height === 0)) {
      rect = lastSelectionRect;
    }
    if (!rect) return { top: 100, left: 100 };
    return { top: rect.bottom + 8, left: rect.left };
  }

  function showFloatingButton() {
    if (floatingMouseDown) return; // still dragging — mouseup reschedules
    // An active overlay (spinner or result/error tooltip) owns the screen —
    // don't stack the button on top of it. Closing the tooltip re-arms via
    // the mouseup listener, so the button can still come back afterwards.
    if (shadowRoot?.querySelector('.cmn-overlay')) return;
    const text = getFloatingSelectionText();
    if (!text || !floatingActive()) return;

    ensureShadowHost();
    hideFloatingButton();
    floatingSelectionText = text;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cmn-float-btn';
    btn.title = floatingSettings.actionName || 'Run ContextHelper action';

    const emoji = document.createElement('span');
    emoji.className = 'cmn-float-emoji';
    emoji.textContent = floatingSettings.emoji || '✨';

    const label = document.createElement('span');
    label.className = 'cmn-float-label';
    label.textContent = floatingSettings.actionName;

    // Custom background (inline style also disables the CSS hover lightening);
    // auto-contrast keeps the label readable on dark colors.
    const bgColor = floatingSettings.bgColor;
    if (/^#[0-9a-fA-F]{6}$/.test(bgColor || '') && bgColor.toLowerCase() !== '#ffffff') {
      btn.style.background = bgColor;
      const r = parseInt(bgColor.slice(1, 3), 16);
      const g = parseInt(bgColor.slice(3, 5), 16);
      const b = parseInt(bgColor.slice(5, 7), 16);
      if (0.299 * r + 0.587 * g + 0.114 * b < 128) {
        label.style.color = '#f9fafb';
        btn.style.borderColor = 'rgba(255, 255, 255, 0.3)';
      }
    }

    btn.appendChild(emoji);
    btn.appendChild(label);

    // Keep the selection alive and don't let the outside-mousedown hider fire;
    // mouseup must not bubble either — the document mouseup handler would
    // reschedule (and remove) the button before its click event fires.
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('mouseup', (e) => e.stopPropagation());
    btn.addEventListener('click', onFloatingClick);

    floatingEl = btn;
    appendAndClampOverlay(btn, getFloatingPosition());

    const escHandler = (e) => {
      if (e.key === 'Escape') hideFloatingButton();
    };
    document.addEventListener('keydown', escHandler);
    floatingCleanups.push(() => document.removeEventListener('keydown', escHandler));

    const scrollHandler = () => hideFloatingButton();
    window.addEventListener('scroll', scrollHandler, { capture: true, passive: true });
    floatingCleanups.push(() => window.removeEventListener('scroll', scrollHandler, { capture: true }));

    const outsideHandler = (e) => {
      if (!overlayHost.contains(e.target)) hideFloatingButton();
    };
    document.addEventListener('mousedown', outsideHandler);
    floatingCleanups.push(() => document.removeEventListener('mousedown', outsideHandler));
  }

  function hideFloatingButton() {
    clearTimeout(floatingTimer);
    floatingTimer = null;
    for (const cleanup of floatingCleanups) {
      try { cleanup(); } catch { /* keep cleaning up the rest */ }
    }
    floatingCleanups = [];
    if (floatingEl) {
      floatingEl.remove();
      floatingEl = null;
    }
  }

  function onFloatingClick() {
    const text = getFloatingSelectionText() || floatingSelectionText;
    const actionId = floatingSettings?.actionId;
    hideFloatingButton();
    if (!text || !actionId) return;
    captureSelectionRect(); // spinner/result tooltip anchor
    try {
      chrome.runtime.sendMessage({
        type: 'RUN_ACTION',
        actionId,
        selectionText: text,
        editable: false // editable contexts never show the button
      });
    } catch { /* extension reloaded mid-session */ }
  }

  function isWritableTextControl(el) {
    if (!el) return false;
    if (el.disabled || el.readOnly) return false;

    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      return ['text', 'search', 'email', 'url', 'tel', 'password'].includes(el.type);
    }
    return false;
  }

  function getEditableAncestor(node) {
    let el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    while (el) {
      if (el.isContentEditable) return el;
      el = el.parentElement;
    }
    return null;
  }

  function captureInsertionSnapshot() {
    const activeEl = document.activeElement;

    if (isWritableTextControl(activeEl)) {
      const start = activeEl.selectionStart;
      const end = activeEl.selectionEnd;
      if (start != null && end != null && end > start) {
        return {
          kind: 'text-control',
          element: activeEl,
          start,
          end,
          text: activeEl.value.substring(start, end)
        };
      }
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;

    const range = sel.getRangeAt(0).cloneRange();
    const text = sel.toString();
    const editableRoot = getEditableAncestor(range.commonAncestorContainer);
    return {
      kind: editableRoot ? 'contenteditable' : 'dom',
      range,
      rangeText: editableRoot && range.toString(), // sel.toString() adds line breaks between blocks
      editableRoot,
      text
    };
  }

  function snapshotStillSelected(snapshot) {
    if (!snapshot) return false;

    if (snapshot.kind === 'text-control') {
      const el = snapshot.element;
      return document.activeElement === el
        && el.isConnected
        && el.selectionStart === snapshot.start
        && el.selectionEnd === snapshot.end
        && el.value.substring(snapshot.start, snapshot.end) === snapshot.text;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || sel.toString() !== snapshot.text) return false;
    const range = sel.getRangeAt(0);
    try {
      const sameRange = range.compareBoundaryPoints(Range.START_TO_START, snapshot.range) === 0
        && range.compareBoundaryPoints(Range.END_TO_END, snapshot.range) === 0;
      if (!sameRange) return false;
    } catch {
      return false;
    }

    if (snapshot.kind === 'contenteditable') {
      return getEditableAncestor(range.commonAncestorContainer) === snapshot.editableRoot;
    }

    return true;
  }

  // The active snapshot when the result may replace it: an editable selection
  // holding the text the run worked on. The run may come from an iframe while
  // the top frame still has an older selection; whitespace is ignored because
  // the context menu's selectionText normalizes it.
  function replaceableSnapshot(sourceText) {
    const snapshot = activeSelectionSnapshot;
    if (!snapshot || snapshot.kind === 'dom') return null;
    const bare = (text) => String(text ?? '').replace(/\s+/g, '');
    return bare(snapshot.text) === bare(sourceText) ? snapshot : null;
  }

  // Select the snapshot's text again (the focus may have moved to the tooltip
  // or elsewhere on the page). Does nothing when that text has changed or is
  // gone; replaceSelectedText then refuses to write.
  function restoreSelection(snapshot) {
    if (snapshot.kind === 'text-control') {
      const { element, start, end, text } = snapshot;
      if (!element.isConnected || element.value.substring(start, end) !== text) return;
      element.focus({ preventScroll: true });
      element.setSelectionRange(start, end);
    } else {
      // The range is live: it follows edits around the text and collapses
      // when the editor re-renders it
      if (!snapshot.editableRoot.isConnected || snapshot.range.toString() !== snapshot.rangeText) return;
      let editingHost = snapshot.editableRoot;
      while (editingHost.parentElement?.isContentEditable) editingHost = editingHost.parentElement;
      editingHost.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(snapshot.range.cloneRange());
    }
  }

  // Writes the previewed result over the original selection
  function createReplaceButton(text, snapshot) {
    const btn = document.createElement('button');
    btn.className = 'cmn-btn cmn-btn-primary';
    btn.textContent = 'Replace';
    btn.title = 'Replace the original text (undo with Ctrl+Z)';
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // keep the page's focus and selection
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      if (!snapshotStillSelected(snapshot)) {
        restoreSelection(snapshot);
        // Rich editors sync their own selection from async focus/selectionchange events
        await new Promise(resolve => setTimeout(resolve, 50));
        if (!btn.isConnected) return; // closed meanwhile
      }
      if (replaceSelectedText(text, snapshot)) {
        hideOverlay();
      } else {
        btn.textContent = 'Text changed';
        btn.title = 'The original text is no longer there. Use Copy instead';
      }
    });
    return btn;
  }

  function replaceSelectedText(newText, snapshot) {
    if (!snapshotStillSelected(snapshot)) return false;
    const activeEl = document.activeElement;

    // textarea / input (only writable controls)
    if (snapshot.kind === 'text-control' && isWritableTextControl(activeEl)) {
      const start = snapshot.start;
      const end = snapshot.end;
      if (start == null || end == null) return false;
      // Replace only an explicit selection; avoid writing into unrelated focused inputs.
      if (end <= start) return false;
      // Keeps the browser's undo history (Ctrl+Z); the setter below wipes it
      if (document.execCommand('insertText', false, newText)) return true;
      const before = activeEl.value.substring(0, start);
      const after = activeEl.value.substring(end);

      // Use native setter to bypass React's synthetic event system
      const proto = activeEl.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      nativeSetter.call(activeEl, before + newText + after);

      // Dispatch InputEvent so frameworks detect the change
      activeEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      activeEl.dispatchEvent(new Event('change', { bubbles: true }));

      const newPos = start + newText.length;
      activeEl.setSelectionRange(newPos, newPos);
      return true;
    }

    // contenteditable — execCommand preserves undo stack
    if (snapshot.kind === 'contenteditable') {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        if (sel.isCollapsed) return false;
        if (document.execCommand('insertText', false, newText)) {
          return true;
        }
        // Fallback: Selection API
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(document.createTextNode(newText));
        sel.collapseToEnd();
        return true;
      }
      return false;
    }

    // Not in an editable element
    return false;
  }

  // Replace selected text directly in the DOM (works on readonly page content)
  function forceReplaceInDOM(newText, snapshot) {
    if (snapshot?.kind !== 'dom' || !snapshotStillSelected(snapshot)) return false;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;

    try {
      const range = sel.getRangeAt(0);
      if (range.startContainer !== range.endContainer || range.startContainer.nodeType !== Node.TEXT_NODE) {
        return false;
      }
      range.deleteContents();
      range.insertNode(document.createTextNode(newText));
      sel.collapseToEnd();
      return true;
    } catch {
      return false;
    }
  }

  // ── Lightweight Markdown Parser (DOM-based, XSS-safe) ──

  const INLINE_TOKEN_RE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^\s*][^*]*\*)/;

  const LIST_ITEM_RE = { ul: /^[-*]\s+/, ol: /^\d+\.\s+/ };

  function parseInline(text) {
    const frag = document.createDocumentFragment();
    const parts = text.split(INLINE_TOKEN_RE);

    for (const part of parts) {
      if (!part) continue;

      if (part.startsWith('`') && part.endsWith('`')) {
        const code = document.createElement('code');
        code.textContent = part.slice(1, -1);
        frag.appendChild(code);
      } else if (part.startsWith('**') && part.endsWith('**')) {
        const strong = document.createElement('strong');
        // Allow nested italic inside bold
        strong.appendChild(parseInline(part.slice(2, -2)));
        frag.appendChild(strong);
      } else if (part.startsWith('*') && part.endsWith('*')) {
        const em = document.createElement('em');
        em.textContent = part.slice(1, -1);
        frag.appendChild(em);
      } else {
        frag.appendChild(document.createTextNode(part));
      }
    }
    return frag;
  }

  function parseMarkdown(text) {
    const frag = document.createDocumentFragment();
    const lines = text.split('\n');
    let i = 0;

    let paragraphBuf = [];

    function flushParagraph() {
      if (!paragraphBuf.length) return;
      const p = document.createElement('p');
      p.appendChild(parseInline(paragraphBuf.join('\n')));
      frag.appendChild(p);
      paragraphBuf = [];
    }

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      if (line.startsWith('```')) {
        flushParagraph();
        const codeBuf = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          codeBuf.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++; // skip closing fence
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeBuf.join('\n');
        pre.appendChild(code);
        frag.appendChild(pre);
        continue;
      }

      // Heading
      const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        flushParagraph();
        const level = headingMatch[1].length;
        const heading = document.createElement(`h${level}`);
        heading.appendChild(parseInline(headingMatch[2]));
        frag.appendChild(heading);
        i++;
        continue;
      }

      // List: consecutive items of one kind
      const listTag = Object.keys(LIST_ITEM_RE).find(tag => LIST_ITEM_RE[tag].test(line));
      if (listTag) {
        flushParagraph();
        const list = document.createElement(listTag);
        for (; i < lines.length && LIST_ITEM_RE[listTag].test(lines[i]); i++) {
          const li = document.createElement('li');
          li.appendChild(parseInline(lines[i].replace(LIST_ITEM_RE[listTag], '')));
          list.appendChild(li);
        }
        frag.appendChild(list);
        continue;
      }

      // Empty line — paragraph break
      if (line.trim() === '') {
        flushParagraph();
        i++;
        continue;
      }

      // Regular text — accumulate for paragraph
      paragraphBuf.push(line);
      i++;
    }

    flushParagraph();
    return frag;
  }

  function getShadowStyles() {
    return `
      :host {
        all: initial;
      }

      /* Author display rules on a class would otherwise beat the UA [hidden] rule */
      [hidden] {
        display: none !important;
      }

      .cmn-overlay {
        position: fixed;
        pointer-events: auto;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 14px;
        line-height: 1.5;
        color: #1f2937;
        z-index: 2147483647;
      }

      .cmn-loading {
        display: flex;
        align-items: center;
        gap: 8px;
        background: #fff;
        border: 1px solid #e5e7eb;
        border-radius: 8px;
        padding: 8px 14px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      }

      .cmn-spinner {
        width: 16px;
        height: 16px;
        border: 2px solid #e5e7eb;
        border-top-color: #f97316;
        border-radius: 50%;
        animation: cmn-spin 0.6s linear infinite;
      }

      @keyframes cmn-spin {
        to { transform: rotate(360deg); }
      }

      .cmn-tooltip {
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        background: #fff;
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        padding: 14px;
        max-width: min(420px, calc(100vw - 16px));
        max-height: min(400px, calc(100vh - 16px));
        min-width: 200px;
        box-shadow: 0 4px 16px rgba(0,0,0,0.18);
      }

      /* Result tooltip: native resize handle; size limited only by the viewport
         (default size comes from inline styles set in showResultTooltip) */
      .cmn-resizable {
        resize: both;
        overflow: hidden;
        min-height: 120px;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
      }

      /* Decorative grip on top of the native resize handle — currentColor
         follows the configured font color, so it stays visible on dark and
         light tooltip backgrounds. pointer-events: none keeps the native
         handle underneath draggable. */
      .cmn-resize-grip {
        position: absolute;
        right: 4px;
        bottom: 4px;
        width: 12px;
        height: 12px;
        pointer-events: none;
        opacity: 0.45;
        clip-path: polygon(100% 0, 100% 100%, 0 100%);
        background: repeating-linear-gradient(135deg, currentColor 0 1.5px, transparent 1.5px 4.5px);
      }

      .cmn-resizable:hover .cmn-resize-grip {
        opacity: 0.85;
      }

      .cmn-tooltip.cmn-error {
        border-color: #fca5a5;
        background: #fef2f2;
      }

      .cmn-tooltip.cmn-error .cmn-content {
        color: #991b1b;
        white-space: pre-wrap;
      }

      /* Streaming answer: same size limits as the result tooltip it turns
         into (inline width/max-height from tooltipBox), plain text while it
         arrives, with a blinking caret */
      .cmn-streaming {
        min-height: 120px;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
      }

      /* Two classes: must beat the later .cmn-content white-space: normal */
      .cmn-content.cmn-stream-content {
        white-space: pre-wrap;
        margin-bottom: 0;
      }

      .cmn-caret {
        display: inline-block;
        width: 0.5em;
        height: 1em;
        margin-left: 1px;
        vertical-align: text-bottom;
        background: currentColor;
        opacity: 0.6;
        animation: cmn-blink 1s steps(1) infinite;
      }

      @keyframes cmn-blink {
        50% { opacity: 0; }
      }

      /* Each streamed chunk fades in (renderStreamDelta) */
      .cmn-fade {
        animation: cmn-fade-in 300ms ease-out both;
      }

      @keyframes cmn-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }

      /* Text streamed before an error, shown above the error message */
      .cmn-partial {
        flex: 0 1 auto;
        min-height: 0;
        max-height: 200px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
        color: #6b7280;
        margin-bottom: 8px;
        padding: 0 24px 8px 0;
        border-bottom: 1px solid #fecaca;
      }

      .cmn-content {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        white-space: normal;
        word-break: break-word;
        margin-bottom: 10px;
        padding-right: 24px;
      }

      .cmn-content p {
        margin: 0 0 0.5em 0;
      }

      .cmn-content p:last-child {
        margin-bottom: 0;
      }

      .cmn-content h1,
      .cmn-content h2,
      .cmn-content h3 {
        margin: 0.6em 0 0.3em 0;
        line-height: 1.3;
        font-weight: 600;
      }

      .cmn-content h1 { font-size: 1.3em; }
      .cmn-content h2 { font-size: 1.15em; }
      .cmn-content h3 { font-size: 1.05em; }

      .cmn-content :first-child {
        margin-top: 0;
      }

      .cmn-content code {
        background: rgba(0, 0, 0, 0.06);
        padding: 1px 4px;
        border-radius: 3px;
        font-family: 'Consolas', 'Liberation Mono', monospace;
        font-size: 0.9em;
      }

      .cmn-content pre {
        background: #1e1e2e;
        color: #cdd6f4;
        padding: 10px 12px;
        border-radius: 6px;
        overflow-x: auto;
        margin: 0.5em 0;
        white-space: pre;
      }

      .cmn-content pre code {
        background: none;
        padding: 0;
        font-size: 0.85em;
        color: inherit;
      }

      .cmn-content ul,
      .cmn-content ol {
        margin: 0.4em 0;
        padding-left: 1.5em;
      }

      .cmn-content li {
        margin: 0.15em 0;
      }

      .cmn-content strong { font-weight: 600; }
      .cmn-content em { font-style: italic; }

      .cmn-actions {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
        flex-shrink: 0;
      }

      .cmn-btn {
        border: none;
        border-radius: 6px;
        padding: 5px 12px;
        cursor: pointer;
        font-size: 13px;
        font-family: inherit;
        transition: background-color 0.15s;
      }

      .cmn-btn-primary {
        background: #f97316;
        color: #fff;
      }

      .cmn-btn-primary:disabled {
        cursor: default;
        opacity: 0.6;
      }

      .cmn-note {
        flex-shrink: 0;
        margin: 6px 0;
        font-size: 12px;
        opacity: 0.7;
      }

      .cmn-btn-primary:hover {
        background: #ea580c;
      }

      .cmn-btn-close {
        position: absolute;
        top: 8px;
        right: 8px;
        background: transparent;
        color: #9ca3af;
        font-size: 16px;
        padding: 2px 6px;
        line-height: 1;
      }

      .cmn-btn-close:hover {
        color: inherit;
      }

      /* In the spinner pill the close button sits in the flex row */
      .cmn-btn-close.cmn-loading-close {
        position: static;
        margin-left: 2px;
        font-size: 13px;
      }

      .cmn-send-wrap {
        position: relative;
      }

      /* Buttons and menus are tinted from the tooltip's own text and background
         colors, so they fit any configured pair */
      .cmn-btn-send {
        background: color-mix(in srgb, currentColor 7%, transparent);
        color: inherit;
        border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
      }

      .cmn-btn-send:hover:not(:disabled) {
        background: color-mix(in srgb, currentColor 14%, transparent);
      }

      .cmn-btn-send:disabled {
        cursor: default;
        opacity: 0.7;
      }

      .cmn-send-menu {
        position: fixed; /* placed by toggleActionMenu */
        z-index: 1;
        display: flex;
        flex-direction: column;
        min-width: 140px;
        max-height: 200px;
        overflow-y: auto;
        background: color-mix(in srgb, currentColor 6%, var(--cmn-bg, #fff));
        border: 1px solid color-mix(in srgb, currentColor 18%, var(--cmn-bg, #fff));
        border-radius: 6px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      }

      /* Follow-up input row above the actions. Fixed height, so only
         .cmn-content shrinks and scrolls. */
      .cmn-refine {
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        margin-bottom: 8px;
      }

      /* "Refine ▾" sits at the left end of the actions row; Send/Copy stay right */
      .cmn-refine-wrap {
        margin-right: auto;
      }

      .cmn-refine-input {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        padding: 4px 8px;
        border: 1px solid rgba(127, 127, 127, 0.45);
        border-radius: 6px;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 12px;
        outline: none;
      }

      .cmn-refine-input:focus {
        border-color: #f97316;
      }

      .cmn-refine-input::placeholder {
        color: inherit;
        opacity: 0.55;
      }

      /* Content keeps a few lines even at the smallest stored size
         (min-height beats the inline max-height from tooltipBox) */
      .cmn-resizable:has(.cmn-refine) {
        min-height: 170px;
      }

      .cmn-send-item {
        border: none;
        background: transparent;
        padding: 6px 12px;
        text-align: left;
        cursor: pointer;
        font-size: 13px;
        font-family: inherit;
        color: inherit;
        white-space: nowrap;
      }

      .cmn-send-item:hover {
        background: color-mix(in srgb, currentColor 12%, transparent);
      }

      /* Floating selection button — outside the .cmn-overlay lifecycle */
      .cmn-float-btn {
        position: fixed;
        display: inline-flex;
        align-items: center;
        pointer-events: auto;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        line-height: 1;
        background: #fff;
        border: 1px solid #e5e7eb;
        border-radius: 999px;
        padding: 6px 9px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        cursor: pointer;
        animation: cmn-float-in 0.15s ease-out;
      }

      .cmn-float-btn:hover {
        background: #f9fafb;
        border-color: #d1d5db;
      }

      @keyframes cmn-float-in {
        from { opacity: 0; transform: scale(0.85); }
        to { opacity: 1; transform: scale(1); }
      }

      .cmn-float-emoji {
        font-size: 15px;
      }

      /* Collapsed by default; hover expands the pill with the action name */
      .cmn-float-label {
        max-width: 0;
        opacity: 0;
        overflow: hidden;
        white-space: nowrap;
        color: #374151;
        font-size: 13px;
        transition: max-width 0.15s ease, opacity 0.15s ease, margin-left 0.15s ease;
      }

      .cmn-ask {
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        width: min(360px, calc(100vw - 16px));
        background: #fff;
        border: 1px solid #e5e7eb;
        border-radius: 10px;
        padding: 8px;
        box-shadow: 0 4px 16px rgba(0,0,0,0.18);
      }

      .cmn-ask-input {
        flex: 1;
        min-width: 0;
        box-sizing: border-box;
        border: 1px solid #d1d5db;
        border-radius: 6px;
        padding: 5px 8px;
        font: inherit;
        color: inherit;
        background: transparent;
        outline: none;
      }

      .cmn-ask-input:focus {
        border-color: #f97316;
      }

      .cmn-float-btn:hover .cmn-float-label {
        max-width: 180px;
        opacity: 1;
        margin-left: 6px;
      }
    `;
  }

  window.__contexthelper_loaded = true;
})();
