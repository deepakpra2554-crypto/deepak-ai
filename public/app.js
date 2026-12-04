/* Deepak AI front end. Chats live in localStorage; the server runs the agent loop. */
const $ = s => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

const store = {
  get chats() { try { return JSON.parse(localStorage.getItem('askai.chats')) || []; } catch { return []; } },
  set chats(v) { localStorage.setItem('askai.chats', JSON.stringify(v)); },
  get clientId() {
    let id = localStorage.getItem('askai.clientId');
    if (!id) { id = crypto.randomUUID(); localStorage.setItem('askai.clientId', id); }
    return id;
  }
};

let chats = store.chats;
let activeId = localStorage.getItem('askai.active');
let busy = false;

const SUGGESTIONS = [
  "What's the weather in Tokyo this weekend?",
  'Latest news about space exploration',
  'Remind me to stretch in 2 minutes',
  'What is 18% of 2,450 plus 75?',
  'Save a note: wifi password is sunflower42'
];

/* ---------- markdown (small, safe) ---------- */
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function md(src) {
  const blocks = [];
  let t = esc(src).replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _l, code) => { blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`); return `\u0000${blocks.length - 1}\u0000`; });
  const inline = s => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_]+)_(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(`<${list.t}>${list.items.join('')}</${list.t}>`); list = null; } };
  for (const line of t.split('\n')) {
    const ul = line.match(/^\s*[-*•]\s+(.*)/), ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    if (ul || ol) {
      const tag = ul ? 'ul' : 'ol';
      if (!list || list.t !== tag) { flush(); list = { t: tag, items: [] }; }
      list.items.push(`<li>${inline((ul || ol)[1])}</li>`);
    } else {
      flush();
      if (line.trim()) out.push(/^\u0000\d+\u0000$/.test(line.trim()) ? line.trim() : `<p>${inline(line)}</p>`);
    }
  }
  flush();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
}

/* ---------- chats ---------- */
function newChat() {
  const c = { id: crypto.randomUUID(), title: 'New chat', messages: [], updated: Date.now() };
  chats.unshift(c); save(); open(c.id);
}
const current = () => chats.find(c => c.id === activeId);
function save() { store.chats = chats; }
const fmtTime = ts => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function fmtDay(ts) {
  const d = new Date(ts), n = new Date();
  if (d.toDateString() === n.toDateString()) return 'Today';
  const y = new Date(n - 864e5);
  return d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { dateStyle: 'medium' });
}

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const ul = $('#chatList'); ul.innerHTML = '';
  chats.filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => m.content.toLowerCase().includes(q)))
    .forEach(c => {
      const last = c.messages[c.messages.length - 1];
      const li = el('li', 'chat-item' + (c.id === activeId ? ' active' : ''));
      li.innerHTML = `<div class="diya-icon" aria-hidden="true">🪔</div><div class="meta"><div class="row"><span class="name"></span><span class="time"></span></div><div class="preview"></div></div><button class="del" title="Delete" aria-label="Delete chat">✕</button>`;
      li.querySelector('.name').textContent = c.title;
      li.querySelector('.time').textContent = last ? fmtTime(last.ts || c.updated) : '';
      li.querySelector('.preview').textContent = last ? last.content.replace(/[*_`#]/g, '') : 'Ask me anything';
      li.onclick = e => { if (e.target.closest('.del')) { del(c.id); } else open(c.id); };
      ul.appendChild(li);
    });
}
function del(id) {
  chats = chats.filter(c => c.id !== id); save();
  if (activeId === id) { activeId = chats[0]?.id; if (!activeId) return newChat(); }
  open(activeId, false);
}

function open(id, slide = true) {
  activeId = id; localStorage.setItem('askai.active', id);
  if (slide) $('#app').classList.add('in-thread');
  renderList(); renderMessages(); renderSuggestions();
  $('#input').focus({ preventScroll: true });
}

function renderMessages() {
  const box = $('#messages'); box.innerHTML = '';
  const c = current();
  if (!c || !c.messages.length) {
    box.appendChild(el('div', 'empty', `<div class="diya-icon" aria-hidden="true">🪔</div><h2>Deepak AI</h2><p>Your assistant in the chat list. It can search the web, check weather, do maths, save notes and set reminders.</p>`));
    return;
  }
  let lastDay = '', prev = null;
  c.messages.forEach(m => {
    const day = fmtDay(m.ts || c.updated);
    if (day !== lastDay) { box.appendChild(el('div', 'day', day)); lastDay = day; prev = null; }
    box.appendChild(bubble(m, prev === m.role));
    prev = m.role;
  });
  box.scrollTop = box.scrollHeight;
}

function bubble(m, same) {
  const b = el('div', `bubble ${m.role === 'user' ? 'me' : 'ai'}${same ? ' same' : ''}${m.error ? ' error' : ''}`);
  if (m.role === 'user') b.innerHTML = `<p>${esc(m.content).replace(/\n/g, '<br>')}</p>`;
  else b.innerHTML = md(m.content);
  b.appendChild(el('span', 'stamp', fmtTime(m.ts || Date.now())));
  return b;
}

function renderSuggestions() {
  const s = $('#suggestions'); s.innerHTML = '';
  const c = current();
  if (c && c.messages.length) return;
  SUGGESTIONS.slice(0, 4).forEach(t => {
    const b = el('button'); b.type = 'button'; b.textContent = t;
    b.onclick = () => send(t);
    s.appendChild(b);
  });
}

/* ---------- sending + streaming ---------- */
async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  const c = current();
  c.messages.push({ role: 'user', content: text, ts: Date.now() });
  if (c.title === 'New chat') c.title = text.slice(0, 34);
  c.updated = Date.now(); save();
  $('#input').value = ''; autosize();
  renderList(); renderMessages(); renderSuggestions();

  busy = true; setStatus(true);
  const box = $('#messages');
  const live = el('div', 'bubble ai');
  const toolsEl = el('div', 'tools'); toolsEl.hidden = true;
  const bodyEl = el('div', 'body', '<span class="typing"><span></span><span></span><span></span></span>');
  live.append(toolsEl, bodyEl);
  box.appendChild(live); box.scrollTop = box.scrollHeight;

  let answer = '', failed = false;
  const chips = {};
  const pin = () => { if (box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight; };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: store.clientId, messages: c.messages.map(({ role, content }) => ({ role, content })) })
    });
    if (!res.ok) {
      let message = 'Server error ' + res.status;
      try {
        const data = await res.json();
        if (typeof data.error === 'string') message = data.error;
      } catch { /* keep the HTTP status message for non-JSON errors */ }
      throw new Error(message);
    }
    if (!res.body) throw new Error('Server response did not include a stream.');

    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /event: (.*)/.exec(raw)?.[1], data = JSON.parse(/data: (.*)/.exec(raw)?.[1] || '{}');
        if (ev === 'text') { answer += data.delta; bodyEl.innerHTML = md(answer); pin(); }
        else if (ev === 'tool') {
          toolsEl.hidden = false;
          let chip = chips[data.id];
          if (!chip) { chip = chips[data.id] = el('span', 'tool running', '<i></i><span></span>'); toolsEl.appendChild(chip); }
          chip.className = 'tool ' + data.status;
          chip.lastChild.textContent = data.label + (data.status === 'running' ? '…' : '');
          if (!answer) bodyEl.innerHTML = '';
          pin();
        }
        else if (ev === 'error') throw new Error(data.message);
      }
    }
  } catch (err) {
    failed = true;
    answer = `Couldn't get a reply: ${err.message}`;
  }

  c.messages.push({ role: 'assistant', content: answer || '(no reply)', ts: Date.now(), error: failed });
  c.updated = Date.now(); save();
  busy = false; setStatus(false);
  renderList(); renderMessages();
}

function setStatus(on) {
  const s = $('#status'); s.textContent = on ? 'typing…' : 'online'; s.classList.toggle('busy', on);
  $('#send').disabled = on;
}

/* ---------- reminders (polled) ---------- */
async function pollReminders() {
  try {
    const { due } = await (await fetch('/api/reminders?clientId=' + store.clientId)).json();
    due.forEach(r => {
      const c = current(); if (!c) return;
      c.messages.push({ role: 'assistant', content: `⏰ **Reminder:** ${r.message}`, ts: Date.now() });
      save(); renderMessages(); renderList();
      if ('Notification' in window && Notification.permission === 'granted') new Notification('Deepak AI reminder', { body: r.message });
    });
  } catch { /* offline: try again next tick */ }
}
setInterval(pollReminders, 15000);

/* ---------- wiring ---------- */
function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }
$('#input').addEventListener('input', autosize);
$('#input').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', e => {
  e.preventDefault();
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  send($('#input').value);
});
$('#newChat').onclick = newChat;
$('#back').onclick = () => $('#app').classList.remove('in-thread');
$('#search').addEventListener('input', renderList);
$('#clear').onclick = () => { const c = current(); if (c && !busy && confirm('Clear this chat?')) { c.messages = []; c.title = 'New chat'; save(); open(c.id, false); } };

if (!chats.length) newChat();
else open(chats.find(c => c.id === activeId)?.id || chats[0].id, false);
