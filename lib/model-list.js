// Pure helpers for the model lists on the options page

/**
 * Should the model field warn that `value` is not a known model?
 * Only a list the provider returned for this key (`'live'` this session, or
 * `'cache'` from an earlier fetch) can tell — the built-in fallback is short
 * and dated, so it never warns. A model the Test button just confirmed
 * (`verified`) never warns either.
 * @param {string} value
 * @param {string[]} ids
 * @param {'builtin' | 'cache' | 'live'} listSource
 * @param {boolean} verified
 * @returns {boolean}
 */
export function shouldWarnUnknownModel(value, ids, listSource, verified) {
  const id = String(value ?? '').trim();
  if (!id || verified) return false;
  if (listSource !== 'live' && listSource !== 'cache') return false;
  if (!Array.isArray(ids) || ids.length === 0) return false;
  return !ids.includes(id);
}

/**
 * Key of a model list in the `modelListCache`: `<provider>:<fingerprint>`
 * (each API key may see different models), the bare `openrouter` (public
 * list) and `custom:<baseUrl>` for a keyless endpoint or
 * `custom:<baseUrl>:<fingerprint>` with a key (`baseUrl` already normalized).
 * Returns null when there is nothing to cache (DeepL, missing fingerprint or base URL).
 * @param {string} provider
 * @param {string} fingerprint
 * @param {string} [baseUrl]
 * @returns {string | null}
 */
export function modelCacheKey(provider, fingerprint, baseUrl) {
  if (provider === 'deepl') return null;
  if (provider === 'openrouter') return 'openrouter';
  if (provider === 'custom') {
    if (!baseUrl) return null;
    return fingerprint ? `custom:${baseUrl}:${fingerprint}` : `custom:${baseUrl}`;
  }
  return fingerprint ? `${provider}:${fingerprint}` : null;
}

/**
 * Share one running load per key between callers (several model cards on one
 * API key). `force` and a null key always start a new load; a forced one is
 * what later callers join. Finished loads, failed ones included, are dropped.
 * @returns {(key: string | null, force: boolean, run: () => Promise<any>) => Promise<any>}
 */
export function shareInFlight() {
  const running = new Map();
  return (key, force, run) => {
    if (key && !force && running.has(key)) return running.get(key);
    const load = run().finally(() => {
      if (running.get(key) === load) running.delete(key);
    });
    if (key) running.set(key, load);
    return load;
  };
}

/**
 * Short, non-reversible tag of an API key: the first 12 hex characters of
 * its SHA-256 — the cache never stores the key itself.
 * @param {string} apiKey
 * @returns {Promise<string>}
 */
export async function keyFingerprint(apiKey) {
  const bytes = new TextEncoder().encode(String(apiKey ?? ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 6), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Cache key of a DeepL key's target-language list in the `modelListCache`:
 * `deepl-langs:<fingerprint>`, or null without a fingerprint.
 * @param {string} fingerprint
 * @returns {string | null}
 */
export function deeplLangsCacheKey(fingerprint) {
  return fingerprint ? `deepl-langs:${fingerprint}` : null;
}

const normalizeLangCode = (code) => String(code ?? '').trim().toUpperCase();

/**
 * Options of an action's DeepL target-language select: `list` with ids
 * upper-cased and deduplicated, plus the saved and the currently selected
 * value when the list lacks them (no data loss when a language disappears
 * from the list, or before the live list arrived). `value` is the one to
 * select: current, then saved, then the first option.
 * @param {Array<{ id: string, name: string }>} list
 * @param {{ saved?: string, current?: string }} [values]
 * @returns {{ options: Array<{ id: string, name: string }>, value: string }}
 */
export function targetLangOptions(list, { saved, current } = {}) {
  const options = [];
  const seen = new Set();
  const add = (id, name) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    options.push({ id, name: name || id });
  };
  for (const lang of Array.isArray(list) ? list : []) add(normalizeLangCode(lang?.id), lang?.name);
  const savedId = normalizeLangCode(saved);
  const currentId = normalizeLangCode(current);
  add(savedId);
  add(currentId);
  return { options, value: currentId || savedId || options[0]?.id || '' };
}
