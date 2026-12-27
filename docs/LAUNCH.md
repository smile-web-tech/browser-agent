# Launch & visibility notes

Practical checklist for getting Browser Agent noticed. Keep posts honest and specific; people star tools that solve a problem they can see in 10 seconds.

## Before posting

- [ ] Pin the repo on your GitHub profile (Profile → Customize your pins)
- [ ] Upload `docs/social-preview.png` (1280×640) as the repository Social Preview (Settings → General → Social preview)
- [ ] Check repo topics: `chrome-extension`, `browser-automation`, `ai-agent`, `llm`, `tool-use`, `openai`, `anthropic`, `ollama`, `manifest-v3`, `side-panel`, `computer-use`, `browser-agent`
- [ ] Create a release tag (e.g. `v1.1.0`) so the repo looks maintained
- [ ] Add 3–5 "good first issue" labels (e.g. iframe support, per-site allowlist, streaming responses)
- [ ] Record a 30–45s screen recording (optional but strong): open panel, run one task, show cursor overlay + final answer

## One-liner

> A local Chrome side-panel agent that sees the page, clicks/types/scrolls for you, and works with any OpenAI-compatible or Anthropic model — with a visible cursor and no build step.

## Show HN draft

**Title:** Show HN: Browser Agent – local Chrome side-panel agent with any LLM

**Body:**

Hi HN — I built Browser Agent, an open-source Chrome extension that puts a chat agent in the side panel and lets it operate the page you're on (click, type, select, submit, scroll, navigate, screenshot).

A few things that might be interesting:
- Bring your own model: any OpenAI-compatible endpoint (OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio, …) or Anthropic's native Messages API, configured in `.env`.
- Local proxy keeps the API key out of the extension and only allows extension-origin CORS.
- A visible cursor overlay shows where it's about to act, with element highlights and labels — useful for demos and debugging.
- Plain Manifest V3 + vanilla JS, zero build step; the proxy is a small dependency-free Node file.
- Handles React inputs, open shadow DOM, inner scroll containers, and keeps screenshots clean.

Limitations: no confirmation gate yet for risky actions, iframes/closed shadow DOM aren't inspected, and it controls one tab per task. Feedback and PRs welcome.

Repo: https://github.com/smile-web-tech/browser-agent

## Reddit — r/LocalLLaMA draft

**Title:** I built a local Chrome side-panel browser agent that works with Ollama / any OpenAI-compatible model

**Body:**

Sharing an open-source Chrome extension I've been working on. It puts a small agent loop in the browser side panel: it snapshots the page, calls tools (click, type, select, scroll, navigate, screenshot), checks the result, and repeats.

- Works with Ollama / LM Studio / vLLM via their OpenAI-compatible endpoints — just set `LLM_BASE_URL` and `LLM_MODEL` in `.env`.
- Also supports hosted OpenAI-compatible APIs and Anthropic native.
- Key stays in a local Node proxy on 127.0.0.1; extension has no API key.
- Animated cursor overlay so you can see what it's doing on the page.
- No build step, MIT.

Demo GIF and setup are in the README: https://github.com/smile-web-tech/browser-agent

I'd love feedback on local-model reliability (tool calling is the main requirement) and which sites break the snapshot heuristic.

## Reddit — r/SideProject / r/webdev / r/opensource draft

**Title:** Open-source Chrome side-panel agent that automates the current tab (bring your own LLM)

**Body:**

I built Browser Agent — a side-panel chat that can actually operate the page you're on. It runs a simple observe → tool call → observe loop, with tools for clicking, typing, selects, scrolling, navigation, and screenshots.

What makes it a bit different:
- Any provider: OpenAI-compatible APIs or Anthropic, configured in one `.env` file.
- Local key handling (tiny Node proxy, loopback only).
- Visible cursor/highlight overlay so it's not a black box.
- Zero build step: MV3 + vanilla JS, MIT.

Quick start is 3 steps (copy `.env.example`, run `./start.sh`, load unpacked extension). Repo: https://github.com/smile-web-tech/browser-agent — feedback welcome.

## X / Twitter thread

1. I built an open-source Chrome side-panel agent that can actually use your browser: click, type, select, scroll, navigate, screenshot. Bring your own model — OpenAI-compatible or Anthropic. 🧵
2. It runs locally: a tiny Node proxy holds your API key on 127.0.0.1, and the extension is plain Manifest V3 with no build step.
3. Every action shows a visible cursor + highlight + label on the page, so you can watch what it's doing (and debug when a site is weird).
4. Works with OpenAI, OpenRouter, DeepSeek, Groq, Ollama, LM Studio, Anthropic, and more. Just set `LLM_BASE_URL` / `LLM_MODEL` in `.env`.
5. Light + dark mode, MIT licensed. If it's useful, a ⭐ helps: https://github.com/smile-web-tech/browser-agent

## LinkedIn post

I've been building Browser Agent, an open-source Chrome extension that adds an AI agent to your browser's side panel. It can read the current page and perform actions like clicking, typing, selecting, scrolling, navigating, and taking screenshots — using whichever model you want to connect (OpenAI-compatible APIs, Anthropic, or local models via Ollama/LM Studio).

It's intentionally small: vanilla Manifest V3 extension + a dependency-free local Node proxy that keeps your API key private. A visible cursor overlay shows every action on the page.

Repo (MIT): https://github.com/smile-web-tech/browser-agent — feedback and contributions welcome.

## Blog / dev.to post ideas

- "How I built a browser agent in a Chrome side panel (without a framework)"
- "Making DOM snapshots good enough for an LLM agent"
- "A visible cursor overlay for browser agents (shadow DOM + Web Animations, CSP-safe)"
- "One proxy, any model: OpenAI-compatible and Anthropic adapters in 100 lines"

Each post should include the demo GIF, a concrete task walkthrough, and a link to the repo.

## Awesome lists / directories

Open a small PR (follow each list's contributing rules first) adding Browser Agent to relevant sections:

- `awesome-chrome-extensions` (AI / productivity section)
- `awesome-browser-automation`
- `awesome-ai-agents`
- `awesome-llm-apps`
- `awesome-local-ai` / `awesome-ollama` (if applicable)
- Product Hunt (after a polished demo video + maybe a packaged build)

## Ongoing

- Reply to every issue/comment quickly in the first weeks.
- Label and keep a few "good first issue" tasks open.
- Post short clips of real tasks (form filling, QA checks, research) — specific use cases get shared more than generic announcements.
- Ship small releases with clear notes; ask users to share which provider/model they use.
