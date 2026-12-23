/*
 * ChatSpark browser code
 * Sections: 1) Helpers  2) Theme and sound  3) Screens  4) Messages
 *           5) Reply (tap and swipe)  6) Sending  7) Server events  8) Games
 *
 * Safety rule: user text is ALWAYS inserted with textContent, never innerHTML,
 * so nobody can inject code into your partner's browser.
 */

/* ===== 1) Helpers ===== */
const $ = (id) => document.getElementById(id);
const socket = io();

// Create an element: el('div', 'class-name', 'text')
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Browser storage can fail in private mode, so wrap it
const save = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const load = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

let inChat = false;
let searching = false;
let agreed = false;       // 18+ accepted (asked again on every visit)
let banned = false;
let replyTo = null;       // id of the message being replied to
let sending = false;

/* ===== 2) Theme and sound ===== */
function setTheme(name) {
  document.documentElement.dataset.theme = name;
  save('theme', name);
  $('themeMenu').hidden = true;
}
setTheme(load('theme') || 'dark');
$('btnTheme').onclick = () => { $('themeMenu').hidden = !$('themeMenu').hidden; };
document.querySelectorAll('[data-theme-name]').forEach((b) => {
  b.onclick = () => setTheme(b.dataset.themeName);
});

let muted = load('muted') === '1';
let audio = null;
const showSound = () => { $('btnSound').textContent = muted ? '🔕' : '🔔'; };
showSound();
$('btnSound').onclick = () => { muted = !muted; save('muted', muted ? '1' : '0'); showSound(); };

// A short beep made in code, so there is no sound file to download
function beep(freq = 660) {
  if (muted || !audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.08, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.18);
  osc.connect(gain).connect(audio.destination);
  osc.start();
  osc.stop(audio.currentTime + 0.2);
}
// Browsers only allow sound after the user touches the page
addEventListener('pointerdown', () => {
  try { audio = audio || new AudioContext(); audio.resume(); } catch {}
});

/* ===== 3) Screens ===== */
// mode: 'home', 'waiting', 'chat' or 'ended'
function showScreen(mode, title, text) {
  inChat = mode === 'chat';
  searching = mode === 'waiting';
  const chatting = mode === 'chat' || mode === 'ended';   // 'ended' keeps messages visible
  $('lobby').hidden = chatting;
  $('messages').hidden = !chatting;
  document.querySelector('footer').hidden = !chatting;
  // Ad networks such as AdSense do not allow ads on live private chat screens
  $('topAd').hidden = mode === 'chat';
  $('btnReport').disabled = !inChat;
  $('input').disabled = !inChat;
  $('btnSend').disabled = !inChat;
  $('lobby').classList.toggle('waiting', searching);
  if (title) $('lobbyTitle').textContent = title;
  if (text) $('lobbyText').textContent = text;
  $('btnStart').textContent = searching ? 'Cancel' : 'Start chatting';
  $('btnStart').disabled = banned;
}

function findStranger() {
  if (!agreed) return $('gate').showModal();
  if (banned) return;
  resetChat();
  showScreen('waiting', 'Looking for a stranger…', 'This can take a moment when few people are online.');
  socket.emit('find', { agreed: true });
}

$('btnStart').onclick = () => {
  if (searching) {
    socket.emit('stop');
    showScreen('home', 'Meet someone new', 'Anonymous text chat and mini-games. No sign-up. Adults only.');
  } else findStranger();
};
$('btnAgree').onclick = () => { agreed = true; $('gate').close(); findStranger(); };
$('btnDecline').onclick = () => $('gate').close();
$('btnNext').onclick = findStranger;

// Popups: [data-open="id"] opens, [data-close] closes
document.querySelectorAll('[data-open]').forEach((a) => {
  a.onclick = (e) => { e.preventDefault(); $(a.dataset.open).showModal(); };
});
document.querySelectorAll('[data-close]').forEach((b) => {
  b.onclick = () => b.closest('dialog').close();
});
$('btnReport').onclick = () => $('reportBox').showModal();
$('btnReportYes').onclick = () => { $('reportBox').close(); socket.emit('report'); };

const timers = {};
function flashNotice(id, message) {
  $(id).textContent = message;
  $(id).hidden = false;
  clearTimeout(timers[id]);
  timers[id] = setTimeout(() => { $(id).hidden = true; }, 4000);
}

// iPhone keyboards do not resize 100dvh, so follow the visible area ourselves
if (window.visualViewport) {
  visualViewport.addEventListener('resize', () => {
    if (visualViewport.scale > 1.01) return;   // user is pinch-zooming
    document.documentElement.style.setProperty('--app-height', visualViewport.height + 'px');
    scrollTo(0, 0);
    scrollDown();
  });
}

/* ===== 4) Messages ===== */
const list = $('messages');
const rows = new Map();    // message id -> row element (lives only on this page)
const unread = new Set();  // received but not yet seen

const scrollDown = () => { list.scrollTop = list.scrollHeight; };
const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 120;

// Erase everything about the previous chat
function resetChat() {
  list.textContent = '';
  rows.clear();
  unread.clear();
  cancelReply();
  $('input').value = '';
  $('typing').hidden = true;
  $('banner').hidden = true;
  resetGames();
}

function systemNote(text) {
  list.append(el('div', 'system', text));
  scrollDown();
}

function welcomeCard() {
  const card = el('div', 'welcome');
  card.append(el('b', '', '⚡ You are connected. Say hi!'), el('div', 'system', 'Stuck? Tap an icebreaker:'));
  ['Hi! How is your day going?', 'তোমার প্রিয় খাবার কী? 🍛', 'Tea or coffee? ☕'].forEach((line) => {
    const b = el('button', 'pill', line);
    b.onclick = () => { $('input').value = line; $('input').focus(); };
    card.append(b);
  });
  list.append(card);
}

// Draw one bubble. Returns the row so we can update its checkmark later.
function addMessage({ id, text, replyTo: quoted }, mine) {
  const stick = mine || nearBottom();
  const row = el('div', 'row-msg' + (mine ? ' mine' : ''));
  const bubble = el('div', 'bubble');

  const original = rows.get(quoted);
  if (original) {
    const q = el('button', 'quote', original.dataset.text);
    q.onclick = () => {
      original.scrollIntoView({ behavior: 'smooth', block: 'center' });
      original.classList.remove('flash');
      void original.offsetWidth;          // restart the animation
      original.classList.add('flash');
    };
    bubble.append(q);
  }

  const meta = el('div', 'meta', new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
  const ticks = el('span', 'ticks', mine ? ' 🕓' : '');
  meta.append(ticks);
  bubble.append(el('span', '', text), meta);

  const replyBtn = el('button', 'reply-btn', '↩');
  replyBtn.setAttribute('aria-label', 'Reply');
  row.append(bubble, replyBtn);
  row.dataset.text = text;
  row.dataset.who = mine ? 'You' : 'Stranger';

  const register = (realId) => {
    row.dataset.id = realId;
    rows.set(realId, row);
    replyBtn.onclick = () => startReply(row);
    enableSwipe(row);
  };
  if (id) register(id);
  else row.register = register;   // our own message gets its id from the server

  list.append(row);
  if (stick) scrollDown();
  return row;
}

/* ===== 5) Reply: tap the arrow, or swipe the bubble to the right ===== */
function startReply(row) {
  replyTo = Number(row.dataset.id);
  $('replyName').textContent = 'Replying to ' + row.dataset.who;
  $('replyText').textContent = row.dataset.text;
  $('replyBar').hidden = false;
  $('input').focus();
}
function cancelReply() {
  replyTo = null;
  $('replyBar').hidden = true;
}
$('replyCancel').onclick = cancelReply;

function enableSwipe(row) {
  let startX = 0, startY = 0, dx = 0, state = 'idle';
  row.addEventListener('touchstart', (e) => {
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    dx = 0;
    state = 'pending';
  }, { passive: true });

  row.addEventListener('touchmove', (e) => {
    const x = e.touches[0].clientX - startX;
    const y = e.touches[0].clientY - startY;
    // Decide once whether this is a swipe or a scroll
    if (state === 'pending' && Math.hypot(x, y) > 8) {
      state = x > Math.abs(y) ? 'swiping' : 'scrolling';
    }
    if (state !== 'swiping') return;
    row.classList.add('dragging');
    // Rubber band: after 60px the bubble moves much more slowly
    dx = Math.max(0, x < 60 ? x : 60 + (x - 60) * 0.2);
    row.style.transform = `translateX(${dx}px)`;
  }, { passive: true });

  const end = () => {
    row.classList.remove('dragging');
    row.style.transform = '';
    if (state === 'swiping' && dx > 50) {
      navigator.vibrate?.(15);
      startReply(row);
    }
    state = 'idle';
  };
  row.addEventListener('touchend', end);
  row.addEventListener('touchcancel', () => { state = 'idle'; end(); });
}

/* ===== 6) Sending, typing and read receipts ===== */
let typingTimer = null;
let isTyping = false;

function setTyping(value) {
  if (value !== isTyping) socket.emit('typing', { typing: value });
  isTyping = value;
}
$('input').oninput = () => {
  setTyping($('input').value !== '');
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => setTyping(false), 1500);
};
// Keep the phone keyboard open when tapping Send
$('btnSend').addEventListener('pointerdown', (e) => e.preventDefault());

$('form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text || !inChat || sending || !socket.connected) return;
  sending = true;                      // one at a time keeps the order right
  const quoted = replyTo;
  const row = addMessage({ text, replyTo: quoted }, true);
  $('input').value = '';
  cancelReply();
  setTyping(false);

  socket.timeout(8000).emit('message', { text, replyTo: quoted }, (err, res) => {
    sending = false;
    if (!row.isConnected) return;      // the chat was already cleared
    if (!err && res.ok) {
      row.register(res.id);
      const ticks = row.querySelector('.ticks');
      if (ticks.textContent === ' 🕓') ticks.textContent = ' ✓';
      return;
    }
    row.remove();                      // blocked or failed: take the bubble back
    const error = err ? 'timeout' : res.error;
    if (error === 'personal-info') {
      flashNotice('banner', '⚠️ Privacy Alert: Sharing phone numbers, links, or personal info is blocked!');
    } else if (error === 'slang') {
      flashNotice('toast', `⚠️ Warning (${res.strikes}/${res.max}): Slang or abusive language is strictly prohibited!`);
    } else if (error === 'too-fast') {
      flashNotice('toast', 'Slow down a little.');
      $('input').value = text;
    } else {
      flashNotice('toast', 'Message not sent.');
      $('input').value = text;
    }
  });
};

// Mark messages as read only when the page is actually visible
function sendReads() {
  if (document.hidden) return;
  unread.forEach((id) => socket.emit('read', { id }));
  unread.clear();
}
document.addEventListener('visibilitychange', sendReads);

/* ===== 7) Server events ===== */
socket.on('online', (n) => { $('online').textContent = n; });
socket.on('waiting', () => {});
socket.on('slow-down', () => {
  showScreen('home', 'Too many tries', 'Wait a few seconds, then start again.');
});

socket.on('matched', () => {
  resetChat();
  sending = false;
  showScreen('chat');
  welcomeCard();
  beep(880);
});

socket.on('message', (msg) => {
  $('typing').hidden = true;
  addMessage(msg, false);
  socket.emit('delivered', { id: msg.id });
  unread.add(msg.id);
  sendReads();
  beep();
});

function setTicks(id, symbol, isRead) {
  const ticks = rows.get(id)?.querySelector('.ticks');
  if (!ticks || ticks.classList.contains('read')) return;
  ticks.textContent = symbol;
  ticks.classList.toggle('read', isRead);
}
socket.on('delivered', ({ id }) => setTicks(id, ' ✓✓', false));
socket.on('read', ({ id }) => setTicks(id, ' ✓✓', true));
socket.on('typing', (value) => { $('typing').hidden = !value; });

function endChat(note) {
  if (!inChat) return;
  showScreen('ended');
  $('typing').hidden = true;
  cancelReply();
  resetGames();
  closeGames();
  systemNote(note);
}
socket.on('partner-left', ({ reason }) => {
  endChat(reason === 'left' ? 'Stranger left. Tap Next to meet someone new.'
    : 'This chat was ended. Tap Next to continue.');
});
socket.on('reported', () => {
  showScreen('home', 'Reported and blocked', 'Thanks. You can start a new chat.');
  resetChat();
  closeGames();
});

function showBanned(until) {
  banned = true;
  resetChat();
  closeGames();
  $('gate').close();
  const when = until ? new Date(until).toLocaleString() : 'tomorrow';
  showScreen('home', '⛔ You are blocked', `Your connection is banned until ${when} for abuse or a user report.`);
}
socket.on('banned', ({ until }) => showBanned(until));
socket.on('connect_error', (err) => {
  if (err.message === 'banned') showBanned(err.data?.until);
  else flashNotice('toast', 'Cannot reach the server. Retrying…');
});
socket.on('connect', () => {
  if (banned) { banned = false; showScreen('home', 'Meet someone new', 'Welcome back.'); }
});
socket.on('disconnect', () => {
  sending = false;
  if (banned) return;
  if (inChat) endChat('Connection lost. Tap Next to reconnect.');
  else if (searching) showScreen('home', 'Connection lost', 'Tap start to try again.');
});

/* ===== 8) Games ===== */
const openGames = () => { $('games').classList.add('open'); };
function closeGames() { $('games').classList.remove('open'); }

$('btnGames').onclick = () => {
  if (!inChat) return flashNotice('toast', 'Start a chat first, then play together.');
  $('games').classList.toggle('open');
};
$('gamesClose').onclick = closeGames;

function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  ['tod', 'ttt', 'wyr'].forEach((t) => { $('tab-' + t).hidden = t !== name; });
}
document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

// If the panel is closed, tell the player in the chat that something happened
function gameAlert(text) {
  if ($('games').classList.contains('open')) return;
  systemNote(`🎮 ${text} (tap the controller)`);
  beep(520);
}

/* --- Truth or Dare --- */
document.querySelectorAll('[data-tod]').forEach((b) => {
  b.onclick = () => socket.emit('tod:draw', { type: b.dataset.tod });
});
socket.on('tod:card', ({ id, type, text, byYou }) => {
  const card = $('todCard');
  card.textContent = `${type === 'dare' ? '🔥 Dare' : '💬 Truth'} for ${byYou ? 'you' : 'Stranger'}: ${text}`;
  card.classList.remove('deal');
  void card.offsetWidth;
  card.classList.add('deal');

  // Put the question in the chat too, so both can reply to it
  const row = addMessage({ id, text: card.textContent }, false);
  row.dataset.who = 'Truth or Dare';
  $('todAnswer').hidden = !byYou;      // only the person who was asked
  $('todAnswer').onclick = () => {
    closeGames();
    startReply(row);                   // quote the question above the input box
    $('todAnswer').hidden = true;
  };
  beep(520);
});

/* --- Tic-Tac-Toe --- */
const cells = Array.from({ length: 9 }, (_, i) => {
  const b = el('button');
  b.setAttribute('aria-label', 'Cell ' + (i + 1));
  b.onclick = () => socket.emit('ttt:move', { cell: i });
  b.disabled = true;
  $('board').append(b);
  return b;
});
$('tttStart').onclick = () => socket.emit('ttt:start');
let lastBoard = '';
socket.on('ttt', (t) => {
  t.board.forEach((v, i) => {
    cells[i].textContent = v;
    cells[i].disabled = !t.yourTurn || v !== '';
  });
  $('tttStatus').textContent = !t.winner
    ? (t.yourTurn ? `Your turn (${t.mark})` : `Stranger's turn. You are ${t.mark}.`)
    : t.winner === 'draw' ? "It's a draw 🤝" : t.winner === t.mark ? 'You win! 🎉' : 'Stranger wins.';
  $('tttScore').textContent = `You ${t.score.you} · Stranger ${t.score.them} · Draws ${t.score.draws}`;
  if (t.board.join() !== lastBoard) gameAlert('Tic-Tac-Toe updated');
  lastBoard = t.board.join();
});

/* --- Would You Rather --- */
let wyrButtons = [];
$('wyrNew').onclick = () => socket.emit('wyr:new');
socket.on('wyr:question', ({ options }) => {
  $('wyrStatus').textContent = 'Would you rather… (your pick is secret)';
  $('wyrNew').disabled = true;
  $('wyrOptions').textContent = '';
  wyrButtons = options.map((label, i) => {
    const b = el('button', '', label);
    b.onclick = () => {
      socket.emit('wyr:pick', { choice: i });
      b.classList.add('chosen');
      wyrButtons.forEach((x) => { x.disabled = true; });
      $('wyrStatus').textContent = 'Locked in. Waiting for Stranger…';
    };
    $('wyrOptions').append(b);
    return b;
  });
  gameAlert('Would You Rather: new question');
});
socket.on('wyr:partner-picked', () => {
  if (!wyrButtons.some((b) => b.disabled)) $('wyrStatus').textContent = 'Stranger has picked. Your turn!';
});
socket.on('wyr:reveal', ({ you, them }) => {
  wyrButtons.forEach((b, i) => {
    b.disabled = true;
    b.classList.toggle('chosen', i === you);
    const who = [i === you && 'You', i === them && 'Stranger'].filter(Boolean).join(' + ');
    if (who) b.append(el('small', '', who));
  });
  $('wyrStatus').textContent = you === them ? 'It’s a match! 🎉' : 'Different picks. Ask why!';
  $('wyrNew').disabled = false;
  if (you === them) confetti();
  gameAlert(you === them ? 'You two matched!' : 'Choices revealed');
});

function confetti() {
  for (let i = 0; i < 30; i++) {
    const piece = el('span', 'confetti', ['🎉', '✨', '💜', '⚡'][i % 4]);
    piece.style.left = Math.random() * 100 + 'vw';
    piece.style.animationDelay = Math.random() * 0.5 + 's';
    piece.onanimationend = () => piece.remove();
    document.body.append(piece);
  }
}

function resetGames() {
  $('todAnswer').hidden = true;
  $('todCard').textContent = 'Pick one. You will both see the card.';
  cells.forEach((c) => { c.textContent = ''; c.disabled = true; });
  lastBoard = '';
  $('tttStatus').textContent = 'Start a round with your stranger.';
  $('tttScore').textContent = '';
  $('wyrStatus').textContent = 'Answer secretly. Choices show when you both pick.';
  $('wyrOptions').textContent = '';
  $('wyrNew').disabled = false;
  wyrButtons = [];
}

showScreen('home');
