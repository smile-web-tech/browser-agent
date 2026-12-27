#!/usr/bin/env node
/**
 * Unit + integration tests for provider adapters (OpenAI-compatible + Anthropic).
 * Run: node tests/providers.test.mjs
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {
  toAnthropicMessages,
  toAnthropicRequest,
  fromAnthropicResponse,
  buildUpstreamRequest,
} from '../providers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. Message conversion ----------
{
  const messages = [
    { role: 'system', content: 'You are Browser Agent.' },
    { role: 'user', content: 'User command: click it\n\nPage snapshot: ...' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'click', arguments: '{"id":3}' },
        },
      ],
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'Clicked [3] button "Go"' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Fresh snapshot' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
      ],
    },
  ];
  const converted = toAnthropicMessages(messages);
  assert.equal(converted.length, 3, JSON.stringify(converted, null, 2));
  assert.equal(converted[0].role, 'user');
  assert.deepEqual(converted[0].content, [{ type: 'text', text: 'User command: click it\n\nPage snapshot: ...' }]);
  assert.equal(converted[1].role, 'assistant');
  assert.deepEqual(converted[1].content, [
    { type: 'tool_use', id: 'call_1', name: 'click', input: { id: 3 } },
  ]);
  assert.equal(converted[2].role, 'user');
  assert.deepEqual(converted[2].content, [
    { type: 'tool_result', tool_use_id: 'call_1', content: 'Clicked [3] button "Go"' },
    { type: 'text', text: 'Fresh snapshot' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
  ]);

  const req = toAnthropicRequest({
    model: 'claude-test',
    messages,
    max_tokens: 1024,
    temperature: 0.2,
    tool_choice: 'auto',
    tools: [
      {
        type: 'function',
        function: {
          name: 'click',
          description: 'Click an element',
          parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
        },
      },
    ],
  });
  assert.equal(req.system, 'You are Browser Agent.');
  assert.equal(req.model, 'claude-test');
  assert.equal(req.max_tokens, 1024);
  assert.deepEqual(req.tools, [
    {
      name: 'click',
      description: 'Click an element',
      input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    },
  ]);
  assert.deepEqual(req.tool_choice, { type: 'auto' });
}

// ---------- 2. Response conversion ----------
{
  const openai = fromAnthropicResponse({
    id: 'msg_1',
    model: 'claude-test',
    content: [
      { type: 'text', text: 'Working on it.' },
      { type: 'tool_use', id: 'toolu_1', name: 'click', input: { id: 4 } },
    ],
    stop_reason: 'tool_use',
    usage: { input_tokens: 12, output_tokens: 5 },
  });
  assert.equal(openai.choices[0].finish_reason, 'tool_calls');
  assert.equal(openai.choices[0].message.content, 'Working on it.');
  assert.equal(openai.choices[0].message.tool_calls.length, 1);
  assert.equal(openai.choices[0].message.tool_calls[0].id, 'toolu_1');
  assert.equal(openai.choices[0].message.tool_calls[0].function.name, 'click');
  assert.deepEqual(JSON.parse(openai.choices[0].message.tool_calls[0].function.arguments), { id: 4 });
  assert.equal(openai.usage.total_tokens, 17);

  const textOnly = fromAnthropicResponse({
    id: 'msg_2',
    content: [{ type: 'text', text: 'Done.' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 3, output_tokens: 2 },
  });
  assert.equal(textOnly.choices[0].message.content, 'Done.');
  assert.equal(textOnly.choices[0].message.tool_calls, undefined);
  assert.equal(textOnly.choices[0].finish_reason, 'stop');
}

// ---------- 3. Upstream request builders ----------
{
  const openaiReq = buildUpstreamRequest({
    provider: 'openai',
    baseUrl: 'https://api.example.com/v1/',
    apiKey: 'sk-test',
    payload: { model: 'm1', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(openaiReq.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(openaiReq.headers.Authorization, 'Bearer sk-test');
  assert.equal(openaiReq.body.messages.length, 1);

  const anthropicReq = buildUpstreamRequest({
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'sk-ant-test',
    payload: {
      model: 'claude-test',
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }],
    },
  });
  assert.equal(anthropicReq.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(anthropicReq.headers['x-api-key'], 'sk-ant-test');
  assert.equal(anthropicReq.headers['anthropic-version'], '2023-06-01');
  assert.equal(anthropicReq.body.system, 'sys');
  assert.deepEqual(anthropicReq.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]);
}

// ---------- 4. Proxy integration with a mock Anthropic server ----------
{
  const MOCK_PORT = 8897;
  const PROXY_PORT = 8790;
  let captured = null;
  const mock = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/messages') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      captured = {
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_mock',
          model: captured.body.model,
          content: [
            { type: 'text', text: 'Clicking now.' },
            { type: 'tool_use', id: 'toolu_mock', name: 'click', input: { id: 2 } },
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 10, output_tokens: 4 },
        })
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

  const proxy = spawn(process.execPath, [join(ROOT, 'proxy.mjs')], {
    env: {
      ...process.env,
      PORT: String(PROXY_PORT),
      HOST: '127.0.0.1',
      LLM_PROVIDER: 'anthropic',
      LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
      LLM_API_KEY: 'test-anthropic-key',
      LLM_MODEL: 'claude-test',
      LLM_MODELS: 'claude-test,claude-test-2',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proxy.stderr.on('data', (d) => process.stderr.write('[proxy-test-err] ' + d));

  try {
    // Wait for proxy health.
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/health`);
        if (r.ok) {
          const health = await r.json();
          assert.equal(health.provider, 'anthropic');
          assert.equal(health.keyConfigured, true);
          assert.equal(health.defaultModel, 'claude-test');
          assert.deepEqual(health.models, ['claude-test', 'claude-test-2']);
          ready = true;
          break;
        }
      } catch {}
      await sleep(100);
    }
    assert.ok(ready, 'proxy should become healthy');

    const res = await fetch(`http://127.0.0.1:${PROXY_PORT}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: 'You are Browser Agent.' },
          { role: 'user', content: 'Do the thing' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'click', arguments: '{"id":1}' } },
            ],
          },
          { role: 'tool', tool_call_id: 'call_1', content: 'Clicked [1]' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Fresh snapshot' },
              { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' } },
            ],
          },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'click',
              description: 'Click by id',
              parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
            },
          },
        ],
        tool_choice: 'auto',
      }),
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.choices[0].finish_reason, 'tool_calls');
    assert.equal(data.choices[0].message.content, 'Clicking now.');
    assert.equal(data.choices[0].message.tool_calls[0].function.name, 'click');
    assert.deepEqual(JSON.parse(data.choices[0].message.tool_calls[0].function.arguments), { id: 2 });

    assert.equal(captured.headers['x-api-key'], 'test-anthropic-key');
    assert.equal(captured.headers['anthropic-version'], '2023-06-01');
    assert.equal(captured.body.model, 'claude-test');
    assert.equal(captured.body.system, 'You are Browser Agent.');
    assert.equal(captured.body.max_tokens, 4096);
    assert.equal(captured.body.tools[0].input_schema.properties.id.type, 'integer');
    assert.equal(captured.body.messages.length, 3);
    assert.deepEqual(captured.body.messages[1].content, [
      { type: 'tool_use', id: 'call_1', name: 'click', input: { id: 1 } },
    ]);
    assert.deepEqual(captured.body.messages[2].content, [
      { type: 'tool_result', tool_use_id: 'call_1', content: 'Clicked [1]' },
      { type: 'text', text: 'Fresh snapshot' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
    ]);
  } finally {
    proxy.kill('SIGTERM');
    mock.close();
  }
}

console.log('PROVIDER TESTS PASSED');
