(() => {
  'use strict';

  const socket = io();
  const $ = (id) => document.getElementById(id);
  const views = { home: $('view-home'), lobby: $('view-lobby'), game: $('view-game') };

  const MODE_NAMES = {
    face: 'Bir-biriga qarab',
    flag: 'Bayroqqa',
    same: 'Bir tomonga',
  };

  let session = null;   // { code, token }
  let state = null;     // serverdan kelgan oxirgi holat
  let seenHit;          // Blockade: oxirgi ko'rsatilgan zarba (qayta ko'rsatmaslik uchun)
  let clockBase = null; // soat: { X, O, turn, at }
  let drag = null;      // Blockade: sudralayotgan devor
  const EMOJIS = ['👍', '😂', '😮', '😡', '😭']; // serverdagi tartib bilan bir xil

  // ---------- Yordamchilar ----------
  function loadSession() {
    try { return JSON.parse(sessionStorage.getItem('pz_session')) || null; } catch { return null; }
  }
  function saveSession(s) {
    session = s;
    try {
      if (s) sessionStorage.setItem('pz_session', JSON.stringify(s));
      else sessionStorage.removeItem('pz_session');
    } catch {}
  }
  function show(name) {
    Object.entries(views).forEach(([k, el]) => el.classList.toggle('hidden', k !== name));
    document.body.classList.toggle('in-game', name === 'game');
  }
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2500);
  }
  function getName() {
    const n = $('name').value.trim();
    try { localStorage.setItem('pz_name', n); } catch {}
    return n || 'Mehmon';
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Nusxalandi ✓');
    } catch {
      window.prompt('Nusxalang:', text);
    }
  }
  function goHome(msg) {
    saveSession(null);
    state = null;
    seenHit = undefined;
    clockBase = null;
    cancelDrag();
    show('home');
    $('home-error').textContent = msg || '';
    history.replaceState(null, '', location.pathname);
  }

  // ---------- Ulanish ----------
  socket.on('connect', () => {
    $('conn').classList.add('on');
    if (session) {
      socket.emit('room:rejoin', session, (res) => {
        if (res && res.ok) onJoined(res);
        else goHome(res && res.error);
      });
    }
  });
  socket.on('disconnect', () => $('conn').classList.remove('on'));

  function onJoined(res) {
    saveSession({ code: res.code, token: res.token });
    history.replaceState(null, '', location.pathname);
    render(res.state);
  }

  socket.on('room:state', (s) => render(s));
  socket.on('room:closed', ({ reason }) => goHome(reason));

  // ---------- Bosh sahifa tugmalari ----------
  function createRoom(payload) {
    $('home-error').textContent = '';
    socket.emit('room:create', { name: getName(), ...payload }, (res) => {
      if (res.ok) onJoined(res);
      else $('home-error').textContent = res.error;
    });
  }
  $('btn-create').onclick = () =>
    createRoom({ game: 'tictactoe', options: { size: Number($('xo-size').value) } });
  $('btn-create-bk').onclick = () =>
    createRoom({
      game: 'blockade',
      options: { mode: $('bk-mode').value, walls: Number($('bk-walls').value) },
    });
  $('bk-mode').onchange = () =>
    $('bk-walls-row').classList.toggle('hidden', $('bk-mode').value !== 'same');

  function join() {
    $('home-error').textContent = '';
    const code = $('code').value.trim().toUpperCase();
    if (code.length !== 6) return ($('home-error').textContent = 'Kod 6 ta belgidan iborat');
    socket.emit('room:join', { code, name: getName() }, (res) => {
      if (res.ok) onJoined(res);
      else $('home-error').textContent = res.error;
    });
  }
  $('btn-join').onclick = join;
  $('code').addEventListener('keydown', (e) => e.key === 'Enter' && join());

  $('btn-copy-code').onclick = () => state && copy(state.code);
  // Havola: localhost'da ochilgan bo'lsa, do'st uchun Wi-Fi manzili ishlatiladi
  let baseUrl = location.origin;
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    fetch('/info').then((r) => r.json()).then((info) => {
      if (info.lan) baseUrl = info.lan;
      if (state && state.status === 'WAITING') $('room-link').textContent = roomLink();
    }).catch(() => {});
  }
  const roomLink = () => `${baseUrl}/?room=${state.code}`;
  $('btn-copy-link').onclick = () => state && copy(roomLink());
  $('btn-lobby-leave').onclick = leave;
  $('btn-leave').onclick = leave;
  function leave() {
    socket.emit('room:leave', {}, () => goHome());
  }
  $('btn-rematch').onclick = () => {
    socket.emit('game:rematch', {}, (res) => {
      if (!res.ok) $('game-error').textContent = res.error;
    });
  };

  // Taslim bo'lish: tasodifan bosilmasligi uchun 2 marta bosish kerak
  let resignTimer;
  function setAct(btn, icon, text) {
    btn.textContent = '';
    const i = document.createElement('span');
    i.textContent = icon;
    btn.append(i, text);
  }
  function resetResign() {
    clearTimeout(resignTimer);
    const b = $('btn-resign');
    b.classList.remove('confirm');
    setAct(b, '🏳️', 'Taslim bo‘lish');
  }
  $('btn-resign').onclick = () => {
    const b = $('btn-resign');
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm');
      setAct(b, '⚠️', 'Yana bosing');
      clearTimeout(resignTimer);
      resignTimer = setTimeout(resetResign, 3000);
      return;
    }
    resetResign();
    socket.emit('game:resign', {}, (res) => {
      if (!res.ok) $('game-error').textContent = res.error;
    });
  };

  // ---------- Harakat yuborish (hamma o'yin uchun) ----------
  function sendMove(move) {
    $('game-error').textContent = '';
    socket.emit('game:move', { move }, (res) => {
      if (!res.ok) {
        toast(res.error);
        if (state) render(state);
      }
    });
  }

  // ---------- X-O taxtasi ----------
  const boardEl = $('board');
  function buildBoard(size) {
    if (boardEl.children.length === size * size) return;
    boardEl.textContent = '';
    boardEl.style.setProperty('--n', size);
    for (let i = 0; i < size * size; i++) {
      const b = document.createElement('button');
      b.className = 'cell';
      b.onclick = () => sendMove({ index: i });
      boardEl.appendChild(b);
    }
  }

  // ---------- O'yinchi panellari: raqib tepada, siz pastda ----------
  function renderBar(el, p, active, s) {
    el.textContent = '';
    el.classList.toggle('active', !!active);
    el.classList.toggle('offline', !!p && !p.connected);
    if (!p) return;
    el.dataset.sym = p.symbol;

    const av = document.createElement('div');
    av.className = 'avatar sym-bg-' + p.symbol;
    av.textContent = p.symbol;

    const info = document.createElement('div');
    info.className = 'pinfo';
    const n = document.createElement('div');
    n.className = 'pname';
    n.textContent = p.name + (p.isHost ? ' 👑' : '') + (p.symbol === s.you ? ' (siz)' : '');
    const m = document.createElement('div');
    m.className = 'pmeta';
    m.textContent = `🏆 ${p.wins}` + (p.connected ? '' : ' · aloqa yo‘q');
    info.append(n, m);

    const right = document.createElement('div');
    right.className = 'pright';
    if (s.gameType === 'blockade') {
      const total = s.options.walls;
      const left = s.bk.wallsLeft[p.symbol];
      const segs = document.createElement('div');
      segs.className = 'segs sym-' + p.symbol;
      segs.title = `Qolgan devor: ${left}`;
      for (let i = 0; i < total; i++) {
        const d = document.createElement('i');
        if (i < left) d.className = 'on';
        segs.appendChild(d);
      }
      right.appendChild(segs);
    }
    const tm = document.createElement('div');
    tm.className = 'ptime';
    tm.dataset.sym = p.symbol;
    right.appendChild(tm);

    el.append(av, info, right);
  }

  // ---------- Soat ----------
  function fmt(ms) {
    const t = Math.ceil(ms / 1000);
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  function updateClocks() {
    if (!clockBase) return;
    const elapsed = performance.now() - clockBase.at;
    document.querySelectorAll('.ptime').forEach((d) => {
      const sym = d.dataset.sym;
      const running = clockBase.turn === sym;
      const ms = running ? Math.max(0, clockBase[sym] - elapsed) : clockBase[sym];
      d.textContent = '⏱ ' + fmt(ms);
      d.classList.toggle('run', running);
      d.classList.toggle('low', ms < 30000);
    });
  }
  setInterval(updateClocks, 250);

  // ---------- Emoji ----------
  const bar = $('emoji-bar');
  EMOJIS.forEach((e, i) => {
    const b = document.createElement('button');
    b.className = 'emoji-btn';
    b.textContent = e;
    b.setAttribute('aria-label', 'Emoji ' + e);
    b.onclick = () => {
      socket.emit('emoji:send', { i }, () => {});
      bar.classList.add('hidden');
    };
    bar.appendChild(b);
  });
  $('btn-emoji').onclick = () => bar.classList.toggle('hidden');
  socket.on('emoji:show', ({ from, emoji }) => {
    const target = state && from === state.you ? $('p-me') : $('p-opp');
    const r = target.getBoundingClientRect();
    const d = document.createElement('div');
    d.className = 'float-emoji';
    d.textContent = emoji;
    d.style.left = r.left + 40 + 'px';
    d.style.top = r.top - 10 + 'px';
    d.style.setProperty('--dx', Math.round((Math.random() - 0.5) * 80) + 'px');
    $('fx').appendChild(d);
    setTimeout(() => d.remove(), 2200);
  });

  // ---------- Umumiy hisob (o'yin oxirida) ----------
  function renderResult(s) {
    const box = $('result');
    box.classList.toggle('hidden', s.status !== 'FINISHED');
    if (s.status !== 'FINISHED') return;
    const px = s.players.find((p) => p.symbol === 'X');
    const po = s.players.find((p) => p.symbol === 'O');
    const mk = (tag, cls, text) => {
      const d = document.createElement(tag);
      if (cls) d.className = cls;
      d.textContent = text;
      return d;
    };
    const who = (p) => {
      const w = mk('div', 'who');
      w.append(mk('div', 'n', p.name + (p.symbol === s.you ? ' (siz)' : '')), mk('div', 's sym-' + p.symbol, p.symbol));
      return w;
    };
    box.textContent = '';
    const score = mk('div', 'score');
    score.append(who(px), mk('div', 'big', `${px.wins} : ${po.wins}`), who(po));
    box.append(mk('h3', '', 'Umumiy hisob'), score,
      mk('div', 'sub', `O‘yinlar: ${s.stats.played} · Durang: ${s.stats.draws}`));
    if (s.timedOut) {
      const loser = s.players.find((p) => p.symbol === s.timedOut);
      box.append(mk('div', 'why', `⏱ ${loser.name} ning vaqti tugadi`));
    }
    if (s.resigned) {
      const loser = s.players.find((p) => p.symbol === s.resigned);
      box.append(mk('div', 'why', `🏳️ ${loser.name} taslim bo‘ldi`));
    }
  }

  // ---------- Blockade zarbalari: undov va chaqmoq ----------
  function playHit(level, delta, byMe) {
    const fx = $('fx');
    const o = document.createElement('div');
    o.className = 'hit ' + level;
    const icon = document.createElement('span');
    icon.className = 'hit-icon';
    icon.textContent = level === 'strong' ? '⚡' : '❗';
    const txt = document.createElement('span');
    txt.className = 'hit-text';
    txt.textContent = byMe
      ? (level === 'strong' ? `Zo‘r zarba! Raqib yo‘li +${delta} qadam` : `Raqib yo‘li +${delta} qadam uzaydi`)
      : (level === 'strong' ? `Sizga qattiq zarba! Yo‘lingiz +${delta} qadam` : `Yo‘lingiz +${delta} qadam uzaydi`);
    o.append(icon, txt);
    fx.appendChild(o);
    setTimeout(() => o.remove(), 1800);
    if (level === 'strong') {
      const f = document.createElement('div');
      f.className = 'flash';
      fx.appendChild(f);
      setTimeout(() => f.remove(), 700);
      const b = $('bk-board');
      b.classList.remove('shake');
      void b.offsetWidth; // animatsiyani qayta boshlash
      b.classList.add('shake');
      setTimeout(() => b.classList.remove('shake'), 600);
    }
  }
  function detectHit(s) {
    const last = s.bk.last;
    const key = last ? s.round + ':' + last.seq : 'none';
    if (seenHit === undefined) { seenHit = key; return; } // sahifa ochilganda eskisini ko'rsatmaymiz
    if (key === seenHit) return;
    seenHit = key;
    if (last && last.level) playHit(last.level, last.delta, last.by === s.you);
  }

  function gameName(s) {
    if (s.gameType === 'blockade') return `Blockade · ${MODE_NAMES[s.options.mode]} · ${s.options.walls} devor`;
    const n = (s.options && s.options.size) || 3;
    return `X-O · ${n}×${n}`;
  }

  // ---------- Asosiy render ----------
  function render(s) {
    state = s;
    if (s.status === 'WAITING') {
      $('room-code').textContent = s.code;
      $('lobby-game').textContent = gameName(s);
      $('room-link').textContent = roomLink();
      show('lobby');
      return;
    }
    show('game');
    $('game-code').textContent = s.code;
    $('game-title').textContent = gameName(s);

    const isBk = s.gameType === 'blockade';
    $('board').classList.toggle('hidden', isBk);
    $('bk-area').classList.toggle('hidden', !isBk);

    const me = s.players.find((p) => p.symbol === s.you);
    const opp = s.players.find((p) => p.symbol !== s.you);
    const playing = s.status === 'IN_PROGRESS';
    renderBar($('p-me'), me, playing && s.turn === s.you, s);
    renderBar($('p-opp'), opp, playing && opp && s.turn === opp.symbol, s);

    clockBase = { X: s.clock.X, O: s.clock.O, turn: s.clockTurn, at: performance.now() };
    updateClocks();

    const myTurn = playing && s.turn === s.you;
    if (isBk) { renderBlockade(s, myTurn); detectHit(s); }
    else { renderTicTacToe(s, myTurn); $('bk-tray').classList.add('hidden'); $('bk-help').textContent = ''; }
    renderResult(s);

    const st = $('status');
    st.className = 'status';
    if (s.status === 'FINISHED') {
      if (s.resigned) st.textContent = s.resigned === s.you ? 'Siz taslim bo‘ldingiz 🏳️' : 'Raqib taslim bo‘ldi! Siz yutdingiz 🎉';
      else if (s.timedOut) st.textContent = s.winner === s.you ? 'Siz yutdingiz! Raqib vaqti tugadi ⏱' : 'Vaqtingiz tugadi ⏱';
      else if (s.draw) st.textContent = 'Durang 🤝';
      else if (s.winner === s.you) st.textContent = 'Siz yutdingiz! 🎉';
      else st.textContent = 'Siz yutqazdingiz';
      st.classList.add(!s.draw && s.winner === s.you ? 'win' : s.draw ? 'draw' : 'lose');
    } else if (myTurn) {
      st.textContent = 'Sizning navbatingiz';
      st.classList.add('mine');
    } else {
      st.textContent = 'Raqib yurishini kuting…';
    }

    const resign = $('btn-resign');
    resign.classList.toggle('hidden', !playing);
    if (!playing) resetResign();

    const rematch = $('btn-rematch');
    rematch.classList.toggle('hidden', s.status !== 'FINISHED');
    rematch.disabled = !!(me && me.wantsRematch);
    setAct(rematch, '🔄', me && me.wantsRematch ? 'Kutilmoqda…' : 'Yana o‘ynash');
  }

  function renderTicTacToe(s, myTurn) {
    buildBoard(s.size || 3);
    [...boardEl.children].forEach((b, i) => {
      const v = s.board[i];
      b.textContent = v || '';
      b.className = 'cell' + (v ? ' ' + v : '') + (myTurn ? ' mine-turn' : '') +
        (s.line && s.line.includes(i) ? ' win' : '');
      b.disabled = !(myTurn && !v);
    });
  }

  // ---------- Blockade: qoidalar (serverdagi bilan bir xil, oldindan tekshirish uchun) ----------
  const LAST = 8;
  const DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  function blocked(walls, r, c, dr, dc) {
    const nr = r + dr, nc = c + dc;
    if (nr < 0 || nr > LAST || nc < 0 || nc > LAST) return true;
    if (dr !== 0) {
      const top = Math.min(r, nr);
      return walls.some((w) => w.o === 'h' && w.r === top && (w.c === c || w.c === c - 1));
    }
    const left = Math.min(c, nc);
    return walls.some((w) => w.o === 'v' && w.c === left && (w.r === r || w.r === r - 1));
  }
  const atGoal = (g, p) => (g.kind === 'cell' ? p.r === g.r && p.c === g.c : p.r === g.row);
  function hasPath(walls, from, goal) {
    const seen = new Set([from.r * 9 + from.c]);
    const q = [from];
    while (q.length) {
      const p = q.shift();
      if (atGoal(goal, p)) return true;
      for (const [dr, dc] of DIRS) {
        if (blocked(walls, p.r, p.c, dr, dc)) continue;
        const k = (p.r + dr) * 9 + p.c + dc;
        if (!seen.has(k)) { seen.add(k); q.push({ r: p.r + dr, c: p.c + dc }); }
      }
    }
    return false;
  }
  function conflicts(walls, w) {
    return walls.some((x) => {
      if (x.o === w.o) {
        return w.o === 'h'
          ? x.r === w.r && Math.abs(x.c - w.c) <= 1
          : x.c === w.c && Math.abs(x.r - w.r) <= 1;
      }
      return x.r === w.r && x.c === w.c;
    });
  }
  // Devor qo'yib bo'ladimi? Bo'lmasa sababini qaytaradi
  function wallProblem(bk, w) {
    if (conflicts(bk.walls, w)) return 'Bu yerda boshqa devor bor';
    const next = [...bk.walls, w];
    if (!hasPath(next, bk.pawns.X, bk.goals.X) || !hasPath(next, bk.pawns.O, bk.goals.O)) {
      return 'Yo‘lni butunlay to‘sib bo‘lmaydi';
    }
    return null;
  }

  // ---------- Blockade: chizish ----------
  // O o'yinchi 1- va 2-rejimda taxtani aylantirib ko'radi: o'zi doim pastda bo'ladi.
  const isFlipped = (s) => s.bk.mode !== 'same' && s.you === 'O';
  const cellMap = (s, r, c) => (isFlipped(s) ? [8 - r, 8 - c] : [r, c]);
  const wallMap = (s, r, c) => (isFlipped(s) ? [7 - r, 7 - c] : [r, c]);

  function wallEl(dr, dc, o, cls) {
    const w = document.createElement('div');
    w.className = `bk-wall ${o} ${cls || ''}`;
    w.style.setProperty('--r', dr);
    w.style.setProperty('--c', dc);
    $('bk-board').appendChild(w);
    return w;
  }

  function renderBlockade(s, myTurn) {
    const bk = s.bk;
    const boardBk = $('bk-board');
    boardBk.textContent = '';

    for (let dr = 0; dr < 9; dr++) {
      for (let dc = 0; dc < 9; dc++) {
        const [r, c] = cellMap(s, dr, dc);
        const cell = document.createElement('div');
        cell.className = 'bk-cell';

        const gx = bk.goals.X, go = bk.goals.O;
        if (gx.kind === 'cell') {
          if (gx.r === r && gx.c === c) { cell.classList.add('flag'); cell.textContent = '🚩'; }
        } else {
          const toX = gx.row === r, toO = go.row === r;
          if (toX && toO) cell.classList.add('goal-both');
          else if (toX) cell.classList.add('goal-X');
          else if (toO) cell.classList.add('goal-O');
        }

        for (const sym of ['X', 'O']) {
          const p = bk.pawns[sym];
          if (p.r === r && p.c === c) {
            cell.textContent = '';
            const pawn = document.createElement('div');
            pawn.className = `pawn ${sym}` + (sym === s.you ? ' me' : '');
            cell.appendChild(pawn);
          }
        }

        if (myTurn && bk.legal.some((m) => m.r === r && m.c === c)) {
          cell.classList.add('legal');
          cell.onclick = () => sendMove({ type: 'move', r, c });
        }
        boardBk.appendChild(cell);
      }
    }

    bk.walls.forEach((w) => {
      const [dr, dc] = wallMap(s, w.r, w.c);
      wallEl(dr, dc, w.o);
    });

    // Sudraladigan devorlar
    const canWall = myTurn && bk.wallsLeft[s.you] > 0;
    const tray = $('bk-tray');
    tray.classList.toggle('hidden', s.status === 'FINISHED');
    tray.classList.toggle('disabled', !canWall);

    let help;
    if (s.status === 'FINISHED') help = '';
    else if (!myTurn) help = 'Raqib o‘ylayapti…';
    else if (bk.mode === 'flag') help = '🚩 Bayroqqa birinchi yeting. Yashil nuqtaga bosing yoki devorni sudrab qo‘ying';
    else if (bk.mode === 'same') help = 'Tepa qatorga birinchi yeting. Yashil nuqtaga bosing yoki devorni sudrab qo‘ying';
    else help = 'Raqib tomonga birinchi yeting. Yashil nuqtaga bosing yoki devorni sudrab qo‘ying';
    if (myTurn && bk.wallsLeft[s.you] <= 0) help = 'Devorlaringiz tugadi — faqat yura olasiz';
    $('bk-help').textContent = help;
  }

  // ---------- Blockade: devorni barmoq bilan sudrash ----------
  function cancelDrag() {
    if (!drag) return;
    drag.ghost.remove();
    if (drag.preview) drag.preview.remove();
    drag.piece.classList.remove('dragging');
    drag = null;
  }

  // Barmoq turgan nuqtaga eng yaqin devor joyi (ko'rinadigan taxta bo'yicha)
  function snapSlot(x, y) {
    const board = $('bk-board');
    const rect = board.getBoundingClientRect();
    const g = parseFloat(getComputedStyle(board).getPropertyValue('--gpx')) || 6;
    const unit = (rect.width + g) / 9; // katak + oraliq
    const lx = x - rect.left, ly = y - rect.top;
    const margin = unit * 0.6;
    if (lx < -margin || ly < -margin || lx > rect.width + margin || ly > rect.height + margin) return null;
    const clamp = (v) => Math.max(0, Math.min(7, v));
    return { dr: clamp(Math.round(ly / unit) - 1), dc: clamp(Math.round(lx / unit) - 1) };
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    // Barmoq devorni yopib qo'ymasligi uchun telefonda devor barmoqdan tepada turadi
    const lift = e.pointerType === 'mouse' ? 0 : 56;
    const x = e.clientX, y = e.clientY - lift;
    drag.ghost.style.left = x + 'px';
    drag.ghost.style.top = y + 'px';

    const slot = snapSlot(x, y);
    if (drag.preview && !drag.preview.isConnected) drag.preview = null;
    if (!slot) {
      drag.slot = null;
      drag.ghost.classList.remove('hidden');
      if (drag.preview) { drag.preview.remove(); drag.preview = null; }
      return;
    }
    drag.ghost.classList.add('hidden');
    const [r, c] = wallMap(state, slot.dr, slot.dc);
    const problem = wallProblem(state.bk, { r, c, o: drag.o });
    drag.slot = { r, c, problem };
    if (!drag.preview) drag.preview = wallEl(slot.dr, slot.dc, drag.o, 'preview');
    drag.preview.style.setProperty('--r', slot.dr);
    drag.preview.style.setProperty('--c', slot.dc);
    drag.preview.classList.toggle('bad', !!problem);
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const { slot, o } = drag;
    cancelDrag();
    if (!slot) return;
    if (slot.problem) return toast(slot.problem);
    sendMove({ type: 'wall', r: slot.r, c: slot.c, o });
  }

  document.querySelectorAll('.wall-piece').forEach((piece) => {
    piece.addEventListener('pointerdown', (e) => {
      if (!state || state.gameType !== 'blockade' || state.status !== 'IN_PROGRESS') return;
      if (state.turn !== state.you) return toast('Hozir raqibning navbati');
      if (state.bk.wallsLeft[state.you] <= 0) return toast('Devorlaringiz tugadi');
      e.preventDefault();
      cancelDrag();
      const o = piece.dataset.o;
      const ghost = document.createElement('div');
      ghost.className = 'wall-ghost ' + o;
      ghost.style.setProperty('--len', $('bk-board').getBoundingClientRect().width * 0.21 + 'px');
      document.body.appendChild(ghost);
      piece.classList.add('dragging');
      drag = { id: e.pointerId, o, piece, ghost, preview: null, slot: null };
      onDragMove(e);
    });
  });
  window.addEventListener('pointermove', onDragMove, { passive: false });
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', cancelDrag);

  // ---------- Boshlang'ich holat ----------
  try { $('name').value = localStorage.getItem('pz_name') || ''; } catch {}
  const roomFromLink = new URLSearchParams(location.search).get('room');
  if (roomFromLink) $('code').value = roomFromLink.toUpperCase().slice(0, 6);
  $('bk-walls-row').classList.toggle('hidden', $('bk-mode').value !== 'same');
  session = loadSession();
})();
