const path = require('path');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');
const TicTacToe = require('./games/tictactoe');
const Blockade = require('./games/blockade');

const PORT = process.env.PORT || 3000;
const RECONNECT_GRACE_MS = 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CLOCK_MS = Number(process.env.PZ_CLOCK_MS) || 5 * 60 * 1000; // har bir o'yinchiga 5 daqiqa
const EMOJIS = ['👍', '😂', '😮', '😡', '😭']; // client shu tartibda 0..4 yuboradi
const other = (s) => (s === 'X' ? 'O' : 'X');

// ---------- O'yinlar ro'yxati ----------
// Yangi o'yin qo'shish: shu ro'yxatga yana bitta blok yoziladi.
//   create(options, starter) - yangi o'yin holati
//   move(state, symbol, move) - yurishni tekshirib qo'llaydi: { ok, error }
//   view(state) - brauzerga yuboriladigan holat
const GAMES = {
  tictactoe: {
    options: (raw) => TicTacToe.normalizeOptions(raw),
    create: (opts, starter) => TicTacToe.create(opts, starter),
    move: (state, symbol, move) => TicTacToe.applyMove(state, symbol, move && move.index),
    view: (g) => ({
      turn: g.turn, winner: g.winner, draw: g.draw, finished: g.finished,
      board: g.board, line: g.line, size: g.size, winLen: g.winLen,
    }),
  },
  blockade: {
    options: (raw) => Blockade.normalizeOptions(raw),
    create: (opts, starter) => Blockade.create(opts, starter),
    move: (state, symbol, move) => Blockade.applyMove(state, symbol, move),
    view: (g) => ({
      turn: g.turn, winner: g.winner, draw: g.draw, finished: g.finished,
      bk: Blockade.view(g),
    }),
  },
};

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e4 });

app.disable('x-powered-by');
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.send('ok'));

// Kompyuterning Wi-Fi/LAN manzili (do'st shu manzil orqali ulanadi)
function lanIp() {
  const list = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('192.168.56.')) continue; // VirtualBox adapteri
      if (a.address.startsWith('169.254.')) continue;    // ulanmagan adapter
      list.push(a.address);
    }
  }
  return list.find((ip) => ip.startsWith('192.168.')) || list[0] || null;
}
app.get('/info', (_req, res) => {
  const ip = lanIp();
  res.json({ lan: ip ? `http://${ip}:${PORT}` : null });
});

const rooms = new Map();

function generateCode() {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Xona kodi yaratib bo‘lmadi');
}

function cleanName(name) {
  const s = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 20);
  return s || 'Mehmon';
}

function cleanCode(code) {
  return String(code ?? '').toUpperCase().trim().slice(0, 12);
}

function stateFor(room, token) {
  const me = room.players.find((p) => p.token === token);
  const game = GAMES[room.gameType];
  return {
    code: room.code,
    status: room.status,
    gameType: room.gameType,
    options: room.options,
    you: me ? me.symbol : null,
    isHost: !!me && me.token === room.hostToken,
    players: room.players.map((p) => ({
      name: p.name,
      symbol: p.symbol,
      connected: p.connected,
      wins: p.wins,
      isHost: p.token === room.hostToken,
      wantsRematch: p.wantsRematch,
    })),
    round: room.round,
    clock: liveClock(room),
    clockTurn: room.status === 'IN_PROGRESS' && room.game ? room.game.turn : null,
    timedOut: room.timedOut,
    resigned: room.resigned,
    stats: { played: room.played, draws: room.draws },
    ...(room.game ? game.view(room.game) : { turn: null, winner: null, draw: false, finished: false }),
  };
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.socketId) io.to(p.socketId).emit('room:state', stateFor(room, p.token));
  }
}

function closeRoom(room, reason) {
  clearTimeout(room.timer);
  for (const p of room.players) {
    clearTimeout(p.graceTimer);
    if (p.socketId) {
      io.to(p.socketId).emit('room:closed', { reason });
      const s = io.sockets.sockets.get(p.socketId);
      if (s) {
        s.leave(room.code);
        s.data.code = null;
        s.data.token = null;
      }
    }
  }
  rooms.delete(room.code);
}

function startRound(room) {
  room.round = (room.round || 0) + 1;
  const starter = room.round % 2 === 1 ? 'X' : 'O';
  room.game = GAMES[room.gameType].create(room.options, starter);
  room.status = 'IN_PROGRESS';
  room.players.forEach((p) => (p.wantsRematch = false));
  room.clock = { X: CLOCK_MS, O: CLOCK_MS };
  room.turnSince = Date.now();
  room.timedOut = null;
  room.resigned = null;
  armTimer(room);
}

// ---------- Shaxmat soati ----------
// Har kimning vaqti faqat o'z navbatida kamayadi. Server hisoblaydi, brauzerga ishonilmaydi.
function liveClock(room) {
  const c = { X: room.clock.X, O: room.clock.O };
  if (room.status === 'IN_PROGRESS' && room.game) {
    const t = room.game.turn;
    c[t] = Math.max(0, c[t] - (Date.now() - room.turnSince));
  }
  return c;
}

function armTimer(room) {
  clearTimeout(room.timer);
  if (room.status !== 'IN_PROGRESS' || !room.game) return;
  const turn = room.game.turn;
  room.timer = setTimeout(() => timeUp(room, turn), liveClock(room)[turn] + 30);
}

// O'yin tugaganda hisobni yangilaydi
function recordResult(room) {
  room.status = 'FINISHED';
  room.played += 1;
  clearTimeout(room.timer);
  if (room.game.winner) {
    const w = room.players.find((p) => p.symbol === room.game.winner);
    if (w) w.wins += 1;
  } else if (room.game.draw) {
    room.draws += 1;
  }
}

function timeUp(room, loser) {
  if (!rooms.has(room.code) || room.status !== 'IN_PROGRESS' || room.game.turn !== loser) return;
  if (liveClock(room)[loser] > 0) return armTimer(room);
  room.clock[loser] = 0;
  room.timedOut = loser;
  room.game.finished = true;
  room.game.winner = other(loser);
  room.game.draw = false;
  recordResult(room);
  broadcast(room);
}

function attach(socket, room, player) {
  clearTimeout(player.graceTimer);
  player.socketId = socket.id;
  player.connected = true;
  socket.data.code = room.code;
  socket.data.token = player.token;
  socket.join(room.code);
}

function getContext(socket) {
  const room = rooms.get(socket.data.code);
  if (!room) return {};
  const player = room.players.find((p) => p.token === socket.data.token);
  return { room, player };
}

function allowed(socket) {
  const now = Date.now();
  const w = socket.data.window || (socket.data.window = { start: now, count: 0 });
  if (now - w.start > 5000) {
    w.start = now;
    w.count = 0;
  }
  w.count += 1;
  return w.count <= 25;
}

function on(socket, event, handler) {
  socket.on(event, (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (!allowed(socket)) return reply({ ok: false, error: "Juda tez-tez so'rov yuboryapsiz" });
    try {
      handler(payload && typeof payload === 'object' ? payload : {}, reply);
    } catch (err) {
      console.error(`[${event}]`, err);
      reply({ ok: false, error: 'Server xatosi' });
    }
  });
}

io.on('connection', (socket) => {
  on(socket, 'room:create', ({ name, game, options }, reply) => {
    if (socket.data.code) return reply({ ok: false, error: 'Siz allaqachon xonadasiz' });

    const gameType = Object.prototype.hasOwnProperty.call(GAMES, game) ? game : 'tictactoe';
    const token = crypto.randomUUID();
    const room = {
      code: generateCode(),
      status: 'WAITING',
      gameType,
      options: GAMES[gameType].options(options),
      hostToken: token,
      players: [],
      game: null,
      round: 0,
      createdAt: Date.now(),
      clock: { X: CLOCK_MS, O: CLOCK_MS },
      turnSince: Date.now(),
      timer: null,
      timedOut: null,
      resigned: null,
      played: 0,
      draws: 0,
    };
    const player = {
      token,
      name: cleanName(name),
      symbol: 'X',
      socketId: null,
      connected: true,
      wins: 0,
      wantsRematch: false,
      graceTimer: null,
    };
    room.players.push(player);
    rooms.set(room.code, room);
    attach(socket, room, player);

    reply({ ok: true, code: room.code, token, state: stateFor(room, token) });
  });

  on(socket, 'room:join', ({ code, name }, reply) => {
    if (socket.data.code) return reply({ ok: false, error: 'Siz allaqachon xonadasiz' });

    const room = rooms.get(cleanCode(code));
    if (!room) return reply({ ok: false, error: 'Xona topilmadi' });
    if (room.players.length >= 2) {
      return reply({
        ok: false,
        error: room.status === 'WAITING' ? 'Xona to‘la' : 'O‘yin allaqachon boshlangan',
      });
    }

    const token = crypto.randomUUID();
    const player = {
      token,
      name: cleanName(name),
      symbol: 'O',
      socketId: null,
      connected: true,
      wins: 0,
      wantsRematch: false,
      graceTimer: null,
    };
    room.players.push(player);
    attach(socket, room, player);

    startRound(room);
    reply({ ok: true, code: room.code, token, state: stateFor(room, token) });
    broadcast(room);
  });

  on(socket, 'room:rejoin', ({ code, token }, reply) => {
    const room = rooms.get(cleanCode(code));
    const player = room && room.players.find((p) => p.token === token);
    if (!player) return reply({ ok: false, error: 'Xona topilmadi yoki muddati tugagan' });

    if (player.socketId && player.socketId !== socket.id) {
      const old = io.sockets.sockets.get(player.socketId);
      if (old) {
        old.data.code = null;
        old.data.token = null;
        old.leave(room.code);
      }
    }
    attach(socket, room, player);
    reply({ ok: true, code: room.code, token, state: stateFor(room, token) });
    broadcast(room);
  });

  on(socket, 'game:move', ({ move }, reply) => {
    const { room, player } = getContext(socket);
    if (!room || !player) return reply({ ok: false, error: 'Siz xonada emassiz' });
    if (room.status !== 'IN_PROGRESS') return reply({ ok: false, error: 'O‘yin hozir davom etmayapti' });

    const me = player.symbol;
    if (room.game.turn === me && liveClock(room)[me] <= 0) {
      timeUp(room, me);
      return reply({ ok: false, error: 'Vaqtingiz tugadi' });
    }

    const result = GAMES[room.gameType].move(room.game, me, move);
    if (!result.ok) return reply(result);

    // Yurgan o'yinchining vaqtidan sarflangani ayriladi
    const now = Date.now();
    room.clock[me] = Math.max(0, room.clock[me] - (now - room.turnSince));
    room.turnSince = now;
    if (room.game.finished) recordResult(room);
    else armTimer(room);
    reply({ ok: true });
    broadcast(room);
  });

  // Taslim bo'lish: raqib darhol yutadi
  on(socket, 'game:resign', (_p, reply) => {
    const { room, player } = getContext(socket);
    if (!room || !player) return reply({ ok: false, error: 'Siz xonada emassiz' });
    if (room.status !== 'IN_PROGRESS') return reply({ ok: false, error: 'O‘yin hozir davom etmayapti' });

    room.clock = liveClock(room);
    room.resigned = player.symbol;
    room.game.finished = true;
    room.game.winner = other(player.symbol);
    room.game.draw = false;
    recordResult(room);
    reply({ ok: true });
    broadcast(room);
  });

  on(socket, 'game:rematch', (_p, reply) => {
    const { room, player } = getContext(socket);
    if (!room || !player) return reply({ ok: false, error: 'Siz xonada emassiz' });
    if (room.status !== 'FINISHED') return reply({ ok: false, error: 'O‘yin hali tugamagan' });

    player.wantsRematch = true;
    if (room.players.length === 2 && room.players.every((p) => p.wantsRematch)) startRound(room);
    reply({ ok: true });
    broadcast(room);
  });

  on(socket, 'emoji:send', ({ i }, reply) => {
    const { room, player } = getContext(socket);
    if (!room || !player || room.players.length < 2) return reply({ ok: false });
    if (!Number.isInteger(i) || i < 0 || i >= EMOJIS.length) return reply({ ok: false });
    const now = Date.now();
    if (now - (player.lastEmoji || 0) < 1000) return reply({ ok: false, error: 'Sekinroq' });
    player.lastEmoji = now;
    for (const p of room.players) {
      if (p.socketId) io.to(p.socketId).emit('emoji:show', { from: player.symbol, emoji: EMOJIS[i] });
    }
    reply({ ok: true });
  });

  on(socket, 'room:leave', (_p, reply) => {
    const { room } = getContext(socket);
    if (room) closeRoom(room, 'O‘yinchi xonadan chiqdi');
    reply({ ok: true });
  });

  socket.on('disconnect', () => {
    const { room, player } = getContext(socket);
    if (!room || !player || player.socketId !== socket.id) return;

    player.connected = false;
    player.socketId = null;
    broadcast(room);

    player.graceTimer = setTimeout(() => {
      if (rooms.has(room.code) && !player.connected) {
        closeRoom(room, 'Raqib qayta ulanmadi, xona yopildi');
      }
    }, RECONNECT_GRACE_MS);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    const ip = lanIp();
    console.log(`PLAYZONE ishga tushdi: http://localhost:${PORT}`);
    if (ip) console.log(`Do'stlar uchun (bitta Wi-Fi): http://${ip}:${PORT}`);
  });
}

module.exports = { server, io, rooms };
