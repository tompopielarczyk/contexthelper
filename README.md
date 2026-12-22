<div align="center">
  <img src="icons/icon128.png" width="96" alt="ContextHelper logo">

  # ContextHelper

  **AI actions on selected text — with your own API keys.**

  [![Chrome Web Store](https://img.shields.io/chrome-web-store/v/mneooipcabjdchjkcokpinhipbpdlfdg?label=Chrome%20Web%20Store&color=4285F4)](https://chromewebstore.google.com/detail/contexthelper/mneooipcabjdchjkcokpinhipbpdlfdg)
  [![Users](https://img.shields.io/chrome-web-store/users/mneooipcabjdchjkcokpinhipbpdlfdg?color=4285F4)](https://chromewebstore.google.com/detail/contexthelper/mneooipcabjdchjkcokpinhipbpdlfdg)
  [![Rating](https://img.shields.io/chrome-web-store/rating/mneooipcabjdchjkcokpinhipbpdlfdg?color=4285F4)](https://chromewebstore.google.com/detail/contexthelper/mneooipcabjdchjkcokpinhipbpdlfdg/reviews)
  ![Manifest V3](https://img.shields.io/badge/Manifest-V3-green)
  [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

  Select text on any page → translate, summarize, rewrite, or run any custom prompt.
  No middleman server, no account, no tracking.
</div>

---

## Features

- **Bring your own key** — works directly with Anthropic (Claude), OpenAI (GPT), Google Gemini, OpenRouter (300+ models incl. open-source), and DeepL
- **Local models** — any OpenAI-compatible endpoint (Ollama, LM Studio, vLLM), API key optional
- **Custom actions** — define any prompt with a `{{text}}` placeholder, tick **Page context** to send the surrounding paragraphs, page title and URL as background; optional `{{pageTitle}}` and `{{pageUrl}}` placeholders; reorder, assign models per action
- **Streaming results** — answers appear as they are generated; failed requests offer **Retry**
- **Refine in place** — Shorter, Longer, Simpler, More technical, Bullet points or a free-text follow-up, right in the result tooltip
- **Ask about selection** — type an ad-hoc question about the selected text (menu item or a keyboard shortcut you assign)
- **Ask about this page / Summarize page** (as text or bullet points) — right-click with nothing selected; sends the page's main text (first 60,000 characters) to your provider
- **Reopen last result** — closed the tooltip too early? Bring the last answer back, follow-ups included (kept in the page's memory only, gone when you leave the page)
- **Three ways to trigger:**
  - right-click → **ContextHelper** menu
  - keyboard shortcuts (4 configurable slots)
  - optional floating button next to your selection — opt-in per site
- **Side panel for pasted text** — click the toolbar icon, paste text from Google Docs, a PDF or another app, and run your actions or ask a question about it
- **Results your way** — preview the answer in a resizable tooltip, then **Replace** or **Copy**; or let an action write straight into the field. Ctrl+Z brings the original back
- **Webhooks** — send any result to n8n / Make / Zapier / Notion with a fully customizable JSON payload template, one click from the tooltip
- **Live model lists** — model pickers load current models from each provider's API, with offline fallback
- **Reasoning effort** — per model config (Default / Low / Medium / High); Low answers faster and cheaper on reasoning models
- **Dark mode** — follows your system, or force light/dark

## Screenshots

Select text, run an action, get the result in a tooltip — with one-click webhook delivery:

![Result tooltip with AI answer and webhook send button](docs/screenshots/result-tooltip.png)

| Floating button on selection | Custom actions with shortcuts |
|---|---|
| ![Floating selection button](docs/screenshots/floating-button.png) | ![Actions tab in options](docs/screenshots/options-actions.png) |

| Model configs (bring your own key) | Webhook payload templates |
|---|---|
| ![Models tab in options](docs/screenshots/options-models.png) | ![Webhooks tab in options](docs/screenshots/options-webhooks.png) |

| Tooltip appearance with live preview | |
|---|---|
| ![Appearance tab in options](docs/screenshots/options-appearance.png) | |

## Privacy

- Selected text goes **directly from your browser to the provider you chose** — nowhere else
- Page context (surrounding text, URL, title) is sent only for actions with **Page context** ticked (on by default for the translation and Explain actions) or whose template uses `{{pageTitle}}` / `{{pageUrl}}`
- API keys are stored locally (`chrome.storage.local`), never synced, never transmitted except to the provider's official API
- **Export / Import** (the ⇅ icon in the options page header) moves all settings to another browser as a JSON file; it contains your API keys in plain text, so delete it afterwards
- No analytics, no telemetry
- Site access is **opt-in per domain** — the extension does not request access to all websites

Full policy: [PRIVACY.md](PRIVACY.md)

## Installation

**Chrome Web Store:** [Install ContextHelper](https://chromewebstore.google.com/detail/contexthelper/mneooipcabjdchjkcokpinhipbpdlfdg)

**From source:**

1. Clone this repository
2. Open `chrome://extensions/`
3. Enable **Developer mode**
4. Click **Load unpacked** and select the repository folder

No build step — plain JavaScript, zero dependencies.

## Getting started

1. Open the extension options (it opens automatically on first install)
2. **Models** tab → add a model config: pick a provider, model, and paste your API key (the **Test** button verifies it)
3. **Actions** tab → assign the model config to the built-in actions, or create your own
4. Select text on any page → right-click → **ContextHelper** → pick an action

### Keyboard shortcuts

Assign an action to one of 4 slots in the options; change the key combos at `chrome://extensions/shortcuts` (defaults: `Ctrl+Shift+1..4`).

### Side panel

Click the ContextHelper icon on the toolbar, paste the text (`Ctrl+V`) and pick an action or ask a question. Use it where the extension cannot read a selection: Google Docs, PDFs, embedded frames, other apps. The page title, URL and surrounding text are not sent from the panel.

### Floating button

Right-click on a page → **ContextHelper** → *Floating button: enable on this domain*. The permission is requested for that single domain only. Configure the pinned action, emoji, color, and delay in the options — or enable it for all sites if you prefer.

### Webhooks

**Webhooks** tab → add a URL and a JSON payload template with placeholders like `{{result}}`, `{{sourceText}}`, `{{pageUrl}}`. Every result tooltip then offers a send button. HTTPS is required (plain HTTP is allowed only for localhost).

## Architecture

Chrome Manifest V3, vanilla JS, no bundler, no dependencies.

```
background.js   service worker — context menu, shortcuts, AI calls
content.js      page overlay — tooltip, spinner, floating button (Shadow DOM)
options.*       settings page
panel.*         side panel — actions on pasted text
lib/            API clients, storage, webhook delivery
```

Run the tests with:

```
npm test
```

## License

[MIT](LICENSE)
