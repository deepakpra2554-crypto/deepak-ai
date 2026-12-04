# Deepak AI: an NVIDIA-powered chatbot in a WhatsApp-style chat

A chat assistant that lives in a messaging-app interface. Unlike a plain chatbot, it is **agentic**: it decides when to use tools, runs them, reads the results, and keeps going until the task is done.

## Run it

```bash
npm install
cp .env.example .env
npm start
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp`. Add your NVIDIA API key to `NVIDIA_API_KEY` in `.env`, then open http://localhost:3000. Without a key, the UI still opens, but chat replies stay disabled until a key is configured and the server is restarted. Keep API keys private: do not paste them into chat or commit them.

Requires Node 22+.

## What it can do

| Tool | Example |
|---|---|
| `get_weather` (Open-Meteo, no key) | "Do I need an umbrella in Pune tomorrow?" |
| `fetch_url` | "Summarise https://example.com/article" |
| `calculator` | "18% of 2,450 plus 75", "5 km to miles" |
| `get_datetime` | "What time is it in Tokyo?" |
| `save_note` / `list_notes` / `delete_note` | "Save a note: wifi password is …" |
| `set_reminder` | "Remind me to call mum in 10 minutes" |

It chains tools: "Check the weather in Delhi and remind me in 5 minutes to carry an umbrella if it will rain."

## How it works

```
Browser (public/)  ──POST /api/chat──▶  server.js  agent loop
   ▲  SSE stream: text / tool / done        │
   └────────────────────────────────────────┤ 1. send conversation + tool schemas to NVIDIA
                                            │ 2. NVIDIA replies with text and/or tool calls
                                            │ 3. run tools (tools.js) in parallel
                                            │ 4. feed results back until the task is done
```

- `server.js`: the agent loop and streaming endpoint (`MAX_STEPS` caps the rounds).
- `tools.js`: tool schemas and handlers. **To add a skill, add a schema + a handler.**
- `public/`: the chat UI (no build step). Chats are stored in the browser's localStorage.
- `data/`: notes and reminders, stored as JSON per browser (`clientId`).

## Configuration (`.env`)

- `NVIDIA_API_KEY`: required; create an API key from NVIDIA's API catalog at https://build.nvidia.com/
- `NVIDIA_MODEL`: defaults to `nvidia/nemotron-3.5-lightning-30b-a3b`
- `NVIDIA_API_URL`: defaults to `https://integrate.api.nvidia.com/v1/chat/completions`
- `PORT`, `MAX_STEPS`

The NVIDIA integration does not include live web search. The other tools, including weather, calculator, URL reading, notes, and reminders, remain available.

## Notes

- Your API key stays on the server and is never sent to the browser.
- `fetch_url` blocks localhost and private-network addresses.
- This is a starter, not production. Before exposing it publicly, add authentication, rate limiting, and a real database for notes and reminders.
- Reminders show up in the chat while the page is open (polled every 15 s).
