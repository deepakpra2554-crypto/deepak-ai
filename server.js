import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { toolSchemas, handlers, takeDueReminders, toolLabels } from './tools.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MODEL = process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b';
const API_URL = process.env.NVIDIA_API_URL || 'https://integrate.api.nvidia.com/v1/chat/completions';
const API_KEY = process.env.NVIDIA_API_KEY?.trim();
const MAX_STEPS = Number(process.env.MAX_STEPS) || 8;
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const tools = toolSchemas.map(({ name, description, input_schema }) => ({
  type: 'function',
  function: { name, description, parameters: input_schema }
}));

const systemPrompt = () => `You are "Deepak AI", a friendly assistant living inside a messaging app, like a smart contact in someone's chat list.

Style:
- Write like a helpful friend texting: short, warm, clear. Lead with the answer.
- Keep replies compact. Use short paragraphs; use lists only when they really help. Light markdown is fine (**bold**, \`code\`, lists).
- Match the user's language.

Agent behaviour:
- You can use tools: reading URLs, weather, calculator, date/time, notes, and reminders.
- Use tools whenever they give a better answer than guessing (live weather, exact maths, saving or recalling things). Chain several tools when a task needs it.
- You do not have live web search. If asked for current news or facts that may have changed, say you cannot verify them live; the user can share a link for you to read.
- If a request is ambiguous, make a sensible assumption and say so, rather than asking many questions.
- After setting a reminder or saving a note, confirm briefly.
- Never invent facts from tool results. If a tool fails, say so and try another approach.

Current UTC time: ${new Date().toISOString()}.`;

/* ---------- Server-Sent Events helpers ---------- */
function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/* ---------- The agent loop ---------- */
async function requestCompletion(convo, signal, send) {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: MODEL,
      messages: convo,
      tools,
      tool_choice: 'auto',
      max_tokens: 2048,
      stream: true
    }),
    signal
  });

  if (!response.ok) {
    const body = await response.text();
    let detail = body;
    try {
      const error = JSON.parse(body);
      detail = error.error?.message || error.detail || body;
    } catch {}
    throw new Error(`NVIDIA API request failed (${response.status}): ${detail || response.statusText}`);
  }
  if (!response.body) throw new Error('NVIDIA API returned an empty response stream.');

  let content = '';
  let buffer = '';
  const toolCalls = new Map();
  const decoder = new TextDecoder();

  const consumeFrame = frame => {
    const data = frame.split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .join('\n');
    if (!data || data === '[DONE]') return;

    const payload = JSON.parse(data);
    if (payload.error) throw new Error(payload.error.message || JSON.stringify(payload.error));
    const delta = payload.choices?.[0]?.delta;
    if (typeof delta?.content === 'string') {
      content += delta.content;
      send('text', { delta: delta.content });
    }

    for (const update of delta?.tool_calls || []) {
      const index = Number.isInteger(update.index) ? update.index : 0;
      const call = toolCalls.get(index) || {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' }
      };
      if (update.id) call.id = update.id;
      if (update.function?.name) call.function.name += update.function.name;
      if (update.function?.arguments) call.function.arguments += update.function.arguments;
      toolCalls.set(index, call);
    }
  };

  for await (const chunk of response.body) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      consumeFrame(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeFrame(buffer);

  return { content, toolCalls: [...toolCalls.values()] };
}

async function runAgent({ messages, clientId, send, signal }) {
  const convo = [
    { role: 'system', content: systemPrompt() },
    ...messages.map(({ role, content }) => ({ role, content }))
  ];

  for (let step = 0; step < MAX_STEPS; step++) {
    const { content, toolCalls } = await requestCompletion(convo, signal, send);
    const calls = toolCalls.map((call, index) => ({
      ...call,
      id: call.id || `tool-${step}-${index}`
    }));
    if (!calls.length) return;
    convo.push({ role: 'assistant', content: content || null, tool_calls: calls });

    const toolMessages = await Promise.all(calls.map(async call => {
      const id = call.id;
      const name = call.function.name || 'unknown';
      send('tool', { id, name, label: toolLabels[name] || name, status: 'running' });
      let content, isError = false;
      try {
        const fn = handlers[name];
        if (!fn) throw new Error(`Unknown tool ${name}`);
        const args = JSON.parse(call.function.arguments || '{}');
        content = await fn(args, { clientId });
      } catch (err) {
        content = `Tool error: ${err?.message || String(err)}`;
        isError = true;
      }
      send('tool', { id, name, label: toolLabels[name] || name, status: isError ? 'error' : 'done' });
      return { role: 'tool', tool_call_id: id, content: String(content) };
    }));
    convo.push(...toolMessages);
  }
  send('text', { delta: '\n\n_(I hit my step limit on that one. Ask me to continue and I will.)_' });
}

/* ---------- Routes ---------- */
app.post('/api/chat', async (req, res) => {
  const { messages, clientId = 'anon' } = req.body || {};
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'messages required' });
  if (!API_KEY) {
    return res.status(503).json({ error: 'Chatbot is not configured. Add NVIDIA_API_KEY to the project .env file and restart the server.' });
  }

  // Only trust plain role/content text from the browser
  const clean = messages
    .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-40)
    .map(m => ({ role: m.role, content: m.content }));

  const send = sse(res);
  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());

  try {
    await runAgent({ messages: clean, clientId: String(clientId).slice(0, 64), send, signal: ctrl.signal });
    send('done', {});
  } catch (err) {
    if (!ctrl.signal.aborted) {
      console.error(err);
      send('error', { message: err?.error?.error?.message || err.message || 'Something went wrong.' });
    }
  } finally {
    res.end();
  }
});

app.get('/api/reminders', (req, res) => {
  res.json({ due: takeDueReminders(String(req.query.clientId || 'anon').slice(0, 64)) });
});

app.listen(PORT, () => {
  console.log(`\n✔ Deepak AI running at http://localhost:${PORT}  (NVIDIA model: ${MODEL})\n`);
  if (!API_KEY) console.warn('⚠ Missing NVIDIA_API_KEY. The UI is available, but chat replies are disabled until configured.\n');
});
