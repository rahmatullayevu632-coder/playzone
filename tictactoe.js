// X-O: 3x3, 4x4 yoki 5x5 taxta.
// Yutish uchun ketma-ket nechta belgi kerakligi WIN_LEN jadvalida.

const SIZES = [3, 4, 5];
const WIN_LEN = { 3: 3, 4: 4, 5: 4 };

function normalizeOptions(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const size = SIZES.includes(Number(o.size)) ? Number(o.size) : 3;
  return { size, winLen: WIN_LEN[size] };
}

// Taxtadagi barcha yutuvchi chiziqlar: gorizontal, vertikal va ikki diagonal
function buildLines(size, len) {
  const lines = [];
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      for (const [dr, dc] of dirs) {
        const er = r + dr * (len - 1);
        const ec = c + dc * (len - 1);
        if (er < 0 || er >= size || ec < 0 || ec >= size) continue;
        const line = [];
        for (let k = 0; k < len; k++) line.push((r + dr * k) * size + (c + dc * k));
        lines.push(line);
      }
    }
  }
  return lines;
}

function create(options, starter = 'X') {
  const { size, winLen } = normalizeOptions(options);
  return {
    size,
    winLen,
    board: Array(size * size).fill(null),
    turn: starter,
    winner: null,
    line: null,
    draw: false,
    finished: false,
  };
}

function checkWinner(state) {
  for (const line of buildLines(state.size, state.winLen)) {
    const first = state.board[line[0]];
    if (first && line.every((i) => state.board[i] === first)) return { winner: first, line };
  }
  return null;
}

function applyMove(state, symbol, index) {
  if (state.finished) return { ok: false, error: "O'yin tugagan" };
  if (!Number.isInteger(index) || index < 0 || index >= state.board.length) {
    return { ok: false, error: "Noto'g'ri katak" };
  }
  if (state.turn !== symbol) return { ok: false, error: 'Hozir sizning navbatingiz emas' };
  if (state.board[index] !== null) return { ok: false, error: 'Bu katak band' };

  state.board[index] = symbol;

  const result = checkWinner(state);
  if (result) {
    state.winner = result.winner;
    state.line = result.line;
    state.finished = true;
  } else if (state.board.every((c) => c !== null)) {
    state.draw = true;
    state.finished = true;
  } else {
    state.turn = symbol === 'X' ? 'O' : 'X';
  }
  return { ok: true };
}

module.exports = { create, applyMove, checkWinner, normalizeOptions, buildLines, WIN_LEN };
