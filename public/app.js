(() => {
  'use strict';

  const socket = io();
  const $ = (id) => document.getElementById(id);
  const views = { home: $('view-home'), lobby: $('view-lobby'), game: $('view-game') };

  const MODE_NAMES = {
    face: 'Bir-biriga qarab borish',
    flag: 'O‘rtadagi bayroqqa borish',
    same: 'Ikkalasi bir tomonga borish',
  };

  let session = null; // { code, token }
  let state = null;   // serverdan kelgan oxirgi holat
  let tool = 'move';  // Blockade: 'move' | 'h' | 'v'
  let pending = null; // Blockade: tasdiqlanmagan devor { o, dr, dc }
  let seenHit;        // Blockade: oxirgi ko'rsatilgan zarba (qayta ko'rsatmaslik uchun)
  let clockBase = null; // soat: { X, O, turn, at }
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
    pending = null;
    tool = 'move';
    seenHit = undefined;
    clockBase = null;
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

  socket.on('room:state', (s) => {
    // Navbat almashganda devor rejimidan "Yurish"ga qaytamiz
    if (!state || state.turn !== s.turn || state.round !== s.round) { pending = null; tool = 'move'; }
    render(s);
  });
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
  function resetResign() {
    clearTimeout(resignTimer);
    const b = $('btn-resign');
    b.classList.remove('confirm');
    b.textContent = '🏳️ Taslim bo‘lish';
  }
  $('btn-resign').onclick = () => {
    const b = $('btn-resign');
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm');
      b.textContent = 'Rostdanmi? Yana bosing';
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
        pending = null;
        $('game-error').textContent = res.error;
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

  // ---------- Umumiy: o'yinchi kartochkalari ----------
  function renderPlayer(el, p, active, extra) {
    el.textContent = '';
    el.classList.toggle('active', !!active);
    el.classList.toggle('offline', !!p && !p.connected);
    if (!p) { el.textContent = '—'; return; }
    const n = document.createElement('div');
    n.className = 'pname';
    n.textContent = p.name + (p.isHost ? ' 👑' : '');
    const m = document.createElement('div');
    m.className = 'pmeta';
    const sym = document.createElement('b');
    sym.className = 'sym-' + p.symbol;
    sym.textContent = p.symbol;
    m.append(sym, ` · 🏆 ${p.wins}` + (extra || '') + (p.connected ? '' : ' · aloqa yo‘q'));
    const tm = document.createElement('div');
    tm.className = 'ptime';
    tm.dataset.sym = p.symbol;
    el.append(n, m, tm);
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
    b.onclick = () => socket.emit('emoji:send', { i }, () => {});
    bar.appendChild(b);
  });
  socket.on('emoji:show', ({ from, emoji }) => {
    const r = $(from === 'X' ? 'p-x' : 'p-o').getBoundingClientRect();
    const d = document.createElement('div');
    d.className = 'float-emoji';
    d.textContent = emoji;
    d.style.left = r.left + r.width / 2 + 'px';
    d.style.top = r.bottom - 10 + 'px';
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

    const px = s.players.find((p) => p.symbol === 'X');
    const po = s.players.find((p) => p.symbol === 'O');
    const playing = s.status === 'IN_PROGRESS';
    const left = (sym) => (isBk ? ` · 🧱 ${s.bk.wallsLeft[sym]}` : '');
    renderPlayer($('p-x'), px, playing && s.turn === 'X', left('X'));
    renderPlayer($('p-o'), po, playing && s.turn === 'O', left('O'));

    clockBase = { X: s.clock.X, O: s.clock.O, turn: s.clockTurn, at: performance.now() };
    updateClocks();
    $('emoji-bar').classList.remove('hidden');

    const myTurn = playing && s.turn === s.you;
    if (isBk) { renderBlockade(s, myTurn); detectHit(s); }
    else renderTicTacToe(s, myTurn);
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
      st.textContent = isBk ? 'Sizning navbatingiz' : `Sizning navbatingiz (${s.you})`;
    } else {
      st.textContent = 'Raqib yurishini kuting…';
    }

    const resign = $('btn-resign');
    resign.classList.toggle('hidden', !playing);
    if (!playing) resetResign();

    const rematch = $('btn-rematch');
    rematch.classList.toggle('hidden', s.status !== 'FINISHED');
    const me = s.players.find((p) => p.symbol === s.you);
    rematch.disabled = !!(me && me.wantsRematch);
    rematch.textContent = me && me.wantsRematch ? 'Raqib kutilmoqda…' : 'Yana o‘ynash';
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

  // ---------- Blockade ----------
  function setTool(t) {
    tool = t;
    pending = null;
    if (state) render(state);
  }
  $('tool-move').onclick = () => setTool('move');
  $('tool-h').onclick = () => setTool('h');
  $('tool-v').onclick = () => setTool('v');

  function el(cls, row, col, parent) {
    const d = document.createElement('div');
    d.className = cls;
    d.style.gridRow = row;
    d.style.gridColumn = col;
    parent.appendChild(d);
    return d;
  }

  function renderBlockade(s, myTurn) {
    const bk = s.bk;
    // O o'yinchi 1- va 2-rejimda taxtani aylantirib ko'radi: o'zi doim pastda bo'ladi.
    const flip = bk.mode !== 'same' && s.you === 'O';
    const cellMap = (r, c) => (flip ? [8 - r, 8 - c] : [r, c]); // o'ziga teskari: ikki tomonga ishlaydi
    const wallMap = (r, c) => (flip ? [7 - r, 7 - c] : [r, c]);

    const hasWalls = bk.wallsLeft[s.you] > 0;
    if (!hasWalls && tool !== 'move') tool = 'move';
    $('tool-move').classList.toggle('on', tool === 'move');
    $('tool-h').classList.toggle('on', tool === 'h');
    $('tool-v').classList.toggle('on', tool === 'v');
    $('tool-move').disabled = !myTurn;
    $('tool-h').disabled = !myTurn || !hasWalls;
    $('tool-v').disabled = !myTurn || !hasWalls;

    const boardBk = $('bk-board');
    boardBk.textContent = '';

    // Kataklar
    for (let dr = 0; dr < 9; dr++) {
      for (let dc = 0; dc < 9; dc++) {
        const [r, c] = cellMap(dr, dc);
        const cell = el('bk-cell', 2 * dr + 1, 2 * dc + 1, boardBk);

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
            pawn.textContent = sym;
            cell.appendChild(pawn);
          }
        }

        if (myTurn && tool === 'move' && bk.legal.some((m) => m.r === r && m.c === c)) {
          cell.classList.add('legal');
          cell.onclick = () => sendMove({ type: 'move', r, c });
        }
      }
    }

    // Qo'yilgan devorlar
    const place = (w, cls) => {
      const [dr, dc] = wallMap(w.r, w.c);
      return w.o === 'h'
        ? el(cls, 2 * dr + 2, `${2 * dc + 1} / span 3`, boardBk)
        : el(cls, `${2 * dr + 1} / span 3`, 2 * dc + 2, boardBk);
    };
    bk.walls.forEach((w) => place(w, 'bk-wall'));

    // Devor qo'yish joylari (faqat devor rejimida va o'z navbatida)
    if (myTurn && (tool === 'h' || tool === 'v')) {
      for (let dr = 0; dr < 8; dr++) {
        for (let dc = 0; dc < 8; dc++) {
          const slot = tool === 'h'
            ? el('bk-slot h', 2 * dr + 2, `${2 * dc + 1} / span 2`, boardBk)
            : el('bk-slot v', `${2 * dr + 1} / span 2`, 2 * dc + 2, boardBk);
          // Sichqoncha ustiga kelganda: haqiqiy devor o'lchamida (3 katak) namuna
          let hov = null;
          slot.onmouseenter = () => {
            const [r, c] = wallMap(dr, dc);
            hov = place({ r, c, o: tool }, 'bk-wall preview hover');
          };
          slot.onmouseleave = () => { if (hov) hov.remove(); hov = null; };
          slot.onclick = () => {
            if (pending && pending.o === tool && pending.dr === dr && pending.dc === dc) {
              const [r, c] = wallMap(dr, dc);
              sendMove({ type: 'wall', r, c, o: tool });
            } else {
              pending = { o: tool, dr, dc };
              renderBlockade(s, myTurn);
            }
          };
        }
      }
      if (pending) {
        const [r, c] = wallMap(pending.dr, pending.dc);
        place({ r, c, o: pending.o }, 'bk-wall preview');
      }
    }

    // Yordam matni
    let help = 'Yo‘l bo‘ylab 1 katak yuring. Raqib yonida tursa, ustidan sakrashingiz mumkin.';
    if (bk.mode === 'flag') help = '🚩 Markazdagi bayroqqa birinchi yetgan yutadi. ' + help;
    else if (bk.mode === 'same') help = 'Ikkalangiz ham tepa qatorga borasiz: kim birinchi yetsa, yutadi. ' + help;
    else help = 'Raqibning qatoriga birinchi yetgan yutadi. ' + help;
    if (tool !== 'move') help = 'Devor 2 katak uzunlikda. Joyni bir marta bosing, tasdiqlash uchun yana bosing.';
    if (!myTurn && s.status === 'IN_PROGRESS') help = 'Raqib o‘ylayapti…';
    $('bk-help').textContent = help;
  }

  // ---------- Boshlang'ich holat ----------
  try { $('name').value = localStorage.getItem('pz_name') || ''; } catch {}
  const roomFromLink = new URLSearchParams(location.search).get('room');
  if (roomFromLink) $('code').value = roomFromLink.toUpperCase().slice(0, 6);
  $('bk-walls-row').classList.toggle('hidden', $('bk-mode').value !== 'same');
  session = loadSession();
})();
