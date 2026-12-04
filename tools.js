// Tools the agent can call. Each has a schema (for the model) and a handler (run on the server).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluate } from 'mathjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });

const readJSON = (f, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return fallback; }
};
const writeJSON = (f, v) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(v, null, 2));

/* ---------- schemas ---------- */
export const toolSchemas = [
  {
    name: 'get_datetime',
    description: 'Get the current date and time, optionally in a specific IANA timezone (e.g. "Asia/Kolkata").',
    input_schema: {
      type: 'object',
      properties: { timezone: { type: 'string', description: 'IANA timezone. Defaults to UTC.' } }
    }
  },
  {
    name: 'calculator',
    description: 'Evaluate a math expression exactly. Supports units, e.g. "5 km to miles", "sqrt(2)*3", "12% of 850".',
    input_schema: {
      type: 'object',
      properties: { expression: { type: 'string' } },
      required: ['expression']
    }
  },
  {
    name: 'get_weather',
    description: 'Get current weather and a 3-day forecast for a city.',
    input_schema: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name, e.g. "Mumbai"' } },
      required: ['city']
    }
  },
  {
    name: 'fetch_url',
    description: 'Download a web page and return its readable text (truncated). Use to read a link the user shares or a search result.',
    input_schema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url']
    }
  },
  {
    name: 'save_note',
    description: 'Save a note or fact for the user so it can be recalled later.',
    input_schema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text']
    }
  },
  {
    name: 'list_notes',
    description: "List the user's saved notes.",
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'delete_note',
    description: 'Delete a saved note by its id (use list_notes first to find the id).',
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id']
    }
  },
  {
    name: 'set_reminder',
    description: 'Set a reminder that will pop up in the chat after a number of minutes.',
    input_schema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        minutes_from_now: { type: 'number', description: 'Minutes until the reminder fires' }
      },
      required: ['message', 'minutes_from_now']
    }
  }
];

/* ---------- helpers ---------- */
function isPrivateHost(host) {
  return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1)/i.test(host);
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

const WMO = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 80: 'Rain showers', 81: 'Rain showers', 82: 'Violent showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail'
};

/* ---------- handlers ---------- */
export const handlers = {
  async get_datetime({ timezone }) {
    const tz = timezone || 'UTC';
    try {
      const now = new Date();
      return `${now.toLocaleString('en-US', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' })} (${tz})`;
    } catch {
      return `Unknown timezone "${tz}". Current UTC time: ${new Date().toISOString()}`;
    }
  },

  async calculator({ expression }) {
    try {
      const r = evaluate(String(expression).replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/gi, '($1/100)*$2'));
      return String(typeof r === 'object' && r?.toString ? r.toString() : r);
    } catch (e) {
      return `Could not evaluate: ${e.message}`;
    }
  },

  async get_weather({ city }) {
    const geo = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`)).json();
    const g = geo.results?.[0];
    if (!g) return `Couldn't find a place called "${city}".`;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=3&timezone=auto`;
    const w = await (await fetch(url)).json();
    const c = w.current;
    const days = w.daily.time.map((d, i) =>
      `${d}: ${WMO[w.daily.weather_code[i]] || 'n/a'}, ${w.daily.temperature_2m_min[i]}–${w.daily.temperature_2m_max[i]}°C, rain chance ${w.daily.precipitation_probability_max[i]}%`);
    return `${g.name}, ${g.country}\nNow: ${WMO[c.weather_code] || 'n/a'}, ${c.temperature_2m}°C (feels ${c.apparent_temperature}°C), humidity ${c.relative_humidity_2m}%, wind ${c.wind_speed_10m} km/h\n${days.join('\n')}`;
  },

  async fetch_url({ url }) {
    let u;
    try { u = new URL(url); } catch { return 'Invalid URL.'; }
    if (!/^https?:$/.test(u.protocol) || isPrivateHost(u.hostname)) return 'That URL is not allowed.';
    const res = await fetch(u, { headers: { 'User-Agent': 'AskAI/1.0' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return `Request failed: HTTP ${res.status}`;
    const type = res.headers.get('content-type') || '';
    const body = await res.text();
    const text = type.includes('html') ? htmlToText(body) : body;
    return text.slice(0, 7000) + (text.length > 7000 ? '\n…[truncated]' : '');
  },

  async save_note({ text }, ctx) {
    const all = readJSON('notes.json', {});
    const list = (all[ctx.clientId] ||= []);
    const note = { id: Math.random().toString(36).slice(2, 8), text, created: new Date().toISOString() };
    list.push(note);
    writeJSON('notes.json', all);
    return `Saved note ${note.id}.`;
  },

  async list_notes(_, ctx) {
    const list = readJSON('notes.json', {})[ctx.clientId] || [];
    return list.length ? list.map(n => `[${n.id}] ${n.text} (${n.created.slice(0, 10)})`).join('\n') : 'No notes saved yet.';
  },

  async delete_note({ id }, ctx) {
    const all = readJSON('notes.json', {});
    const list = all[ctx.clientId] || [];
    const next = list.filter(n => n.id !== id);
    if (next.length === list.length) return `No note with id ${id}.`;
    all[ctx.clientId] = next;
    writeJSON('notes.json', all);
    return `Deleted note ${id}.`;
  },

  async set_reminder({ message, minutes_from_now }, ctx) {
    const mins = Math.max(0, Number(minutes_from_now) || 0);
    const all = readJSON('reminders.json', {});
    (all[ctx.clientId] ||= []).push({
      id: Math.random().toString(36).slice(2, 8),
      message,
      due: Date.now() + mins * 60000
    });
    writeJSON('reminders.json', all);
    return `Reminder set for ${mins} minute(s) from now.`;
  }
};

/** Pop reminders that are due for a client. */
export function takeDueReminders(clientId) {
  const all = readJSON('reminders.json', {});
  const list = all[clientId] || [];
  const now = Date.now();
  const due = list.filter(r => r.due <= now);
  if (due.length) {
    all[clientId] = list.filter(r => r.due > now);
    writeJSON('reminders.json', all);
  }
  return due;
}

/** Short human label for the UI while a tool runs. */
export const toolLabels = {
  get_datetime: 'Checking the time',
  calculator: 'Calculating',
  get_weather: 'Checking the weather',
  fetch_url: 'Reading the page',
  save_note: 'Saving a note',
  list_notes: 'Looking at your notes',
  delete_note: 'Deleting a note',
  set_reminder: 'Setting a reminder',
  web_search: 'Searching the web'
};
