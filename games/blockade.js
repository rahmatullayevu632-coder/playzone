// Blockade o'yini: 9x9 taxta, devorlar, 3 ta rejim.
// Faqat sof mantiq: tarmoq va xona haqida hech narsa bilmaydi.
//
// Koordinatalar: r = qator (0 tepada, 8 pastda), c = ustun (0 chapda, 8 o'ngda).
// Devor "kesishma" nuqtasiga qo'yiladi (r, c: 0..7) va 2 katak uzunlikda bo'ladi:
//   o = 'h'  gorizontal: (r, c) va (r, c+1) kataklar ostidan o'tadi
//   o = 'v'  vertikal:   (r, c) va (r+1, c) kataklar o'ngidan o'tadi

const SIZE = 9;
const LAST = SIZE - 1;
const MODES = ['face', 'flag', 'same'];
const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

const other = (s) => (s === 'X' ? 'O' : 'X');
const fail = (error) => ({ ok: false, error });

function normalizeOptions(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const mode = MODES.includes(o.mode) ? o.mode : 'face';
  // Devor soni: faqat 3-rejimda 10 yoki 15 tanlanadi, qolganlarida 10
  const walls = mode === 'same' && Number(o.walls) === 15 ? 15 : 10;
  return { mode, walls };
}

function startPositions(mode) {
  if (mode === 'same') return { X: { r: LAST, c: 2 }, O: { r: LAST, c: 6 } };
  return { X: { r: LAST, c: 4 }, O: { r: 0, c: 4 } };
}

function goalsFor(mode) {
  if (mode === 'flag') {
    const flag = { kind: 'cell', r: 4, c: 4 };
    return { X: flag, O: { ...flag } };
  }
  if (mode === 'same') return { X: { kind: 'row', row: 0 }, O: { kind: 'row', row: 0 } };
  return { X: { kind: 'row', row: 0 }, O: { kind: 'row', row: LAST } };
}

function create(options, starter = 'X') {
  const opts = normalizeOptions(options);
  return {
    mode: opts.mode,
    pawns: startPositions(opts.mode),
    goals: goalsFor(opts.mode),
    walls: [],
    wallsLeft: { X: opts.walls, O: opts.walls },
    turn: starter,
    winner: null,
    draw: false,
    finished: false,
    seq: 0,      // nechanchi harakat
    last: null,  // oxirgi harakat haqida: { by, type, delta, level, seq }
  };
}

function atGoal(goal, p) {
  return goal.kind === 'cell' ? p.r === goal.r && p.c === goal.c : p.r === goal.row;
}

// (r,c) dan (r+dr, c+dc) ga o'tishni devor yoki taxta chetida to'siqmi?
function blocked(walls, r, c, dr, dc) {
  const nr = r + dr;
  const nc = c + dc;
  if (nr < 0 || nr > LAST || nc < 0 || nc > LAST) return true;
  if (dr !== 0) {
    const top = Math.min(r, nr);
    return walls.some((w) => w.o === 'h' && w.r === top && (w.c === c || w.c === c - 1));
  }
  const left = Math.min(c, nc);
  return walls.some((w) => w.o === 'v' && w.c === left && (w.r === r || w.r === r - 1));
}

// Donaning qonuniy yurishlari (raqib donasidan sakrash qoidasi bilan)
function legalMoves(state, sym) {
  const me = state.pawns[sym];
  const opp = state.pawns[other(sym)];
  const res = [];
  for (const [dr, dc] of DIRS) {
    if (blocked(state.walls, me.r, me.c, dr, dc)) continue;
    const nr = me.r + dr;
    const nc = me.c + dc;
    if (nr !== opp.r || nc !== opp.c) {
      res.push({ r: nr, c: nc });
      continue;
    }
    // Raqib yonma-yon turibdi: ustidan sakraymiz
    if (!blocked(state.walls, nr, nc, dr, dc)) {
      res.push({ r: nr + dr, c: nc + dc });
    } else {
      // Orqasida devor/chet bor: yon tomonga qiyshiq o'tamiz
      const sides = dr !== 0 ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
      for (const [sr, sc] of sides) {
        if (!blocked(state.walls, nr, nc, sr, sc)) res.push({ r: nr + sr, c: nc + sc });
      }
    }
  }
  return res;
}

// Devorlarni hisobga olib, maqsadga yo'l bormi? (donalar to'siq emas)
function hasPath(walls, from, goal) {
  const seen = new Set([from.r * SIZE + from.c]);
  const queue = [{ r: from.r, c: from.c }];
  while (queue.length) {
    const { r, c } = queue.shift();
    if (atGoal(goal, { r, c })) return true;
    for (const [dr, dc] of DIRS) {
      if (blocked(walls, r, c, dr, dc)) continue;
      const nr = r + dr;
      const nc = c + dc;
      const key = nr * SIZE + nc;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ r: nr, c: nc });
    }
  }
  return false;
}

// Maqsadgacha eng qisqa yo'l uzunligi (qadamlarda), devorlarni hisobga olib. Yo'l yo'q bo'lsa Infinity.
function shortest(walls, from, goal) {
  const seen = new Set([from.r * SIZE + from.c]);
  let layer = [{ r: from.r, c: from.c }];
  for (let d = 0; layer.length; d++) {
    const next = [];
    for (const { r, c } of layer) {
      if (atGoal(goal, { r, c })) return d;
      for (const [dr, dc] of DIRS) {
        if (blocked(walls, r, c, dr, dc)) continue;
        const nr = r + dr;
        const nc = c + dc;
        const key = nr * SIZE + nc;
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ r: nr, c: nc });
      }
    }
    layer = next;
  }
  return Infinity;
}

// Raqibni qiynash darajasi: yo'li necha qadamga uzaygan
const STRONG_AT = 4; // chaqmoq
const MEDIUM_AT = 2; // undov
function hitLevel(delta) {
  if (delta >= STRONG_AT) return 'strong';
  if (delta >= MEDIUM_AT) return 'medium';
  return null;
}

// Yangi devor mavjudlari bilan ustma-ust tushadimi yoki kesishadimi?
function conflicts(walls, w) {
  return walls.some((x) => {
    if (x.o === w.o) {
      return w.o === 'h'
        ? x.r === w.r && Math.abs(x.c - w.c) <= 1
        : x.c === w.c && Math.abs(x.r - w.r) <= 1;
    }
    return x.r === w.r && x.c === w.c; // "+" shaklida kesishish
  });
}

// move: { type:'move', r, c }  yoki  { type:'wall', r, c, o:'h'|'v' }
function applyMove(state, symbol, move) {
  if (state.finished) return fail('O‘yin tugagan');
  if (state.turn !== symbol) return fail('Hozir sizning navbatingiz emas');
  if (!move || typeof move !== 'object') return fail('Noto‘g‘ri harakat');

  if (move.type === 'move') {
    const { r, c } = move;
    if (!Number.isInteger(r) || !Number.isInteger(c)) return fail('Noto‘g‘ri katak');
    if (!legalMoves(state, symbol).some((m) => m.r === r && m.c === c)) {
      return fail('Bu yerga yurib bo‘lmaydi');
    }
    state.pawns[symbol] = { r, c };
    state.seq += 1;
    state.last = { by: symbol, type: 'move', delta: 0, level: null, seq: state.seq };
    if (atGoal(state.goals[symbol], state.pawns[symbol])) {
      state.finished = true;
      state.winner = symbol;
      return { ok: true };
    }
  } else if (move.type === 'wall') {
    const { r, c, o } = move;
    if (state.wallsLeft[symbol] <= 0) return fail('Devorlaringiz tugagan');
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= LAST || c < 0 || c >= LAST ||
        (o !== 'h' && o !== 'v')) {
      return fail('Noto‘g‘ri devor joyi');
    }
    const wall = { r, c, o };
    if (conflicts(state.walls, wall)) return fail('Bu yerga devor qo‘yib bo‘lmaydi');
    const next = [...state.walls, wall];
    if (!hasPath(next, state.pawns.X, state.goals.X) || !hasPath(next, state.pawns.O, state.goals.O)) {
      return fail('Devor yo‘lni butunlay to‘sib qo‘yadi');
    }
    const opp = other(symbol);
    const before = shortest(state.walls, state.pawns[opp], state.goals[opp]);
    const after = shortest(next, state.pawns[opp], state.goals[opp]);
    const delta = Math.max(0, after - before);
    state.walls = next;
    state.wallsLeft[symbol] -= 1;
    state.seq += 1;
    state.last = { by: symbol, type: 'wall', delta, level: hitLevel(delta), seq: state.seq };
  } else {
    return fail('Noto‘g‘ri harakat');
  }

  state.turn = other(symbol);
  return { ok: true };
}

// Brauzerga yuboriladigan holat (yashirin ma'lumot yo'q; qonuniy yurishlar ham qo'shiladi)
function view(state) {
  return {
    mode: state.mode,
    pawns: state.pawns,
    goals: state.goals,
    walls: state.walls,
    wallsLeft: state.wallsLeft,
    turn: state.turn,
    winner: state.winner,
    draw: state.draw,
    finished: state.finished,
    last: state.last,
    legal: state.finished ? [] : legalMoves(state, state.turn),
  };
}

module.exports = { create, applyMove, view, normalizeOptions, legalMoves, hasPath, shortest, hitLevel };
