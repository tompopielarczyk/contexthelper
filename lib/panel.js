// Pure request building for the side panel (no chrome.* or DOM here — unit
// tested under node).

import {
  resolveRun, sanitizeConversation, resolveRefineInstruction, buildRefineMessages, buildAskPrompt
} from './chat.js';
import { buildActionPrompt } from './prompt.js';

/**
 * The model config and callAI input of one panel run. Throws a readable
 * error for config problems a retry cannot fix.
 * @param {object} settings  result of getSettings()
 * @param {{ actionId: string, text: string, question?: string,
 *   conversation?: Array<{ role: string, content: string }>, instruction?: string }} spec
 *   `question` for ASK_ACTION_ID; `conversation` + `instruction` for a follow-up
 */
export function buildPanelRequest(settings, { actionId, text, question, conversation, instruction }) {
  const { action, config } = resolveRun(settings, actionId);

  if (config.provider === 'deepl') {
    if (conversation) throw new Error('Refine is not available for DeepL');
    if (!action.targetLang) throw new Error('No target language set for this action. Please configure it in settings.');
    return { config, prompt: text, targetLang: action.targetLang };
  }

  let messages;
  if (conversation) {
    const clean = sanitizeConversation(conversation);
    if (!clean) throw new Error('This result can no longer be refined');
    messages = buildRefineMessages(clean, resolveRefineInstruction({ instruction }));
  } else {
    // No page vars: the pasted text does not come from the active tab
    const content = action ? buildActionPrompt(action.template, text) : buildAskPrompt(question, text);
    messages = [{ role: 'user', content }];
  }
  return { config, messages, systemPrompt: settings.systemPrompt };
}
