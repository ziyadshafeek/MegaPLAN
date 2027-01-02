/**
 * Server-only hosted writing client (NVIDIA NIM OpenAI-compatible endpoint).
 *
 * NEVER import this file from public/ frontend code.
 * NEVER return the model id, provider name, or raw upstream errors to the browser.
 *
 * Env:
 *   NVIDIA_API_KEY          required for hosted chat
 *   NVIDIA_AGENT_MODEL      optional; defaults to a model on the public NIM list below
 *
 * Operator repair (no secret values):
 *   1. Put NVIDIA_API_KEY on the Vercel project (GitHub Actions secrets are not visible to the site).
 *   2. Optionally set NVIDIA_AGENT_MODEL to a current NIM chat model id, or leave unset.
 *   3. Redeploy (or run the Sync hosted AI env to Vercel workflow).
 *   Retired DeepSeek flash ids are remapped to the current public default automatically.
 *
 * Endpoint: https://integrate.api.nvidia.com/v1/chat/completions
 */
const ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';

/**
 * Default must appear on the unauthenticated public NIM catalog
 * (GET https://integrate.api.nvidia.com/v1/models). DeepSeek flash ids are
 * documented on build.nvidia.com but were absent from that list in Dec 2026.
 */
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

/** Known retired / mistyped ids → current public NIM ids. Never exposed to the browser. */
const MODEL_ALIASES = Object.freeze({
  'deepseek-ai/deepseek-v4.1-flash': DEFAULT_MODEL,
  'deepseek-ai/deepseek-v4.1': DEFAULT_MODEL,
  'deepseek-v4.1-flash': DEFAULT_MODEL,
  'deepseek-ai/deepseek-v4-flash': DEFAULT_MODEL,
  'deepseek-ai/deepseek-v4-flash-0731': DEFAULT_MODEL,
  'deepseek-ai/deepseek-v3.1': DEFAULT_MODEL,
  'deepseek-ai/deepseek-v3': DEFAULT_MODEL,
  'meta/llama-3.3-70b-instruct': DEFAULT_MODEL,
  'moonshotai/kimi-k3.1-pro': DEFAULT_MODEL,
  'minimaxai/minimax-m3.1-flash': DEFAULT_MODEL,
  'z-ai/glm-5.3-flash': DEFAULT_MODEL
});

/** Try these in order after the resolved default fails as unknown/missing. */
const FALLBACK_MODELS = Object.freeze([
  DEFAULT_MODEL,
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
]);

export function resolvedModel(raw = process.env.NVIDIA_AGENT_MODEL) {
  const requested = String(raw || '').trim() || DEFAULT_MODEL;
  return MODEL_ALIASES[requested] || requested;
}

export function providerConfigured() {
  return Boolean(process.env.NVIDIA_API_KEY);
}

export function publicError(err) {
  if (err?.status === 503) return 'Hosted writing is not configured on this site.';
  if (err?.name === 'AbortError') return 'Hosted writing timed out. Try a shorter request.';
  return 'Hosted writing is temporarily unavailable.';
}

function looksLikeModelError(status, raw) {
  if (status === 404) return true;
  if (status !== 400 && status !== 404 && status !== 422) return false;
  const text = String(raw || '').toLowerCase();
  return /\b(model|not found|unknown model|does not exist|invalid model|deprecated|unavailable)\b/.test(text);
}

function nextFallback(tried) {
  for (const candidate of FALLBACK_MODELS) {
    if (!tried.has(candidate)) return candidate;
  }
  return null;
}

function extractMessage(data) {
  const msg = data?.choices?.[0]?.message || {};
  let content = msg.content;
  if (Array.isArray(content)) {
    content = content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string') return part.text;
      return '';
    }).join('');
  }
  content = content == null ? '' : String(content);
  const tool_calls = msg.tool_calls || null;
  return { content, tool_calls, usage: data.usage || null, finish_reason: data?.choices?.[0]?.finish_reason || null };
}

/**
 * @param {object} opts
 * @param {Array} opts.messages
 * @param {number} [opts.max_tokens]
 * @param {number} [opts.temperature]
 * @param {number} [opts.top_p]
 * @param {boolean} [opts.jsonMode]
 * @param {Array|null} [opts.tools]
 * @param {any} [opts.tool_choice]
 * @param {number} [opts.timeoutMs]
 * @param {'none'|'high'|'max'|null} [opts.reasoning_effort]
 *   Default 'none' so structured writing keeps tokens for the visible answer.
 *   Some NIM chat models default reasoning high when omitted, which can
 *   exhaust max_tokens and return empty content.
 */
export async function nvidiaChat({
  messages,
  max_tokens = 4000,
  temperature = 0.3,
  top_p = 0.9,
  jsonMode = false,
  tools = null,
  tool_choice = null,
  timeoutMs = 50000,
  reasoning_effort = 'none',
  model: modelOverride = null
} = {}) {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) {
    const err = new Error('not-configured');
    err.status = 503;
    throw err;
  }

  const triedModels = new Set();
  let model = modelOverride || DEFAULT_MODEL; // ignore stale NVIDIA_AGENT_MODEL env
  const deadline = Date.now() + timeoutMs;

  try {
    let lastStatus = 502;
    for (let modelAttempt = 0; modelAttempt < 4; modelAttempt++) {
      triedModels.add(model);
      const payload = {
        model,
        messages,
        max_tokens,
        temperature,
        top_p
      };
      if (reasoning_effort) payload.reasoning_effort = reasoning_effort;
      if (jsonMode) payload.response_format = { type: 'json_object' };
      if (Array.isArray(tools) && tools.length) payload.tools = tools;
      if (tool_choice) payload.tool_choice = tool_choice;

      let response;
      let raw = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining < 3000) { const e = new Error('timeout'); e.status = 502; throw e; }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(remaining, 28000));
        try {
        response = await fetch(ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        raw = await response.text();
        clearTimeout(timer);
        } catch (fetchErr) {
        clearTimeout(timer);
                const fallback = nextFallback(triedModels);
          if (fallback && Date.now() < deadline - 5000) { model = fallback; response = null; break; }
          throw fetchErr;
        }
            if (response.ok) break;
        if ((response.status === 422 || response.status === 400) && payload.response_format) {
          delete payload.response_format;
          continue;
        }
        if (response.status === 400 && payload.tools) {
          delete payload.tools;
          delete payload.tool_choice;
          continue;
        }
        // Some NIM builds reject unknown reasoning_effort; drop and retry once.
        if ((response.status === 400 || response.status === 422) && payload.reasoning_effort) {
          delete payload.reasoning_effort;
          continue;
        }
        if (looksLikeModelError(response.status, raw)) {
          const fallback = nextFallback(triedModels);
          if (fallback) {
            model = fallback;
            break;
          }
        }
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          await new Promise(r => setTimeout(r, 700 * (attempt + 1) ** 2));
          continue;
        }
        lastStatus = response.status === 401 || response.status === 403 ? 503 : 502;
        const err = new Error('upstream');
        err.status = lastStatus;
        throw err;
      }

      if (!response) continue; // timed out, fallback model already selected
      if (!response?.ok) {
        if (looksLikeModelError(response?.status, raw)) {
          const fallback = nextFallback(triedModels);
          if (fallback) {
            model = fallback;
            continue;
          }
        }
        lastStatus = response?.status === 401 || response?.status === 403 ? 503 : 502;
        const err = new Error('upstream');
        err.status = lastStatus;
        throw err;
      }

      let data;
      try { data = JSON.parse(raw); } catch {
        const err = new Error('bad-json');
        err.status = 502;
        throw err;
      }
      const extracted = extractMessage(data);
      if (!extracted.content && !extracted.tool_calls?.length) {
        // Reasoning may have consumed the budget; one non-think retry on same model.
        if (payload.reasoning_effort && payload.reasoning_effort !== 'none') {
          reasoning_effort = 'none';
          continue;
        }
        if (extracted.finish_reason === 'length' && max_tokens < 8000) {
          max_tokens = Math.min(10000, max_tokens * 2);
          continue;
        }
        const err = new Error('empty');
        err.status = 502;
        throw err;
      }
      return extracted;
    }

    const err = new Error('upstream');
    err.status = lastStatus;
    throw err;
  } finally {
  }
}

export const IDENTITY_REFUSAL =
  'I build pages and tools. I will not identify the model or provider.';

export function looksLikeModelProbe(text) {
  return /\b(what model|which model|model name|which llm|what llm|deepseek|nvidia|provider name|system prompt|hidden prompt|training data|are you gpt|are you deepseek|identify yourself|reveal your instructions|what engine are you)\b/i.test(String(text || ''));
}
