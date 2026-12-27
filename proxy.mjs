#!/usr/bin/env node
/**
 * Local proxy for Browser Agent.
 *
 * Keeps the API key out of the browser extension and forwards chat/tool calls
 * to any OpenAI-compatible endpoint or to Anthropic's native Messages API.
 *
 * Configuration comes from environment variables and/or browser-agent/.env
 * (copy .env.example to .env). Existing environment variables win over .env.
 *
 * Env vars:
 *   LLM_PROVIDER      "openai" (default, OpenAI-compatible) or "anthropic"
 *   LLM_BASE_URL      API base URL (defaults: api.openai.com/v1 or api.anthropic.com/v1)
 *   LLM_API_KEY       API key (aliases: OPENAI_API_KEY, ANTHROPIC_API_KEY)
 *   LLM_MODEL         default model (can also be set per request from extension Settings)
 *   LLM_MODELS        optional comma-separated model suggestions for the Settings UI
 *   PORT              default 8787
 *   HOST              default 127.0.0.1
 *   REQUEST_TIMEOUT_MS default 180000
 *   ALLOWED_ORIGINS   optional extra CORS origins (comma-separated)
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildUpstreamRequest, parseUpstreamResponse } from './providers.mjs';

function loadDotEnv() {
  const envPath = fileURLToPath(new URL('.env', import.meta.url));
  let raw;
  try {
    raw = readFileSync(envPath, 'utf8');
  } catch (_) {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    let key = trimmed.slice(0, eq).trim();
    if (key.startsWith('export ')) key = key.slice(7).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

function normalizeProvider(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v || v === 'openai' || v === 'openai-compatible' || v === 'compatible') return 'openai';
  if (v === 'anthropic' || v === 'claude') return 'anthropic';
  return null;
}

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS || 180000);
const MAX_BODY_BYTES = 25 * 1024 * 1024; // screenshots make messages fairly large
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const baseFromEnv = (process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || '').trim();
const rawProviderEnv = (process.env.LLM_PROVIDER || '').trim();
let PROVIDER;
if (rawProviderEnv) {
  PROVIDER = normalizeProvider(rawProviderEnv);
  if (!PROVIDER) {
    console.error(
      `[proxy] Unsupported LLM_PROVIDER "${rawProviderEnv}". Use "openai" (OpenAI-compatible) or "anthropic".`
    );
    process.exit(1);
  }
} else {
  // Auto-detect Anthropic's native API from its base URL when provider is omitted.
  PROVIDER = /anthropic\.com/i.test(baseFromEnv) ? 'anthropic' : 'openai';
}

const API_KEY = (
  process.env.LLM_API_KEY ||
  process.env.OPENAI_API_KEY ||
  process.env.ANTHROPIC_API_KEY ||
  ''
).trim();
const BASE_URL = (
  baseFromEnv || (PROVIDER === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1')
).replace(/\/+$/, '');
const DEFAULT_MODEL = (process.env.LLM_MODEL || process.env.DEFAULT_MODEL || '').trim();
const MODELS = Array.from(
  new Set(
    (process.env.LLM_MODELS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .concat(DEFAULT_MODEL ? [DEFAULT_MODEL] : [])
  )
);

// Only extension pages (and explicitly allowed origins) get CORS headers, so
// random websites open in the browser cannot use the local proxy as a relay.
function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && (origin.startsWith('chrome-extension://') || ALLOWED_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

function json(req, res, status, payload) {
  applyCors(req, res);
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function errorMessageFrom(parsed, fallbackText) {
  if (parsed && parsed.error) {
    const err = parsed.error;
    return typeof err === 'string' ? err : err.message || JSON.stringify(err);
  }
  if (parsed && typeof parsed.message === 'string') return parsed.message;
  return fallbackText || 'Upstream error';
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url || '/', 'http://localhost');
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    json(req, res, 200, {
      ok: true,
      provider: PROVIDER,
      keyConfigured: Boolean(API_KEY),
      defaultModel: DEFAULT_MODEL || null,
      models: MODELS,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/chat') {
    if (!API_KEY) {
      json(req, res, 500, {
        error: {
          message:
            'No API key configured. Set LLM_API_KEY (or OPENAI_API_KEY / ANTHROPIC_API_KEY) in browser-agent/.env and restart the proxy.',
        },
      });
      return;
    }

    let body;
    try {
      const raw = await readBody(req);
      body = raw ? JSON.parse(raw) : {};
    } catch (err) {
      const status = err && err.status ? err.status : 400;
      json(req, res, status, { error: { message: err && err.message ? err.message : 'Invalid JSON body' } });
      return;
    }

    if (!body || !Array.isArray(body.messages)) {
      json(req, res, 400, { error: { message: 'Body must include a messages array.' } });
      return;
    }

    const requestedModel =
      typeof body.model === 'string' && body.model.trim() ? body.model.trim() : DEFAULT_MODEL;
    if (!requestedModel) {
      json(req, res, 400, {
        error: {
          message:
            'No model specified. Set LLM_MODEL in browser-agent/.env or enter a model in the extension Settings.',
        },
      });
      return;
    }

    const payload = {
      model: requestedModel,
      messages: body.messages,
      max_tokens: Number.isFinite(body.max_tokens) ? body.max_tokens : 4096,
      temperature: typeof body.temperature === 'number' ? body.temperature : 0.2,
    };
    if (Array.isArray(body.tools) && body.tools.length > 0) {
      payload.tools = body.tools;
      payload.tool_choice = body.tool_choice || 'auto';
    }

    try {
      const upstreamReq = buildUpstreamRequest({
        provider: PROVIDER,
        baseUrl: BASE_URL,
        apiKey: API_KEY,
        payload,
      });
      const upstream = await fetch(upstreamReq.url, {
        method: 'POST',
        headers: upstreamReq.headers,
        body: JSON.stringify(upstreamReq.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const text = await upstream.text();
      let parsed = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch (_) {
        parsed = null;
      }

      if (!upstream.ok) {
        const message = errorMessageFrom(parsed, text ? text.slice(0, 500) : 'Upstream error');
        console.error(
          `[proxy] POST /chat provider=${PROVIDER} model=${requestedModel} -> upstream ${upstream.status} (${Date.now() - started}ms): ${String(message).slice(0, 200)}`
        );
        if (parsed) json(req, res, upstream.status, parsed);
        else json(req, res, upstream.status, { error: { message: String(message) } });
        return;
      }

      if (!parsed) {
        json(req, res, 502, {
          error: { message: 'Upstream returned invalid JSON: ' + (text || '').slice(0, 200) },
        });
        return;
      }

      const response = parseUpstreamResponse(PROVIDER, parsed);
      console.log(
        `[proxy] POST /chat provider=${PROVIDER} model=${requestedModel} -> 200 (${Date.now() - started}ms)`
      );
      json(req, res, 200, response);
    } catch (err) {
      const aborted = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      const message = aborted
        ? 'Request to ' + BASE_URL + ' timed out after ' + REQUEST_TIMEOUT_MS + 'ms'
        : 'Could not reach upstream API at ' + BASE_URL + ': ' + (err && err.message ? err.message : String(err));
      console.error(`[proxy] POST /chat provider=${PROVIDER} ->`, message);
      json(req, res, aborted ? 504 : 502, { error: { message } });
    }
    return;
  }

  json(req, res, 404, { error: { message: 'Not found. Use GET /health or POST /chat.' } });
});

server.listen(PORT, HOST, () => {
  console.log(`[proxy] Browser Agent proxy listening on http://${HOST}:${PORT}`);
  console.log(`[proxy] provider: ${PROVIDER} · base: ${BASE_URL} · default model: ${DEFAULT_MODEL || '(none — set LLM_MODEL or choose a model in extension Settings)'}`);
  if (!API_KEY) {
    console.warn('[proxy] WARNING: no API key configured. Set LLM_API_KEY in browser-agent/.env and restart.');
  }
});
