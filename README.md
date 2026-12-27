# Browser Agent

A small Chrome side-panel agent that can **see the page you are on and act on it** with tools: click, type, select, submit, press keys, scroll, navigate, and take screenshots. You type a command in a chat on the right side; the agent loops over tools until the task is done and tells you what happened.

Works with **any OpenAI-compatible API** (OpenAI, OpenRouter, DeepSeek, Groq, Together, Mistral, xAI, TokenHarbor, Ollama, LM Studio, vLLM, llama.cpp, …) **or Anthropic's native Messages API**. Bring your own key, choose your own model.

The extension is plain MV3 + vanilla JS (no build step, no dependencies). A tiny local Node proxy holds your API key and translates between the extension and your provider.

```
┌──────────────────────────┐      ┌──────────────────────┐      ┌───────────────────────────┐
│ Chrome side panel (chat) │ ───▶ │ localhost:8787 proxy │ ───▶ │ Your LLM provider         │
│  agent loop + tools      │ ◀─── │ (reads .env / env)   │ ◀─── │ OpenAI-compatible or      │
│  page-tools.js in tab    │      │ (holds API key)      │      │ Anthropic native API      │
└──────────────────────────┘      └──────────────────────┘      └───────────────────────────┘
```

## Features

- **Chat side panel** with live tool-step timeline, collapsible args/results, thinking/running indicator, and **Stop** button.
- **Any provider**: one `.env` file selects provider, base URL, API key, default model, and optional model suggestions. OpenAI-compatible and Anthropic native are supported out of the box.
- **Tools**

  | Tool | What it does |
  | --- | --- |
  | `get_page_snapshot` | Fresh URL/title/scroll + numbered interactive elements + visible text |
  | `click` | Clicks a numbered element (links, buttons, checkboxes, tabs, etc.) |
  | `type_text` | Types into inputs/textareas/contenteditable, sets `<select>` options; optional `submit` |
  | `press_key` | Enter, Escape, Backspace, arrows, Tab, Space |
  | `scroll` | up / down / top / bottom; falls back to the main inner scroll container on full-page apps |
  | `navigate` | Go to a URL in the same tab (auto-prefixes `https://`) |
  | `go_back` / `go_forward` | Tab history |
  | `screenshot` | Captures the visible tab and sends it to the model as an image (if supported) |
  | `wait` | Waits up to 10s for delayed page updates |

- **Visual cursor overlay**: an animated pointer glides to the target, highlights the element with an accent box, shows a pill label (`click "Save profile"`, `type "…"`, `↓ scroll to bottom`, `press Enter`), and plays a click ripple. Navigation and screenshot show a brief toast. The overlay lives in an isolated shadow root (skipped by snapshots, works under strict page CSP), fades out automatically, and is hidden before screenshots so captures stay clean.
- **Robust DOM handling**: visible-only filtering, React-compatible value setting, hover/mouse/pointer event sequence, `target="_blank"` links opened in the same tab (agent controls one tab), open shadow DOM traversal, iframe notice, stale element id protection (fresh ids on each snapshot).
- **Vision (optional)**: screenshots are downscaled to JPEG and sent as an image message. If a model rejects images, the request is retried automatically without the image, so text-only models still work.
- **Dynamic settings**: Proxy URL and model override (blank = use the proxy default, with suggestions from `LLM_MODELS`). The Settings panel shows the connected provider and default model.
- **Friendly errors** for offline proxy, missing API key/model, invalid URLs, stale ids, API errors, timeouts, and pages extensions can't control.
- **Clear chat** (trash icon) and automatic conversation memory across commands (last 12 messages).

## Quick start

Requirements: **Chrome/Chromium 116+**, **Node.js 18+**.

### 1. Configure your provider

```bash
cd browser-agent
cp .env.example .env
```

Edit `.env` and fill in your provider, key, and model. For example:

```dotenv
LLM_PROVIDER=openai
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o-mini
```

Anthropic native:

```dotenv
LLM_PROVIDER=anthropic
LLM_BASE_URL=https://api.anthropic.com/v1
LLM_API_KEY=sk-ant-...
LLM_MODEL=claude-sonnet-4-5
```

Local Ollama (any non-empty key works):

```dotenv
LLM_PROVIDER=openai
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen2.5:7b
```

`.env` is gitignored. Existing environment variables take precedence over `.env`.

### 2. Start the local proxy

```bash
./start.sh
# or: node proxy.mjs
```

You should see `[proxy] Browser Agent proxy listening on http://127.0.0.1:8787` and the configured provider/model. Keep this terminal running.

### 3. Load the extension in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right)
3. Click **Load unpacked**
4. Select the `browser-agent/extension` folder
5. Pin **Browser Agent** from the puzzle-piece menu

### 4. Use it

1. Open any normal `http(s)` page (or the local demo fixture below).
2. Click the **Browser Agent** toolbar icon → the chat opens in the **right side panel**.
3. The status dot should be **green** (proxy connected). Hover/click it to re-check.
4. Type a command and press **Enter**. Steps appear live (click a step to see raw args/result), then the final answer.

If the dot is red or says `⚠ proxy offline`, step 2 is not running or is on a different port.

## Provider examples

| Provider | `LLM_PROVIDER` | `LLM_BASE_URL` | Notes |
| --- | --- | --- | --- |
| OpenAI | `openai` | `https://api.openai.com/v1` | Any tool-capable chat model; vision models can use `screenshot` |
| Anthropic | `anthropic` | `https://api.anthropic.com/v1` | Native Messages API adapter included |
| OpenRouter | `openai` | `https://openrouter.ai/api/v1` | Pick any tool-capable model id, e.g. `deepseek/deepseek-chat` |
| DeepSeek | `openai` | `https://api.deepseek.com/v1` | Tool calling supported |
| TokenHarbor | `openai` | `https://tokenharbor.ai/v1` | E.g. `deepseek-v4.1-flash:free` (tested) |
| Groq | `openai` | `https://api.groq.com/openai/v1` | Fast hosted models |
| Together | `openai` | `https://api.together.xyz/v1` | Many open models |
| Mistral | `openai` | `https://api.mistral.ai/v1` | Tool-capable models |
| xAI | `openai` | `https://api.x.ai/v1` | Grok models |
| Ollama (local) | `openai` | `http://localhost:11434/v1` | Any key value works; model must support tool calling |
| LM Studio (local) | `openai` | `http://localhost:1234/v1` | Enable the local server; tool calling depends on the model |
| vLLM / llama.cpp | `openai` | `http://localhost:8000/v1` | Any OpenAI-compatible server |

> Model names and base URLs change over time — check your provider's docs. The agent needs **tool calling** support. Vision is optional; without it the `screenshot` tool still works but the image is omitted before sending.

If `LLM_PROVIDER` is omitted, the proxy auto-detects Anthropic when `LLM_BASE_URL` contains `anthropic.com`, otherwise treats it as OpenAI-compatible.

## Extension settings

Click the gear icon in the side panel:

- **Proxy URL** — default `http://localhost:8787` (change if you run the proxy on another port/host)
- **Model** — optional; leave blank to use `LLM_MODEL` from the proxy. Suggestions from `LLM_MODELS` appear in a dropdown, but you can type any model id.
- The panel shows the connected provider and default model under the fields.

## Try it on the included test page

```bash
node tests/serve.mjs
# open http://localhost:8123/fixture.html
```

Then try commands like:

- `Click the "Increment counter" button 3 times, then click "Show delayed message", wait for the message and tell me the counter value.`
- `Fill the profile form with name Ada Lovelace, email ada@example.com, favorite color Blue, check the newsletter box, and submit it.`
- `Open the second page and tell me its title.`
- `Take a screenshot and describe what kind of page this is.`
- `Reply with PONG` (plain chat, no tools)

## Files

```
browser-agent/
├── proxy.mjs              # local Node proxy (no deps), reads .env / env, /health + /chat
├── providers.mjs          # OpenAI-compatible + Anthropic native adapters
├── start.sh               # launcher: node proxy.mjs
├── .env.example           # provider configuration template
├── LICENSE                # MIT
├── extension/
│   ├── manifest.json      # MV3: sidePanel + scripting + tabs + storage + <all_urls>
│   ├── background.js      # opens the side panel on toolbar click
│   ├── sidepanel.html/css/js  # chat UI + agent loop + tool schemas
│   ├── page-tools.js      # self-contained functions injected into pages + cursor overlay
│   └── icons/
├── tests/
│   ├── fixture.html       # local playground page (form, counter, delay, scroll, link)
│   ├── fixture2.html      # second page for navigation tests
│   ├── serve.mjs          # tiny static server for the fixtures
│   ├── providers.test.mjs # provider adapter unit + Anthropic proxy integration test
│   └── e2e.mjs            # automated Playwright test (mock upstream + real extension)
└── package.json
```

## Configuration reference

Environment variables / `.env`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LLM_PROVIDER` | `openai` | `openai` (OpenAI-compatible) or `anthropic` (native Messages API) |
| `LLM_BASE_URL` | provider default | API base URL (alias: `OPENAI_BASE_URL`) |
| `LLM_API_KEY` | – | API key (aliases: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) |
| `LLM_MODEL` | – | Default model (can be overridden in extension Settings) |
| `LLM_MODELS` | – | Optional comma-separated model suggestions for the Settings datalist |
| `PORT` | `8787` | Proxy port |
| `HOST` | `127.0.0.1` | Bind address (loopback only by default) |
| `REQUEST_TIMEOUT_MS` | `180000` | Upstream request timeout |
| `ALLOWED_ORIGINS` | – | Extra comma-separated CORS origins (extension origins are always allowed) |

The proxy exposes `GET /health` and `POST /chat`.

## Automated tests

Provider adapter tests (no browser needed):

```bash
node tests/providers.test.mjs
```

End-to-end test: starts a mock OpenAI-compatible upstream, the real proxy, and Chromium with the unpacked extension, then drives the side panel through: form fill + select + checkbox + submit, link click + navigation, screenshot → image attachment, scroll + delayed wait, Stop/abort, settings error handling + clear, and plain chat.

```bash
cd browser-agent
npm install                       # installs Playwright (devDependency)
npx playwright install chromium   # downloads its browser once
npm test
```

If Playwright is already available elsewhere, skip install and point to it:

```bash
PLAYWRIGHT_PATH=/path/to/playwright/index.mjs node tests/e2e.mjs
```

If the default test ports are busy (e.g. you already have the proxy running), use:

```bash
PROXY_PORT=8788 MOCK_PORT=8898 FIXTURE_PORT=8124 node tests/e2e.mjs
```

The e2e test opens `sidepanel.html` as a tab for headless automation; when loaded normally the same UI runs in Chrome's real right-side panel.

## Security notes & limitations

- **No confirmation gate yet**: the agent can click/type/submit whatever you ask it to. Don't point it at sensitive accounts or let it make purchases without watching. The system prompt tells it to follow only your instruction and treat page content as untrusted data, but prompt injection is still a real risk on hostile pages.
- **Keep `.env` private**: it is gitignored. The API key never ships in the extension; the proxy binds to `127.0.0.1` and only returns CORS headers to `chrome-extension://` origins, so random websites can't use it as a relay.
- **Permissions**: `<all_urls>`, `tabs`, `scripting`, `activeTab`, `sidePanel`, `storage`. Chrome blocks extensions from controlling `chrome://`, the Chrome Web Store, and some PDF/embedded viewers; on a `chrome://newtab` page the agent can still `navigate` to a site.
- **Iframes and closed shadow DOM** are not inspected (open shadow DOM is). The snapshot notes when iframes exist.
- **One tab at a time**: the agent pins the current tab when a command starts; navigating and `target="_blank"` links stay in that tab. Screenshots briefly activate the target tab.
- **Model capabilities**: tool calling is required; vision is optional. Very small local models may struggle with multi-step tasks or malformed tool calls.
- **Costs & rate limits**: each task step is one model call. Long tasks take time and tokens. Free tiers can return HTTP 429 — switch models or add credit.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Dot red, answer mentions `Could not reach the local proxy` | Run `./start.sh` in `browser-agent/`; check the port matches Settings → Proxy URL |
| `No API key configured` | Set `LLM_API_KEY` in `.env` (or export `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`) and restart the proxy |
| `No model specified` | Set `LLM_MODEL` in `.env` or enter a model in extension Settings |
| `Model API error (HTTP 401/403)` | Key invalid/expired, or wrong provider/base URL |
| `Model API error (HTTP 404)` | Wrong `LLM_BASE_URL` or model id |
| `Model API error (HTTP 429)` | Rate limit / quota; wait or switch model |
| Model doesn't call tools / ignores instructions | Use a model with tool-calling support (and vision for screenshots) |
| `This page cannot be controlled by extensions` | Page is `chrome://`/Web Store/PDF; open an `http(s)` page |
| Side panel didn't open | Click the extension icon again; make sure Chrome ≥ 116 and extension is enabled/reloaded in `chrome://extensions` |
| Extension changed on disk | Press reload ⟳ on `chrome://extensions`, then reopen the side panel |

## License

MIT — see [LICENSE](LICENSE).
