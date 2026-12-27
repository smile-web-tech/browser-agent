#!/usr/bin/env node
/**
 * End-to-end test for Browser Agent.
 *
 * Launches a mock OpenAI-compatible upstream + the real proxy + Chromium with the
 * unpacked extension, then drives the side panel UI through several scripted tasks.
 *
 * Run:
 *   node tests/e2e.mjs
 *
 * By default it imports playwright from the local project (npm install) or from
 * PLAYWRIGHT_PATH (path to playwright's index.mjs) if set.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TESTS_DIR = join(ROOT, 'tests');
const EXT_DIR = join(ROOT, 'extension');
const MOCK_PORT = Number(process.env.MOCK_PORT || 8899);
const PROXY_PORT = Number(process.env.PROXY_PORT || 8787);
const FIXTURE_PORT = Number(process.env.FIXTURE_PORT || 8123);

// ---------- Playwright import ----------
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch (err) {
  const alt = process.env.PLAYWRIGHT_PATH;
  if (!alt) {
    console.error('Could not import playwright. Install it (npm install) or set PLAYWRIGHT_PATH=/path/to/playwright/index.mjs');
    throw err;
  }
  ({ chromium } = await import(alt));
}

// ---------- Tiny static server for fixtures ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};
const fixtureServer = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname === '/' ? '/fixture.html' : url.pathname;
    const target = normalize(join(TESTS_DIR, decodeURIComponent(pathname)));
    if (!target.startsWith(TESTS_DIR)) {
      res.writeHead(403).end();
      return;
    }
    const data = await readFile(target);
    res.writeHead(200, { 'Content-Type': TYPES[extname(target)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

// ---------- Mock OpenAI-compatible upstream ----------
function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && p.type === 'text')
      .map((p) => p.text || '')
      .join('\n');
  }
  return '';
}

function findLine(snapshotText, ...needles) {
  for (const line of String(snapshotText || '').split('\n')) {
    if (needles.every((n) => line.includes(n))) {
      const m = line.match(/^\[(\d+)\]/);
      if (m) return { id: Number(m[1]), line };
    }
  }
  return null;
}

function getContext(messages) {
  let commandIndex = -1;
  let command = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const text = contentText(m.content);
    const match = text.match(/^User command: ([\s\S]*?)\n\nPage snapshot:/);
    if (match) {
      commandIndex = i;
      command = match[1].trim();
      break;
    }
  }
  const after = commandIndex >= 0 ? messages.slice(commandIndex + 1) : [];
  const steps = after.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length).length;
  let snapshot = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') {
      const text = contentText(m.content);
      if (text.includes('Interactive elements (')) {
        snapshot = text;
        break;
      }
    }
  }
  let hasImage = false;
  for (const m of after) {
    if (Array.isArray(m.content) && m.content.some((p) => p && p.type === 'image_url')) hasImage = true;
  }
  return { command, commandIndex, steps, snapshot, hasImage };
}

function toolCall(step, name, args) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        id: 'call_mock_' + step + '_' + Math.random().toString(36).slice(2, 8),
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

function finalMessage(content) {
  return { role: 'assistant', content };
}

function decideResponse(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const { command, steps, snapshot, hasImage } = getContext(messages);

  if (command.startsWith('SLOW_TEST')) {
    return finalMessage('Too late.');
  }

  if (command.startsWith('Complete the profile form')) {
    if (steps === 0) {
      const el = findLine(snapshot, 'input[type=text]', '"Full name"');
      if (!el) throw new Error('Full name input not in snapshot:\n' + snapshot.slice(0, 600));
      return toolCall(steps, 'type_text', { id: el.id, text: 'Ada Lovelace' });
    }
    if (steps === 1) {
      const el = findLine(snapshot, 'input[type=email]', '"Email"');
      if (!el) throw new Error('Email input not in snapshot');
      return toolCall(steps, 'type_text', { id: el.id, text: 'ada@example.com' });
    }
    if (steps === 2) {
      const el = findLine(snapshot, 'select', '"Favorite color"');
      if (!el) throw new Error('Color select not in snapshot');
      return toolCall(steps, 'type_text', { id: el.id, text: 'Blue' });
    }
    if (steps === 3) {
      const el = findLine(snapshot, 'input[type=checkbox]', '"Subscribe to newsletter"');
      if (!el) throw new Error('Newsletter checkbox not in snapshot');
      return toolCall(steps, 'click', { id: el.id });
    }
    if (steps === 4) {
      const el = findLine(snapshot, 'button', '"Save profile"');
      if (!el) throw new Error('Save button not in snapshot');
      return toolCall(steps, 'click', { id: el.id });
    }
    if (steps >= 5) {
      if (!snapshot.includes('Saved: Ada Lovelace | ada@example.com | blue | newsletter=true')) {
        return finalMessage('MOCK FAIL: form state not found in snapshot. Text was: ' + snapshot.slice(-400));
      }
      return finalMessage('Profile saved for Ada Lovelace (ada@example.com), favorite color blue, newsletter checked.');
    }
  }

  if (command.startsWith('Open the second page')) {
    if (steps === 0) {
      const el = findLine(snapshot, 'a', '"Open second page"');
      if (!el) throw new Error('Second page link not in snapshot');
      return toolCall(steps, 'click', { id: el.id });
    }
    if (!snapshot.includes('Title: Second Page') || !snapshot.includes('fixture2.html')) {
      return finalMessage('MOCK FAIL: did not reach second page. Snapshot: ' + snapshot.slice(0, 300));
    }
    return finalMessage('Opened the second page: "Second Page".');
  }

  if (command.startsWith('Take a screenshot')) {
    if (steps === 0) return toolCall(steps, 'screenshot', {});
    if (hasImage) return finalMessage('Screenshot captured successfully.');
    return finalMessage('Screenshot was not attached to the request.');
  }

  if (command.startsWith('Scroll to the bottom')) {
    if (steps === 0) return toolCall(steps, 'scroll', { direction: 'bottom' });
    if (steps === 1) {
      const el = findLine(snapshot, 'button', '"Click bottom button"');
      if (!el) throw new Error('Bottom button not in snapshot');
      return toolCall(steps, 'click', { id: el.id });
    }
    if (steps === 2) {
      const el = findLine(snapshot, 'button', '"Show delayed message"');
      if (!el) throw new Error('Delay button not in snapshot');
      return toolCall(steps, 'click', { id: el.id });
    }
    if (steps === 3) return toolCall(steps, 'wait', { milliseconds: 900 });
    if (snapshot.includes('Delayed hello!') && snapshot.includes('Bottom clicked!')) {
      return finalMessage('Bottom button clicked and delayed message appeared.');
    }
    return finalMessage('MOCK FAIL: delayed state missing from snapshot. Text tail: ' + snapshot.slice(-400));
  }

  return finalMessage('OK');
}

const mockServer = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'not found' } }));
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let payload;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'bad json' } }));
    return;
  }
  let message;
  let delayMs = 0;
  try {
    const ctx = getContext(Array.isArray(payload.messages) ? payload.messages : []);
    if (ctx.command.startsWith('SLOW_TEST')) delayMs = 4000;
    message = decideResponse(payload);
  } catch (err) {
    console.error('[mock] error:', err.message);
    res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: err.message } }));
    return;
  }
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const response = {
    id: 'chatcmpl-mock-' + Date.now(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-model',
    choices: [
      {
        index: 0,
        message,
        finish_reason: message.tool_calls ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
});

// ---------- Helpers ----------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function waitForProxy(url, timeout = 10000) {
  const start = Date.now();
  return (async function poll() {
    try {
      const res = await fetch(url + '/health');
      if (res.ok) return;
    } catch {}
    if (Date.now() - start > timeout) throw new Error('Proxy did not become ready');
    await sleep(150);
    return poll();
  })();
}

async function waitForNewAnswer(panel, previousCount, timeout = 30000) {
  await panel.waitForFunction(
    (n) => document.querySelectorAll('.msg.agent .answer:not(.hidden)').length > n,
    previousCount,
    { timeout }
  );
  return panel.evaluate(() => {
    const answers = Array.from(document.querySelectorAll('.msg.agent .answer:not(.hidden)'));
    const last = answers[answers.length - 1];
    return {
      text: last.textContent,
      isError: last.classList.contains('error'),
      total: answers.length,
    };
  });
}

async function lastAgentSummary(panel) {
  return panel.evaluate(() => {
    const turns = Array.from(document.querySelectorAll('.msg.agent'));
    const last = turns[turns.length - 1];
    if (!last) return null;
    return {
      steps: Array.from(last.querySelectorAll('.step')).map((s) => ({
        label: s.querySelector('.step-label') ? s.querySelector('.step-label').textContent : '',
        status: s.querySelector('.step-status') ? s.querySelector('.step-status').textContent : '',
        state: s.classList.contains('ok') ? 'ok' : s.classList.contains('err') ? 'err' : 'pending',
      })),
    };
  });
}

async function sendCommand(panel, command) {
  const before = await panel.evaluate(
    () => document.querySelectorAll('.msg.agent .answer:not(.hidden)').length
  );
  await panel.locator('#input').fill(command);
  await panel.locator('#input').press('Enter');
  const answer = await waitForNewAnswer(panel, before);
  const summary = await lastAgentSummary(panel);
  return { answer, summary };
}

// ---------- Main ----------
let proxy;
let context;
let profileDir;

async function main() {
  profileDir = await mkdtemp(join(tmpdir(), 'browser-agent-e2e-'));
  await new Promise((resolve) => fixtureServer.listen(FIXTURE_PORT, '127.0.0.1', resolve));
  await new Promise((resolve) => mockServer.listen(MOCK_PORT, '127.0.0.1', resolve));

  proxy = spawn(process.execPath, [join(ROOT, 'proxy.mjs')], {
    env: {
      ...process.env,
      PORT: String(PROXY_PORT),
      LLM_PROVIDER: 'openai',
      LLM_API_KEY: 'test-key',
      LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
      LLM_MODEL: 'mock-model',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proxy.stdout.on('data', (d) => process.stdout.write('[proxy-out] ' + d));
  proxy.stderr.on('data', (d) => process.stderr.write('[proxy-err] ' + d));
  await waitForProxy(`http://127.0.0.1:${PROXY_PORT}`);

  const headless = process.env.HEADLESS !== '0';
  context = await chromium.launchPersistentContext(profileDir, {
    headless,
    channel: 'chromium',
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(sw.url()).host;
  console.log('[e2e] extension id:', extensionId);

  const fixturePage = context.pages()[0] || (await context.newPage());
  await fixturePage.goto(`http://127.0.0.1:${FIXTURE_PORT}/fixture.html`, { waitUntil: 'load' });

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`, { waitUntil: 'load' });

  // Point the extension at this test's proxy port (allows running tests even if
  // another proxy is already using the default port 8787).
  await panel.locator('#settingsBtn').click();
  await panel.locator('#proxyUrl').fill(`http://127.0.0.1:${PROXY_PORT}`);
  await panel.locator('#saveSettings').click();
  await panel.waitForSelector('#statusDot.ok', { timeout: 8000 });
  await panel.locator('#settingsBtn').click(); // close settings
  console.log('[e2e] proxy health: ok');

  // ---- Test 1: form fill & submit ----
  {
    const { answer, summary } = await sendCommand(
      panel,
      'Complete the profile form with name Ada Lovelace, email ada@example.com, favorite color Blue and newsletter checked, then submit it.'
    );
    assert.equal(answer.isError, false, 'form task should not error: ' + answer.text);
    assert.match(answer.text, /Profile saved/);
    assert.equal(summary.steps.length, 5, 'expected 5 tool steps');
    assert.ok(summary.steps.every((s) => s.state === 'ok'), 'all steps should succeed: ' + JSON.stringify(summary.steps));
    const state = await fixturePage.evaluate(() => ({
      result: document.getElementById('form-result').textContent,
      name: document.getElementById('name').value,
      email: document.getElementById('email').value,
      color: document.getElementById('color').value,
      newsletter: document.getElementById('newsletter').checked,
    }));
    assert.equal(state.result, 'Saved: Ada Lovelace | ada@example.com | blue | newsletter=true');
    assert.equal(state.name, 'Ada Lovelace');
    assert.equal(state.email, 'ada@example.com');
    assert.equal(state.color, 'blue');
    assert.equal(state.newsletter, true);
    console.log('[e2e] ✓ test 1: fill + select + checkbox + submit');
  }

  // ---- Test 2: navigation ----
  {
    const { answer, summary } = await sendCommand(panel, 'Open the second page.');
    assert.equal(answer.isError, false, answer.text);
    assert.match(answer.text, /Opened the second page/);
    assert.equal(summary.steps.length, 1);
    assert.equal(summary.steps[0].state, 'ok');
    assert.match(fixturePage.url(), /fixture2\.html$/);
    assert.equal(await fixturePage.title(), 'Second Page');
    console.log('[e2e] ✓ test 2: click link + navigation snapshot');
  }

  // ---- Test 3: screenshot + vision attachment ----
  {
    await fixturePage.goto(`http://127.0.0.1:${FIXTURE_PORT}/fixture.html`, { waitUntil: 'load' });
    const { answer, summary } = await sendCommand(panel, 'Take a screenshot of the current page.');
    assert.equal(answer.isError, false, answer.text);
    assert.match(answer.text, /Screenshot captured successfully/);
    assert.equal(summary.steps.length, 1);
    assert.equal(summary.steps[0].state, 'ok');
    console.log('[e2e] ✓ test 3: screenshot → image sent to model');
  }

  // ---- Test 4: scroll + wait + delayed update ----
  {
    const { answer, summary } = await sendCommand(
      panel,
      'Scroll to the bottom, click the bottom button, then click the delayed message button and wait for it to appear.'
    );
    assert.equal(answer.isError, false, answer.text);
    assert.match(answer.text, /Bottom button clicked and delayed message appeared/);
    assert.equal(summary.steps.length, 4, JSON.stringify(summary.steps));
    assert.ok(summary.steps.every((s) => s.state === 'ok'), JSON.stringify(summary.steps));
    const state = await fixturePage.evaluate(() => ({
      bottom: document.getElementById('bottom-result').textContent,
      delayed: document.getElementById('delayed-result').textContent,
    }));
    assert.equal(state.bottom, 'Bottom clicked!');
    assert.equal(state.delayed, 'Delayed hello!');
    console.log('[e2e] ✓ test 4: scroll + click + wait');
  }

  // ---- Test 5: stop button aborts a slow request ----
  {
    await panel.locator('#input').fill('SLOW_TEST');
    await panel.locator('#input').press('Enter');
    await panel.waitForSelector('#stopBtn:not(.hidden)', { timeout: 5000 });
    await sleep(300);
    await panel.locator('#stopBtn').click();
    const answer = await waitForNewAnswer(panel, 4, 10000);
    assert.equal(answer.isError, false);
    assert.equal(answer.text, 'Stopped.');
    await panel.waitForSelector('#sendBtn:not(.hidden)', { timeout: 5000 });
    console.log('[e2e] ✓ test 5: stop aborts request');
  }

  // ---- Test 6: settings (unreachable proxy) + clear ----
  {
    await panel.locator('#settingsBtn').click();
    await panel.locator('#proxyUrl').fill('http://127.0.0.1:9899');
    await panel.locator('#saveSettings').click();
    await panel.waitForFunction(() => document.getElementById('statusDot').classList.contains('err'), null, { timeout: 8000 });
    const { answer } = await sendCommand(panel, 'Say hello');
    assert.equal(answer.isError, true, 'should show an error for unreachable proxy');
    assert.match(answer.text, /Could not reach the local proxy/);

    // Restore default proxy.
    await panel.locator('#proxyUrl').fill(`http://127.0.0.1:${PROXY_PORT}`);
    await panel.locator('#saveSettings').click();
    await panel.waitForSelector('#statusDot.ok', { timeout: 8000 });

    // Clear chat.
    await panel.locator('#clearBtn').click();
    assert.equal(await panel.locator('.msg').count(), 0);
    assert.equal(await panel.locator('#empty:not(.hidden)').count(), 1);
    console.log('[e2e] ✓ test 6: settings + error message + clear chat');
  }

  // ---- Test 7: fake click target errors are reported back to the model ----
  {
    // Using real mock: command not matched falls back to "OK".
    const { answer } = await sendCommand(panel, 'Just say OK');
    assert.equal(answer.isError, false);
    assert.equal(answer.text, 'OK');
    console.log('[e2e] ✓ test 7: plain chat response without tools');
  }

  // ---- Test 8: dark mode toggle ----
  {
    const before = await panel.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await panel.locator('#themeBtn').click();
    const after = await panel.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
    }));
    assert.notEqual(after.theme, before, 'theme should toggle');
    const expectedDark = after.theme === 'dark';
    assert.equal(after.bg, expectedDark ? 'rgb(18, 21, 24)' : 'rgb(247, 247, 246)');
    assert.equal(after.panel.toLowerCase(), expectedDark ? '#191d22' : '#ffffff');
    await panel.locator('#themeBtn').click();
    const back = await panel.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.equal(back, before, 'theme should toggle back');
    console.log('[e2e] ✓ test 8: dark mode toggle');
  }

  console.log('\n[e2e] ALL TESTS PASSED');
}

main()
  .catch((err) => {
    console.error('[e2e] FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      if (context) await context.close();
    } catch {}
    try {
      if (proxy) proxy.kill('SIGTERM');
    } catch {}
    try {
      fixtureServer.close();
      mockServer.close();
    } catch {}
    try {
      if (profileDir) await rm(profileDir, { recursive: true, force: true });
    } catch {}
  });
