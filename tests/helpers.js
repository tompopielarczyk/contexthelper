// Stubs shared by the API tests (not a test file: no .test.js suffix)

// Restore to the real fetch, not the previous stub: a test may stub twice
const REAL_FETCH = globalThis.fetch;
const encoder = new TextEncoder();

/** Stub fetch for one test; `makeResponse(url, options, callNumber)`. */
export function stubFetch(t, makeResponse) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options, body: options?.body ? JSON.parse(options.body) : null });
    return makeResponse(String(url), options, calls.length);
  };
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  return calls;
}

export const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'Content-Type': 'application/json' }
});

export const sse = (obj, event) => `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(obj)}\n\n`;

export function streamResponse(chunks, { hang = false } = {}) {
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === 'string' ? encoder.encode(c) : c);
      if (!hang) controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/**
 * chrome.scripting.executeScript serializes the function source: a copy
 * rebuilt from it throws on a module reference exactly as it would in the page.
 */
export const asInjected = (fn) => new Function(`return (${fn.toString()})`)();
