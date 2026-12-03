// Ridge Nonogram solver — my own implementation, written in this session.
// One program answers 10 nonogram instances in a single run.
//   node /bot/main.ts            (sandbox: /input -> /output)
//   MAKEFUN_INPUT_DIR=... MAKEFUN_OUTPUT_DIR=... node main.ts   (local)
//
// Method: exact DP line solving to a fixed point, probing, then depth-first
// search. Probing tries each unknown cell both ways with propagation only;
// a value that contradicts is ruled out, and cells both trials agree on are
// forced. Search then branches on the first unknown cell of the line with
// the fewest unknowns. The search is budgeted by counted work (line solves),
// never by the wall clock, so two runs write identical bytes. Unsolved
// puzzles still get a valid-format grid (unknown cells written as '.').
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Clue = number[];
type Puzzle = { width: number; height: number; rows: Clue[]; cols: Clue[] };

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const parts = lines[0].split(' ');
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (l: string): Clue => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// One solver per puzzle. Scratch buffers are allocated once and reused so the
// hot line-solve loop allocates nothing.
class Solver {
  p: Puzzle;
  work: number;
  workLimit: number;
  softLimit: number;
  aborted: boolean;
  maxL: number;
  fwd: Uint8Array;
  bwd: Uint8Array;
  preE: Int32Array;
  preF: Int32Array;
  canEmpty: Uint8Array;
  fillMark: Int32Array;
  lineBuf: Int8Array;
  lineOut: Int8Array;
  rowDirty: Uint8Array;
  colDirty: Uint8Array;

  constructor(p: Puzzle, workLimit: number) {
    this.p = p;
    this.work = 0;
    this.workLimit = workLimit;
    this.softLimit = workLimit;
    this.aborted = false;
    const L = Math.max(p.width, p.height);
    let K = 0;
    for (const c of p.rows) K = Math.max(K, c.length);
    for (const c of p.cols) K = Math.max(K, c.length);
    this.maxL = L;
    this.fwd = new Uint8Array((K + 1) * (L + 1));
    this.bwd = new Uint8Array((K + 1) * (L + 2));
    this.preE = new Int32Array(L + 1);
    this.preF = new Int32Array(L + 1);
    this.canEmpty = new Uint8Array(L);
    this.fillMark = new Int32Array(L + 1);
    this.lineBuf = new Int8Array(L);
    this.lineOut = new Int8Array(L);
    this.rowDirty = new Uint8Array(p.height);
    this.colDirty = new Uint8Array(p.width);
  }

  // Exact line solve: cells every consistent placement agrees on are written
  // to out; returns false when no placement fits the line at all.
  solveLine(line: Int8Array, clue: Clue, out: Int8Array): boolean {
    this.work++;
    const L = line.length;
    const k = clue.length;
    // FIXED stride (max line length): scratch is shared across rows and
    // columns of different lengths.
    const W1 = this.maxL + 1;
    const W2 = this.maxL + 2;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const preE = this.preE;
    const preF = this.preF;
    preE[0] = 0;
    preF[0] = 0;
    for (let i = 0; i < L; i++) {
      preE[i + 1] = preE[i] + (line[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a: number, b: number): boolean => preE[b] - preE[a] === 0;
    const noFilled = (a: number, b: number): boolean => preF[b] - preF[a] === 0;
    // fwd[j][i]: first j blocks fit inside [0, i)
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    // bwd[j][i]: blocks j..k-1 fit inside [i, L)
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    // bwd[j][L] is never written by the loop below (it only fills 0..L-1),
    // yet it is read; the scratch arrays are reused across lines of
    // different lengths, so a longer line's stale value would leak in.
    // With blocks still unplaced (j < k) nothing fits in an empty suffix.
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    const canEmpty = this.canEmpty;
    canEmpty.fill(0, 0, L);
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    const fillMark = this.fillMark;
    fillMark.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right =
          j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Line solving to a fixed point on grid (changed in place).
  // Returns 'solved' | 'stuck' | 'contradiction'. When seedRow/seedCol are
  // given, only that row and column start dirty: the caller guarantees the
  // rest of the grid is already at a fixed point (a single-cell trial), so
  // a trial costs only the lines its change can reach.
  // A full grid is verified clue by clue before it counts as solved: a
  // line that became full through another line's solve is skipped by the
  // loop below, so the loop alone cannot vouch for it.
  propagate(grid: Int8Array, seedRow: number = -1, seedCol: number = -1): string {
    const { width: W, height: H, rows, cols } = this.p;
    const rowDirty = this.rowDirty;
    const colDirty = this.colDirty;
    if (seedRow >= 0) {
      rowDirty.fill(0);
      colDirty.fill(0);
      rowDirty[seedRow] = 1;
      colDirty[seedCol] = 1;
    } else {
      rowDirty.fill(1);
      colDirty.fill(1);
    }
    const rowBuf = this.lineBuf;
    const rowOut = this.lineOut;
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x];
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (this.work >= this.softLimit) {
          // A soft cap (one probe call's allowance) only ends this pass;
          // only the hard work limit aborts the whole search.
          if (this.work >= this.workLimit) this.aborted = true;
          return 'stuck';
        }
        if (!this.solveLine(rowBuf.subarray(0, W), rows[y], rowOut.subarray(0, W))) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x];
            colDirty[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          rowBuf[y] = grid[y * W + x];
          if (rowBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (this.work >= this.softLimit) {
          // A soft cap (one probe call's allowance) only ends this pass;
          // only the hard work limit aborts the whole search.
          if (this.work >= this.workLimit) this.aborted = true;
          return 'stuck';
        }
        if (!this.solveLine(rowBuf.subarray(0, H), cols[x], rowOut.subarray(0, H))) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (rowOut[y] !== rowBuf[y]) {
            grid[y * W + x] = rowOut[y];
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  // Whether a full grid satisfies every row and column clue.
  verify(grid: Int8Array): boolean {
    const { width: W, height: H, rows, cols } = this.p;
    const clueOf = (get: (i: number) => number, n: number): number[] => {
      const out: number[] = [];
      let run = 0;
      for (let i = 0; i < n; i++) {
        if (get(i) === FILLED) run++;
        else if (run > 0) {
          out.push(run);
          run = 0;
        }
      }
      if (run > 0) out.push(run);
      return out;
    };
    const same = (a: number[], b: number[]): boolean =>
      a.length === b.length && a.every((v, i) => v === b[i]);
    for (let y = 0; y < H; y++)
      if (!same(clueOf((x) => grid[y * W + x], W), rows[y])) return false;
    for (let x = 0; x < W; x++)
      if (!same(clueOf((y) => grid[y * W + x], H), cols[x])) return false;
    return true;
  }

  // One trial: set cell to value on a copy, propagate. Returns the copy and
  // its status. A trial that solves is a full solution.
  trial(grid: Int8Array, cell: number, value: number): { grid: Int8Array; status: string } {
    const g = grid.slice();
    g[cell] = value;
    const { width: W } = this.p;
    // Only the trial cell's row and column can move: the rest of the grid
    // is already at a fixed point.
    const status = this.propagate(g, (cell / W) | 0, cell % W);
    return { grid: g, status };
  }

  // Probing on grid (changed in place): propagate, then try every unknown
  // cell both ways. A value that contradicts rules the cell to the other
  // value (adopting the surviving trial's whole grid); cells both trials
  // agree on are forced. Repeats until a full pass moves nothing.
  // Returns 'solved' | 'stuck' | 'contradiction'.
  probe(grid: Int8Array, cap: number): string {
    const savedLimit = this.softLimit;
    this.softLimit = Math.min(this.workLimit, this.work + cap);
    const out = this.probeInner(grid);
    this.softLimit = savedLimit;
    return out;
  }

  probeInner(grid: Int8Array): string {
    let r = this.propagate(grid);
    if (r !== 'stuck') return r;
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (this.aborted || this.work >= this.softLimit) return 'stuck';
        if (grid[cell] !== UNKNOWN) continue;
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        if (this.aborted || this.work >= this.softLimit) return 'stuck';
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'solved') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            r = this.propagate(grid);
            if (r !== 'stuck') return r;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // Depth-first search from grid (a copy owned by this call). Probing runs
  // only at the root; deeper nodes propagate only.
  dfs(grid: Int8Array, depth: number): Int8Array | null {
    if (this.aborted || this.work >= this.workLimit) {
      this.aborted = true;
      return null;
    }
    this.softLimit = this.workLimit;
    // Probe only at the root: on puzzles where probing bites (i005) it
    // settles nearly everything up front, and deeper probes cost more
    // than they prune; deeper nodes propagate only.
    const status = depth === 0 ? this.probe(grid, 150000) : this.propagate(grid);
    if (status === 'solved') return grid;
    if (status === 'contradiction' || this.aborted) return null;
    const cell = this.branchCell(grid);
    if (cell < 0) return null;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const solved = this.dfs(g, depth + 1);
      if (solved !== null) return solved;
      if (this.aborted) return null;
    }
    return null;
  }

  // The unknown cell to branch on: the first unknown cell of the line with
  // the fewest unknown cells (rows first, then columns, lowest index wins).
  branchCell(grid: Int8Array): number {
    const { width: W, height: H } = this.p;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  solve(): { grid: Int8Array; solved: boolean; work: number } {
    const start = new Int8Array(this.p.width * this.p.height);
    const solved = this.dfs(start, 0);
    if (solved !== null) return { grid: solved, solved: true, work: this.work };
    // Fall back to the propagated partial grid so the answer is well-formed.
    const partial = new Int8Array(this.p.width * this.p.height);
    const keepWork = this.work;
    this.work = 0;
    this.aborted = false;
    this.propagate(partial);
    this.work = keepWork;
    return { grid: partial, solved: false, work: this.work };
  }
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Per-puzzle work caps by cell count; the whole set stays far inside 60 s.
// These are work units (line solves), not time.
function workCapFor(cells: number): number {
  if (cells <= 700) return 60000;
  if (cells <= 2200) return 200000;
  return 200000;
}
// One global work budget for the whole set, so the run always stays well
// inside the 60-second wall even if every puzzle burns its cap. Puzzles
// are answered in order; a puzzle gets the smaller of its own cap and
// what is left of the global budget.
let remaining = 600000;
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const cap = Math.min(workCapFor(puzzle.width * puzzle.height), Math.max(0, remaining));
  const solver = new Solver(puzzle, cap);
  const { grid, work } = solver.solve();
  remaining -= work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
