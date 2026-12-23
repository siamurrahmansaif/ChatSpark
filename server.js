/*
 * ChatSpark server
 * ----------------
 * Express serves the files in /public. Socket.io carries the live traffic.
 *
 * PRIVACY: there is no database and no chat logging. Messages are checked,
 * passed to the other person and forgotten. We only keep small things in RAM
 * (who is paired with whom, game boards, strikes, bans). A restart clears all.
 *
 * Sections: 1) Settings  2) Word lists  3) Moderation  4) Bans
 *           5) Web server  6) Chat  7) Games
 */
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

/* ===================== 1) SETTINGS (change freely) ===================== */
const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = 500;
const MAX_STRIKES = 3;                        // slang attempts before a ban
const BAN_MS = 24 * 60 * 60 * 1000;           // 24 hours
const MAX_CONNECTIONS_PER_IP = 20;            // mobile networks share IPs, keep generous

/* ===================== 2) WORD LISTS (edit freely) ===================== */
// Whole words (or phrases) only, so "class" is not blocked because of "ass".
// Add new words in lowercase. Watch for words that also have innocent meanings.
const BAD_WORDS = [
  // English
  'fuck', 'fucking', 'fucker', 'fuk', 'fck', 'motherfucker', 'shit', 'bitch', 'bastard',
  'asshole', 'dick', 'pussy', 'cunt', 'slut', 'whore', 'porn', 'nude', 'nudes', 'boobs',
  'penis', 'vagina', 'rape', 'nigger', 'nigga', 'faggot', 'retard', 'stfu', 'kys',
  // Banglish
  'bal', 'baal', 'sudi', 'chudi', 'chuda', 'choda', 'chod', 'chudir', 'chudmarani',
  'khanki', 'khankir', 'magi', 'magir', 'bokachoda', 'madarchod', 'madarchud',
  'bainchod', 'banchod', 'behenchod', 'bhosdike', 'chutiya', 'gandu', 'harami',
  'haramjada', 'haramzada', 'shuorer bacha', 'shuorer baccha', 'kuttar bacha',
  'kuttar baccha', 'khankir pola', 'tor mayre',
  // বাংলা
  'বাল', 'চুদি', 'চোদা', 'চুদা', 'চোদ', 'খানকি', 'খানকির', 'মাগি', 'মাগী', 'বোকাচোদা',
  'মাদারচোদ', 'বাইনচোদ', 'হারামি', 'হারামজাদা', 'শুয়োরের বাচ্চা', 'কুত্তার বাচ্চা',
];

/* ===================== 3) MODERATION ===================== */
// Turn Bangla digits (০-৯) into 0-9 and strip invisible characters.
function normalize(text) {
  return text
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .toLowerCase();
}

const PERSONAL_INFO_PATTERNS = [
  // Phone numbers: 9 or more digits, even with spaces, dashes, dots or brackets
  /(?:\d[\s\-._()*\/,]*){9,}/,
  // "zero one seven ..." spelled out
  /(?:(?:zero|one|two|three|four|five|six|seven|eight|nine)[\s\-,]*){7,}/,
  // Email, including "name (at) site dot com"
  /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\])\s*[a-z0-9-]+\s*(?:\.|\(dot\)|\sdot\s)\s*[a-z]{2,}/,
  // Links
  /https?:|www\s*\./,
  /[a-z0-9-](?:\.|\s*\(dot\)\s*|\s*\[dot\]\s*|\s+dot\s+)(?:com|net|org)\b/,
  /[a-z0-9-]\.(?:bd|io|me|app|xyz|info|co|gg|ly|link)\b/,
  // Social apps and @handles
  /\b(?:facebook|fb|instagram|insta|whatsapp|telegram|snapchat|discord|messenger|tiktok)\b/,
  /ফেসবুক|ইনস্টাগ্রাম|হোয়াটসঅ্যাপ|টেলিগ্রাম/,
  /\bt\s*\.\s*me\b/,
  /@[a-z0-9._]{2,}/,
  // Addresses (this is the weakest check: free-form addresses are hard to detect)
  /\b(?:house|flat|road|block|sector|holding|basa|bari)\s*(?:no\.?|number|nong|#)?\s*[:#-]?\s*\d+/,
  /(?:বাসা|বাড়ি|রোড|ফ্ল্যাট|ব্লক|সেক্টর)\s*(?:নং|নম্বর)?\s*[:#-]?\s*\d+/,
  /\b(?:my address is|amar (?:basar )?(?:address|thikana))\b/,
];

function hasPersonalInfo(socket, text) {
  const clean = normalize(text);
  if (PERSONAL_INFO_PATTERNS.some((re) => re.test(clean))) return true;

  // Catch a number split over several messages ("01712" then "345678").
  // Only number-only messages are remembered, in RAM, and only their digits.
  if (/^[\d\s\-+().]+$/.test(clean)) {
    const combined = (socket.data.digits || '') + clean.replace(/\D/g, '');
    if (combined.length >= 9) return true;
    socket.data.digits = combined;
  } else {
    socket.data.digits = '';
  }
  return false;
}

// Reduce a word to a simple form: "fuuuck" -> "fuck", "sh1t" -> "shit"
function simplify(word) {
  let w = word;
  if (/[a-z]/.test(w)) {
    w = w.replace(/[@4]/g, 'a').replace(/\$/g, 's').replace(/0/g, 'o')
         .replace(/1/g, 'i').replace(/3/g, 'e');
  }
  return w.replace(/(.)\1{2,}/gu, '$1');
}

const badSet = BAD_WORDS.map((w) => ` ${w.normalize('NFKC')} `);

function hasSlang(text) {
  // Split on anything that is not a letter, vowel sign or digit (works for Bangla)
  const words = normalize(text).split(/[^\p{L}\p{M}\p{N}@$]+/u).filter(Boolean);
  // Also join spaced-out letters: "f u c k" -> "fuck"
  const joined = words.join(' ').replace(/\b(?:[a-z] ){2,}[a-z]\b/g, (s) => s.replace(/ /g, ''));
  const haystacks = [` ${words.join(' ')} `, ` ${joined.split(' ').map(simplify).join(' ')} `];
  return badSet.some((bad) => haystacks.some((h) => h.includes(bad)));
}

/* ===================== 4) STRIKES AND BANS (RAM only) ===================== */
// We never keep raw IP addresses: only a salted hash that changes on restart.
const SALT = crypto.randomBytes(16).toString('hex');
const hashIp = (ip) => crypto.createHash('sha256').update(SALT + ip).digest('hex');

const bans = new Map();      // ipHash -> time the ban ends
const strikes = new Map();   // ipHash -> { count, expires }

function isBanned(key) {
  const until = bans.get(key);
  if (!until) return false;
  if (Date.now() > until) { bans.delete(key); return false; }
  return true;
}

// Strikes follow the IP, so refreshing the page does not reset them.
function addStrike(key) {
  const old = strikes.get(key);
  const count = old && old.expires > Date.now() ? old.count + 1 : 1;
  strikes.set(key, { count, expires: Date.now() + BAN_MS });
  return count;
}

// Clean up expired entries every 10 minutes
setInterval(() => {
  const now = Date.now();
  for (const [k, until] of bans) if (until < now) bans.delete(k);
  for (const [k, s] of strikes) if (s.expires < now) strikes.delete(k);
}, 10 * 60 * 1000).unref();

/* ===================== 5) WEB SERVER ===================== */
const app = express();
app.set('trust proxy', 1); // Render runs your app behind a proxy
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.send('ok'));

const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4096 }); // reject huge packets

// Find the visitor's real IP. "trust proxy" above only affects Express, NOT
// Socket.io, so we read the headers ourselves.
function getClientIp(socket) {
  const headers = socket.handshake.headers;
  // Render traffic passes through Cloudflare, which sets this header.
  // (Render defines the RENDER environment variable automatically.)
  if (process.env.RENDER && headers['cf-connecting-ip']) return headers['cf-connecting-ip'];
  // Other single-proxy hosts: the LAST entry is the one the proxy added.
  // Only enable with TRUST_PROXY=1, otherwise users could fake their IP.
  if (process.env.TRUST_PROXY && headers['x-forwarded-for']) {
    return headers['x-forwarded-for'].split(',').pop().trim();
  }
  return socket.handshake.address;
}

/* ===================== 6) CHAT ===================== */
let waiting = null;                // the one person waiting for a partner
const perIp = new Map();           // ipHash -> number of open connections

const partnerOf = (socket) => socket.data.room?.users.find((u) => u !== socket);
const broadcastOnline = () => io.emit('online', io.of('/').sockets.size);

// Simple rate limit: at most `max` actions per `ms`
function tooFast(socket, name, max, ms) {
  const now = Date.now();
  const list = (socket.data[name] || []).filter((t) => now - t < ms);
  list.push(now);
  socket.data[name] = list;
  return list.length > max;
}

// End the current chat and tell the other person why. The room is deleted.
function leaveRoom(socket, reason = 'left') {
  if (waiting === socket) waiting = null;
  const room = socket.data.room;
  if (!room) return;
  for (const user of room.users) {
    user.data.room = null;
    user.data.digits = '';
    if (user !== socket) user.emit('partner-left', { reason });
  }
}

function findPartner(socket) {
  leaveRoom(socket);
  if (!waiting || !waiting.connected) {
    waiting = socket;
    socket.emit('waiting');
    return;
  }
  const other = waiting;
  waiting = null;
  const room = { users: [other, socket], messageIds: new Set(), nextId: 1, ttt: null, wyr: null };
  other.data.room = socket.data.room = room;
  room.users.forEach((u) => u.emit('matched'));
}

// Ban one IP and disconnect every connection coming from it
function banIp(key, reason) {
  bans.set(key, Date.now() + BAN_MS);
  for (const s of io.of('/').sockets.values()) {
    if (s.data.ipKey !== key) continue;
    s.emit('banned', { reason, until: bans.get(key) });
    leaveRoom(s, 'removed');
    s.disconnect(true);
  }
}

io.use((socket, next) => {
  const key = hashIp(getClientIp(socket));
  if (isBanned(key)) {
    const err = new Error('banned');
    err.data = { until: bans.get(key) };
    return next(err);
  }
  if ((perIp.get(key) || 0) >= MAX_CONNECTIONS_PER_IP) return next(new Error('busy'));
  socket.data.ipKey = key;
  next();
});

io.on('connection', (socket) => {
  const key = socket.data.ipKey;
  perIp.set(key, (perIp.get(key) || 0) + 1);
  broadcastOnline();

  // Wraps every handler so a badly formed packet can never crash the server
  const on = (event, handler) => socket.on(event, (data, ack) => {
    try {
      handler(data && typeof data === 'object' ? data : {}, typeof ack === 'function' ? ack : () => {});
    } catch (err) {
      console.error(`Error in "${event}":`, err.message); // never log message text
    }
  });

  on('find', (data) => {
    if (data.agreed !== true) return;          // must accept the 18+ rules
    if (tooFast(socket, 'finds', 8, 10000)) return socket.emit('slow-down');
    findPartner(socket);
  });

  on('stop', () => leaveRoom(socket));

  on('message', (data, ack) => {
    const room = socket.data.room;
    if (!room) return ack({ ok: false, error: 'no-partner' });
    if (tooFast(socket, 'msgs', 8, 5000)) return ack({ ok: false, error: 'too-fast' });

    const text = String(data.text || '').trim();
    if (!text || text.length > MAX_MESSAGE_LENGTH) return ack({ ok: false, error: 'invalid' });

    if (hasPersonalInfo(socket, text)) return ack({ ok: false, error: 'personal-info' });

    if (hasSlang(text)) {
      const count = addStrike(key);
      ack({ ok: false, error: 'slang', strikes: count, max: MAX_STRIKES });
      if (count >= MAX_STRIKES) banIp(key, 'abuse');
      return;
    }

    const id = room.nextId++;
    room.messageIds.add(id);   // we remember only the number, never the text
    // A reply points to an earlier message number. The browsers look up the quote.
    const replyTo = room.messageIds.has(data.replyTo) ? data.replyTo : null;
    ack({ ok: true, id });
    partnerOf(socket).emit('message', { id, text, replyTo });
  });

  // Checkmarks: forward "delivered" and "read" receipts to the sender
  for (const status of ['delivered', 'read']) {
    on(status, (data) => {
      const room = socket.data.room;
      if (room && room.messageIds.has(data.id)) partnerOf(socket).emit(status, { id: data.id });
    });
  }

  on('typing', (data) => partnerOf(socket)?.emit('typing', !!data.typing));

  on('report', () => {
    const other = partnerOf(socket);
    if (!other) return;
    socket.emit('reported');
    leaveRoom(socket, 'reported');
    // Two people on the same Wi-Fi share an IP: do not ban the reporter too.
    if (other.data.ipKey === key) other.disconnect(true);
    else banIp(other.data.ipKey, 'reported');
  });

  registerGames(socket, on);

  socket.on('disconnect', () => {
    leaveRoom(socket);
    const left = perIp.get(key) - 1;
    if (left > 0) perIp.set(key, left); else perIp.delete(key);
    broadcastOnline();
  });
});

/* ===================== 7) GAMES ===================== */
// Keep dares harmless: never ask for photos, names or contact details.
const TRUTHS = [
  'What is the most embarrassing thing that happened to you at school?',
  'What is a food everyone loves but you do not?',
  'What was your childhood dream job?',
  'What is the last thing that made you laugh a lot?',
  'ছোটবেলায় করা তোমার সবচেয়ে মজার দুষ্টুমি কোনটা?',
  'কোন খাবার পেলে তুমি কাউকে ভাগ দিতে চাও না?',
  'তোমার সবচেয়ে অদ্ভুত অভ্যাস কোনটা?',
  'যদি একদিনের জন্য অদৃশ্য হতে পারতে, কী করতে?',
];
const DARES = [
  'Describe your day using only 5 emojis.',
  'Write a two-line rhyme about tea.',
  'Type your next message with no vowels.',
  'Invent a new ice cream flavour and sell it to me.',
  'শুধু ইমোজি দিয়ে একটা সিনেমার নাম বোঝাও।',
  'চা নিয়ে দুই লাইনের একটা ছড়া লেখো।',
  'পরের মেসেজটা নাটকের ডায়ালগের মতো করে লেখো।',
  'তিনটা শব্দে আজকের দিনটা বর্ণনা করো।',
];
const WOULD_YOU_RATHER = [
  ['Live by the sea 🌊', 'Live in the hills ⛰️'],
  ['Be able to fly 🕊️', 'Read minds 🧠'],
  ['No internet for a week 📵', 'No tea or coffee for a month ☕'],
  ['Travel to the past ⏪', 'Travel to the future ⏩'],
  ['কাচ্চি বিরিয়ানি 🍛', 'ইলিশ ভাত 🐟'],
  ['বৃষ্টির দিন 🌧️', 'শীতের সকাল ❄️'],
  ['ক্রিকেট 🏏', 'ফুটবল ⚽'],
  ['সারারাত গল্প 🌙', 'ভোরে হাঁটা 🌅'],
];
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const WIN_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];

// Send the Tic-Tac-Toe state to both players, each from their own point of view
function sendBoard(room) {
  const t = room.ttt;
  room.users.forEach((user, i) => {
    const mark = t.marks[i];
    user.emit('ttt', {
      board: t.board,
      mark,
      yourTurn: !t.winner && t.turn === mark,
      winner: t.winner,
      score: { you: t.wins[i], them: t.wins[1 - i], draws: t.draws },
    });
  });
}

function newBoard(room) {
  const old = room.ttt;
  // Swap who is X each round, so both get to start
  const marks = old ? [old.marks[1], old.marks[0]] : ['X', 'O'];
  room.ttt = { board: Array(9).fill(''), marks, turn: 'X', winner: null,
               wins: old ? old.wins : [0, 0], draws: old ? old.draws : 0 };
  sendBoard(room);
}

function registerGames(socket, on) {
  // Run a game action only inside a chat, and not too fast
  const game = (event, fn) => on(event, (data) => {
    const room = socket.data.room;
    if (room && !tooFast(socket, 'games', 15, 5000)) fn(room, room.users.indexOf(socket), data);
  });

  game('tod:draw', (room, me, data) => {
    const type = data.type === 'dare' ? 'dare' : 'truth';
    const text = pick(type === 'dare' ? DARES : TRUTHS);
    const id = room.nextId++;           // gives the card a number, so it can be replied to
    room.messageIds.add(id);
    room.users.forEach((u, i) => u.emit('tod:card', { id, type, text, byYou: i === me }));
  });

  game('ttt:start', (room) => {
    if (!room.ttt || room.ttt.winner) newBoard(room);
    else sendBoard(room);
  });

  game('ttt:move', (room, me, data) => {
    const t = room.ttt;
    const c = data.cell;
    // The server is the referee: it checks turn and cell, so nobody can cheat
    if (!t || t.winner || t.marks[me] !== t.turn || !Number.isInteger(c) || t.board[c] !== '') return;
    t.board[c] = t.turn;
    if (WIN_LINES.some((line) => line.every((i) => t.board[i] === t.turn))) {
      t.winner = t.turn;
      t.wins[me]++;
    } else if (t.board.every(Boolean)) {
      t.winner = 'draw';
      t.draws++;
    } else {
      t.turn = t.turn === 'X' ? 'O' : 'X';
    }
    sendBoard(room);
  });

  game('wyr:new', (room) => {
    if (room.wyr && !room.wyr.done) return;   // finish the current question first
    room.wyr = { options: pick(WOULD_YOU_RATHER), picks: [null, null], done: false };
    room.users.forEach((u) => u.emit('wyr:question', { options: room.wyr.options }));
  });

  game('wyr:pick', (room, me, data) => {
    const w = room.wyr;
    if (!w || w.done || w.picks[me] !== null || ![0, 1].includes(data.choice)) return;
    w.picks[me] = data.choice;
    // Choices stay secret until BOTH have picked
    if (w.picks.includes(null)) return partnerOf(socket).emit('wyr:partner-picked');
    w.done = true;
    room.users.forEach((u, i) => u.emit('wyr:reveal', { you: w.picks[i], them: w.picks[1 - i] }));
  });
}

server.listen(PORT, () => console.log(`ChatSpark running on http://localhost:${PORT}`));
