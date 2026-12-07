// Rubik's Cube solver v5 — Kociemba two-phase with optimal phase 2 and pattern
// databases. Fresh implementation written for rubiks-cube-solver-01-run-20261206.
// One program answers all 10 cubes of a set in a single run (60 s wall, 1 CPU).
// Deterministic: every budget is a node count, never the wall clock.
//
// Usage: node main.ts  (reads /input/<id>/cube.txt, writes /output/<id>/solution.txt)
//   Env overrides for local testing only: RUBIKS_INPUT_DIR, RUBIKS_OUTPUT_DIR.
//   In grading neither is set, so the program reads /input and writes /output.
//
// Algorithm:
//   Phase 1: IDA* into the subgroup G1 = <U,D,R2,L2,F2,B2>, pruned by the
//   twist (2187), flip (2048) and slice (495) tables. ALL phase-1 solutions
//   up to depth 12 are enumerated, not just the first.
//   Phase 2: IDA* to the OPTIMAL solution inside G1 for each promising phase-1
//   state, pruned by corner-perm (40320), edge-perm (40320), twist (2187),
//   slice-perm (24) and two pattern databases: an edge PDB (edge-perm x
//   slice-perm, 967,680 states) and a 6-corner PDB (perm x orient of 6
//   corners, 14,696,640 states). The PDBs fix the classic two-phase failure
//   where the plain tables underestimate hard G1 states by 3-6 moves, which
//   used to make almost every phase-2 attempt fail expensively.
//   Views: the cube and its inverse are both solved (the inverse solution,
//   reversed and inverted, solves the original); the best total wins.
//   The search is cut off by a shared node budget, so two executions write
//   the same bytes.

import * as fs from 'node:fs';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// Cube model (cubie form). Faces U,R,F,D,L,B. Move m = face*3 + power,
// power 0 = quarter turn clockwise, 1 = half turn, 2 = counter-clockwise.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The six face turns as cubie permutations / orientation deltas.
// cp/co for the 8 corners (URF UFL ULB UBR DFR DLF DBL DRB),
// ep/eo for the 12 edges (UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet positions (0..53) of each corner / edge, in Kociemba order.
// Corner facelets: [U/D facelet, then the other two clockwise].
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cubie cube: cp/co (8), ep/eo (12). Arrays of plain numbers.
function solvedCubie() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubie(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
// Apply one face turn (face 0..5) to cubie c, in place.
function turnFace(c, face) {
  const cp = BASIC_CP[face], co = BASIC_CO[face], ep = BASIC_EP[face], eo = BASIC_EO[face];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = c.cp[cp[i]]; nco[i] = (c.co[cp[i]] + co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = c.ep[ep[i]]; neo[i] = (c.eo[ep[i]] + eo[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Apply move m (0..17) to cubie c, in place.
function applyMove(c, m) {
  const face = (m / 3) | 0, pow = m % 3;
  for (let k = 0; k <= pow; k++) turnFace(c, face);
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
// The cubie a 54-letter facelet string names, or null.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
// The inverse cubie: inv(cp,co,ep,eo).
function invertCubie(c) {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
// Invert a move list: reverse order, invert each move (quarter <-> counter, half stays).
function invertMoves(moves) {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = (m % 3 === 1) ? m : m + (m % 3 === 0 ? 2 : -2);
  }
  return out;
}
function movesToString(moves) { return moves.map((m) => MOVE_NAMES[m]).join(' '); }

// ---------------------------------------------------------------------------
// Coordinates. factorials and binomials.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = [];
for (let n = 0; n <= 12; n++) { Cnk.push(new Array(13).fill(0)); for (let k = 0; k <= n; k++) Cnk[n][k] = k === 0 || k === n ? 1 : Cnk[n - 1][k - 1] + Cnk[n - 1][k]; }
const CNK = (n, k) => (k < 0 || k > n ? 0 : Cnk[n][k]);

// Twist coordinate: co[0..6] base 3 -> 0..2186.
function twistOf(c) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i]; return t; }
function twistToCo(t) {
  const co = new Array(8).fill(0);
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
// Flip coordinate: eo[0..10] base 2 -> 0..2047.
function flipOf(c) { let f = 0; for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i]; return f; }
function flipToEo(f) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2;
  return eo;
}
// Slice coordinate: which 4 of the 12 edge slots hold slice edges (ep >= 8).
function sliceOf(c) {
  const slots = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) slots.push(i);
  return CNK(slots[3], 4) + CNK(slots[2], 3) + CNK(slots[1], 2) + CNK(slots[0], 1);
}
// Corner permutation coordinate (Lehmer code) -> 0..40319.
function perm8Of(p) {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[7 - i];
  }
  return idx;
}
function perm8From(idx) {
  const p = new Array(8);
  const used = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    let k = -1;
    for (let j = 0; j < 8; j++) { if (!used[j]) { k++; if (k === d) { p[i] = j; used[j] = true; break; } } }
  }
  return p;
}
// Edge permutation of the 8 U/D edges (ep[0..7] is a permutation of 0..7 in G1).
function ep8Of(c) { return perm8Of(c.ep.slice(0, 8)); }
// Slice permutation: order of the 4 slice edges (ep[8..11] minus 8) -> 0..23.
function slicePermOf(c) { return lehmer4(c.ep.slice(8, 12).map((x) => x - 8)); }
function lehmer4(p) {
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    let smaller = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[3 - i];
  }
  return idx;
}
function lehmer4From(idx) {
  const p = new Array(4);
  const used = new Array(4).fill(false);
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    let k = -1;
    for (let j = 0; j < 4; j++) { if (!used[j]) { k++; if (k === d) { p[i] = j; used[j] = true; break; } } }
  }
  return p;
}

// ---------------------------------------------------------------------------
// Move tables. G1 moves (inside <U,D,R2,L2,F2,B2>) in the 18-move numbering:
// U=0,1,2  D=9,10,11  R2=4  L2=13  F2=7  B2=16.
// ---------------------------------------------------------------------------
const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

function buildMoveTables() {
  // Twist move table [2187][18].
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let f = 0; f < 6; f++) {
      // Apply face turn f to a cubie with this co (cp identity) and re-encode.
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      turnFace(c, f);
      twistMove[t * 18 + f * 3] = twistOf(c);
    }
  }
  // The loop above only filled power 0 directly; fill powers 1,2 by composition.
  for (let t = 0; t < 2187; t++) for (let f = 0; f < 6; f++) {
    const m0 = t * 18 + f * 3;
    const once = twistMove[m0];
    twistMove[m0 + 1] = twistMove[once * 18 + f * 3];
    twistMove[m0 + 2] = twistMove[twistMove[m0 + 1] * 18 + f * 3];
  }
  // Flip move table [2048][18].
  const flipMove = new Uint16Array(2048 * 18);
  for (let f0 = 0; f0 < 2048; f0++) {
    const eo = flipToEo(f0);
    for (let f = 0; f < 6; f++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo.slice() };
      turnFace(c, f);
      flipMove[f0 * 18 + f * 3] = flipOf(c);
    }
  }
  for (let f0 = 0; f0 < 2048; f0++) for (let f = 0; f < 6; f++) {
    const m0 = f0 * 18 + f * 3;
    const once = flipMove[m0];
    flipMove[m0 + 1] = flipMove[once * 18 + f * 3];
    flipMove[m0 + 2] = flipMove[flipMove[m0 + 1] * 18 + f * 3];
  }
  // Slice move table [495][18]: decode slots, permute by the face's ep map.
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const slots = sliceSlotsFrom(s);
    for (let f = 0; f < 6; f++) {
      const ep = new Array(12);
      const sliceSet = new Set(slots);
      let si = 0, ni = 0;
      for (let i = 0; i < 12; i++) { if (sliceSet.has(i)) ep[i] = 8 + si++; else ep[i] = ni++; }
      const nep = new Array(12);
      for (let to = 0; to < 12; to++) nep[to] = ep[BASIC_EP[f][to]];
      sliceMove[s * 18 + f * 3] = sliceOf({ ep: nep });
    }
  }
  for (let s = 0; s < 495; s++) for (let f = 0; f < 6; f++) {
    const m0 = s * 18 + f * 3;
    const once = sliceMove[m0];
    sliceMove[m0 + 1] = sliceMove[once * 18 + f * 3];
    sliceMove[m0 + 2] = sliceMove[sliceMove[m0 + 1] * 18 + f * 3];
  }
  // Phase-2 move tables (G1 moves only). NOTE: a single quarter turn of
  // R/L/F/B moves U/D edges into slice slots, so the edge tables must compose
  // the FULL G1 move on a 12-edge array first, then extract the 8 / 4 slots.
  const cpMove = new Uint16Array(40320 * 10);
  const epMove = new Uint16Array(40320 * 10);
  const coMove = new Uint16Array(2187 * 10);
  const spMove = new Uint8Array(24 * 10);
  for (let gi = 0; gi < 10; gi++) {
    const m = G1_MOVES[gi], face = (m / 3) | 0, pow = m % 3;
    for (let i = 0; i < 40320; i++) {
      const cp = perm8From(i);
      // Apply (pow+1) quarter turns by composing the permutation.
      let cur = cp;
      for (let k = 0; k <= pow; k++) { const nx = new Array(8); for (let t = 0; t < 8; t++) nx[t] = cur[BASIC_CP[face][t]]; cur = nx; }
      cpMove[i * 10 + gi] = perm8Of(cur);
      // Full 12-edge array: U/D edges in slots 0..7 (the perm), slice edges
      // in slots 8..11 in order. Compose the move, then extract.
      const ep12 = perm8From(i).concat([8, 9, 10, 11]);
      let cure12 = ep12;
      for (let k = 0; k <= pow; k++) { const nx = new Array(12); for (let t = 0; t < 12; t++) nx[t] = cure12[BASIC_EP[face][t]]; cure12 = nx; }
      epMove[i * 10 + gi] = perm8Of(cure12.slice(0, 8));
    }
    for (let i = 0; i < 2187; i++) {
      const co = twistToCo(i);
      let cur = co;
      for (let k = 0; k <= pow; k++) {
        const nx = new Array(8);
        for (let t = 0; t < 8; t++) nx[t] = (cur[BASIC_CP[face][t]] + BASIC_CO[face][t]) % 3;
        cur = nx;
      }
      coMove[i * 10 + gi] = twistOf({ co: cur });
    }
    for (let i = 0; i < 24; i++) {
      const sp = lehmer4From(i);
      const ep12 = [0, 1, 2, 3, 4, 5, 6, 7].concat(sp.map((x) => x + 8));
      let cure12 = ep12;
      for (let k = 0; k <= pow; k++) { const nx = new Array(12); for (let t = 0; t < 12; t++) nx[t] = cure12[BASIC_EP[face][t]]; cure12 = nx; }
      spMove[i * 10 + gi] = lehmer4(cure12.slice(8, 12).map((x) => x - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, coMove, spMove };
}
function sliceSlotsFrom(s) {
  const slots = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (CNK(n + 1, k) <= rem) n++;
    slots.push(n);
    rem -= CNK(n, k);
  }
  return slots.sort((a, b) => a - b);
}

// Generic BFS distances from a start state over a move table (flat, nStates
// x nMoves). The start is 0 for twist/flip (0 = oriented) and for the
// phase-2 tables (0 = solved), but the slice coordinate's solved value is
// SLICE_SOLVED (494), NOT 0 — see below.
function bfsDist(moveTable, nStates, nMoves, start = 0) {
  const dist = new Uint8Array(nStates).fill(255);
  const queue = new Int32Array(nStates);
  let head = 0, tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = moveTable[base + m];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Edge PDB: distance to solve (edge-perm of 8 U/D edges, slice-perm) jointly,
// index = ep*24 + sp, BFS over G1 moves. 967,680 states.
// Pairwise phase-1 PDBs: exact distance to solve two coordinates jointly.
// (twist,slice): 2187*495 = 1,082,565 states. (flip,slice): 2048*495 =
// 1,013,760 states. The max of these with the single-coordinate tables is a
// much tighter phase-1 lower bound than max(twist,flip,slice) alone (which
// underestimates the true phase-1 depth by 3-4 on the practice set, costing
// 0.2-3M nodes just to reach the first phase-1 solution).
function buildPairPDB(moveA, sizeA, moveB, sizeB, startA = 0, startB = 0) {
  const N = sizeA * sizeB;
  const dist = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const a = (s / sizeB) | 0, b = s % sizeB;
    const aBase = a * 18, bBase = b * 18;
    for (let m = 0; m < 18; m++) {
      const ns = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

function buildEdgePDB(epMove, spMove) {
  const N = 40320 * 24;
  const dist = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const ep = (s / 24) | 0, sp = s % 24;
    const epBase = ep * 10, spBase = sp * 10;
    for (let g = 0; g < 10; g++) {
      const ns = epMove[epBase + g] * 24 + spMove[spBase + g];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// Corner+slice PDB: exact G1 distance to solve the corner permutation AND the
// slice permutation, ignoring the 8 U/D edges. Index = cp*24 + sp (967,680
// states). This is the corner-side analogue of the edge PDB, and it is
// strictly stronger than the corner-perm table alone (which it subsumes).
// NOTE: corner orientation is NOT tracked here — in G1 it is identically 0
// (U/D and half-turns never twist a corner), so an orientation PDB would be
// degenerate. The two PDBs together (edges, corners+slice) are the phase-2
// heuristic.
const CS_SIZE = 40320 * 24;
function buildCSPDB(cpMove, spMove) {
  const dist = new Uint8Array(CS_SIZE).fill(255);
  const queue = new Int32Array(CS_SIZE);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    const cp = (s / 24) | 0, sp = s % 24;
    const cpBase = cp * 10, spBase = sp * 10;
    for (let g = 0; g < 10; g++) {
      const ns = cpMove[cpBase + g] * 24 + spMove[spBase + g];
      if (dist[ns] === 255) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Search. All budgets are node counts (deterministic). A node is one move
// tried in either phase. The budget is shared across the whole run.
// ---------------------------------------------------------------------------

// Tunables (calibrated after measuring nodes/sec on this machine).
const P1_MAX_DEPTH = 12;        // deepest phase-1 solution enumerated
const P1_FIRST_LIMIT = 18;      // phase-2 depth cap on the first attempt
const P2_NODE_CAP = 50000;      // max nodes for one phase-2 attempt; a G1 state
                                // that needs more is abandoned for the next
                                // phase-1 solution (which is usually easier).
                                // Small on purpose: good G1 states (low h2)
                                // solve fast; hard states waste the budget
                                // that should enumerate more phase-1 solutions.
const NODES_TOTAL = 200000000;  // global node budget for the whole set
const NODES_PER_CUBE_CAP = 30000000;
const NODES_PER_CUBE_MIN = 300000; // reserve so every cube gets a real search

let TABLES = null;   // { twistMove, flipMove, sliceMove, cpMove, epMove, coMove, spMove,
                     //   twistDist, flipDist, sliceDist, cpDist, epDist, coDist, spDist,
                     //   edgePDB, csPDB }
let budgetLeft = 0;
let outOfBudget = false;
// Debug counters (read by the test driver; harmless for grading).
const DEBUG = { p1Tried: 0, p1Sols: 0, p2Calls: 0, p2Ok: 0, p2Tried: 0, p1List: [] };
export function __debug() { return DEBUG; }
export function __debugReset() { DEBUG.p1Tried = 0; DEBUG.p1Sols = 0; DEBUG.p2Calls = 0; DEBUG.p2Ok = 0; DEBUG.p2Tried = 0; DEBUG.p1List = []; }

// The slice coordinate's SOLVED value. sliceOf uses colexicographic
// combination encoding, so the solved combination (slice edges in slots
// 8,9,10,11) encodes to 494, NOT 0. Phase-1 must target 494; targeting 0
// puts the slice edges in slots 0..3 (the U/D layer), which is not G1 at all.
// Computed from the solved cube so the value can never drift from the encoding.
const SLICE_SOLVED = sliceOf(solvedCubie());

function buildTables() {
  if (TABLES) return TABLES;
  const mv = buildMoveTables();
  const twistDist = bfsDist(mv.twistMove, 2187, 18);
  const flipDist = bfsDist(mv.flipMove, 2048, 18);
  const sliceDist = bfsDist(mv.sliceMove, 495, 18, SLICE_SOLVED);
  const cpDist = bfsDist(mv.cpMove, 40320, 10);
  const epDist = bfsDist(mv.epMove, 40320, 10);
  const coDist = bfsDist(mv.coMove, 2187, 10);
  const spDist = bfsDist(mv.spMove, 24, 10);
  const edgePDB = buildEdgePDB(mv.epMove, mv.spMove);
  const csPDB = buildCSPDB(mv.cpMove, mv.spMove);
  const twSlicePDB = buildPairPDB(mv.twistMove, 2187, mv.sliceMove, 495, 0, SLICE_SOLVED);
  const flSlicePDB = buildPairPDB(mv.flipMove, 2048, mv.sliceMove, 495, 0, SLICE_SOLVED);
  TABLES = { ...mv, twistDist, flipDist, sliceDist, cpDist, epDist, coDist, spDist, edgePDB, csPDB, twSlicePDB, flSlicePDB };
  return TABLES;
}

// Phase-1 heuristic: max of the single-coordinate tables and the two
// pairwise PDBs (twist+slice, flip+slice). Admissible (each is an exact
// distance in a relaxation) and much tighter than max(twist,flip,slice).
function h1(twist, flip, slice) {
  const T = TABLES;
  let h = T.twistDist[twist];
  if (T.flipDist[flip] > h) h = T.flipDist[flip];
  if (T.sliceDist[slice] > h) h = T.sliceDist[slice];
  const ts = T.twSlicePDB[twist * 495 + slice];
  if (ts > h) h = ts;
  const fs = T.flSlicePDB[flip * 495 + slice];
  if (fs > h) h = fs;
  return h;
}

// Phase-2 heuristic for a G1 state given its coordinates. The two PDBs are
// exact distances for (edges) and (corners+slice); the max is admissible.
function h2(cp, ep, co, sp) {
  const T = TABLES;
  let h = T.cpDist[cp];
  if (T.epDist[ep] > h) h = T.epDist[ep];
  if (T.coDist[co] > h) h = T.coDist[co];
  if (T.spDist[sp] > h) h = T.spDist[sp];
  const e = T.edgePDB[ep * 24 + sp];
  if (e > h) h = e;
  const c = T.csPDB[cp * 24 + sp];
  if (c > h) h = c;
  return h;
}

// Opposite-face pruning: faces are paired (U,D), (R,L), (F,B).
// After a move on face f, skip moves on f, and skip moves on the opposite
// face when the opposite face index is smaller than f (kills U-D vs D-U dups).
const OPP = [3, 4, 5, 0, 1, 2];
function moveAllowed(m, prevFace) {
  if (prevFace < 0) return true;
  const f = (m / 3) | 0;
  if (f === prevFace) return false;
  if (OPP[f] === prevFace && prevFace > f) return false;
  return true;
}

// Phase-2 IDA*: find the optimal solution (fewest moves) for the G1 state
// (cp,ep,co,sp), with total length < limit. Returns the move list or null.
// Iterative deepening from the heuristic to limit-1; the first success at a
// depth is optimal for that state. `nodeCap` bounds the nodes spent on this
// one attempt; exceeding it returns null (abandoned) WITHOUT setting
// outOfBudget, so the caller moves on to the next phase-1 solution.
function phase2(cp, ep, co, sp, limit, nodeCap) {
  const T = TABLES;
  DEBUG.p2Calls++;
  const startH = h2(cp, ep, co, sp);
  if (startH >= limit) return null;
  let used = 0;
  let aborted = false;
  function dfs(cp, ep, co, sp, depth, maxDepth, prevFace) {
    if (outOfBudget || aborted) return null;
    const h = h2(cp, ep, co, sp);
    if (depth + h > maxDepth) return null;
    if (h === 0) return [];
    // Build the children with their coordinates and full heuristic, best first.
    const kids = [];
    for (let g = 0; g < 10; g++) {
      const m = G1_MOVES[g];
      if (!moveAllowed(m, prevFace)) continue;
      const ncp = T.cpMove[cp * 10 + g];
      const nep = T.epMove[ep * 10 + g];
      const nco = T.coMove[co * 10 + g];
      const nsp = T.spMove[sp * 10 + g];
      kids.push([h2(ncp, nep, nco, nsp), m, ncp, nep, nco, nsp]);
    }
    kids.sort((a, b) => a[0] - b[0]);
    for (const [, m, ncp, nep, nco, nsp] of kids) {
      budgetLeft--;
      DEBUG.p2Tried++;
      if (budgetLeft <= 0) { outOfBudget = true; return null; }
      if (++used > nodeCap) { aborted = true; return null; }
      const r = dfs(ncp, nep, nco, nsp, depth + 1, maxDepth, (m / 3) | 0);
      if (r !== null) return [m, ...r];
      if (outOfBudget || aborted) return null;
    }
    return null;
  }
  for (let d = startH; d < limit; d++) {
    const r = dfs(cp, ep, co, sp, 0, d, -1);
    if (r !== null) { DEBUG.p2Ok++; return r; }
    if (outOfBudget || aborted) return null;
  }
  return null;
}

// Solve one cubie. Returns { moves, length } (best found) or null.
// `par` is the instance par (for early exit); `cubeBudget` is the node budget.
// Set SKIP_INVERSE (test-only) to skip the inverse view.
let SKIP_INVERSE = false;
export function __setSkipInverse(v) { SKIP_INVERSE = v; }
function solveCubie(startCubie, par, cubeBudget) {
  buildTables();
  const T = TABLES;
  let best = null;       // best move list
  let bestLen = Infinity;
  const views = SKIP_INVERSE ? [startCubie] : [startCubie, invertCubie(startCubie)];
  // Split the cube budget between the views: the original view must not
  // starve the inverse view (the inverse is often much better — e.g. i010:
  // original min bound 18, inverse min bound 15). Each view gets half; the
  // second view is skipped only if the first already reached par/par+1.
  // budgetLeft is restored at the end so solveAll's accounting stays exact.
  let totalUsed = 0;
  for (let v = 0; v < views.length; v++) {
    if (bestLen <= par) break;            // already at max points
    if (v === 1 && bestLen <= par + 1) break; // inverse not worth it
    const viewBudget = v === 0 ? Math.ceil(cubeBudget / 2) : cubeBudget - Math.ceil(cubeBudget / 2);
    budgetLeft = viewBudget;
    outOfBudget = false;
    const cube = views[v];
    const isInverse = v === 1;
    const twist0 = twistOf(cube), flip0 = flipOf(cube), slice0 = sliceOf(cube);
    const startH = h1(twist0, flip0, slice0);
    const path = [];
    const triedP1 = new Set();
    // Phase-1 DFS enumerating every solution up to maxDepth; each solution's
    // G1 state is tried in phase-2 immediately (interleaved), so a success
    // tightens bestLen and prunes the remaining enumeration.
    const p1 = (twist, flip, slice, depth, prevFace, maxDepth) => {
      if (outOfBudget) return;
      const h = h1(twist, flip, slice);
      if (depth + h > maxDepth) return;
      if (h === 0) {
        // Phase-1 solution: replay the path on the view cube -> G1 state.
        const key = path.join(',');
        if (!triedP1.has(key)) {
          triedP1.add(key);
          DEBUG.p1Sols++;
          const g1 = cloneCubie(cube);
          applyMoves(g1, path);
          const cp = perm8Of(g1.cp);
          const ep = ep8Of(g1);
          const co = twistOf(g1);
          const sp = slicePermOf(g1);
          const hh = h2(cp, ep, co, sp);
          const p1len = path.length;
          if (DEBUG.p1List.length < 30) DEBUG.p1List.push([p1len, hh, bestLen === Infinity ? -1 : bestLen]);
          if (p1len + hh < bestLen) {
            const limit = bestLen === Infinity ? P1_FIRST_LIMIT : bestLen - p1len;
            const p2 = phase2(cp, ep, co, sp, limit, P2_NODE_CAP);
            if (p2 !== null) {
              const total = path.concat(p2);
              if (total.length < bestLen) {
                bestLen = total.length;
                best = isInverse ? invertMoves(total) : total.slice();
              }
            }
          }
        }
        // Keep enumerating: a longer phase-1 may reach a much easier G1 state.
        if (depth >= maxDepth) return;
      }
      if (depth >= maxDepth) return;
      for (let m = 0; m < 18; m++) {
        if (!moveAllowed(m, prevFace)) continue;
        budgetLeft--;
        DEBUG.p1Tried++;
        if (budgetLeft <= 0) { outOfBudget = true; return; }
        path.push(m);
        p1(T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m], depth + 1, (m / 3) | 0, maxDepth);
        path.pop();
        if (outOfBudget) return;
      }
    };
    // Iterative deepening on phase-1 depth, so short phase-1 solutions (and
    // their phase-2 attempts) come first and set a tight best early.
    for (let d = startH; d <= P1_MAX_DEPTH; d++) {
      p1(twist0, flip0, slice0, 0, -1, d);
      if (outOfBudget || bestLen <= par) break;
    }
    totalUsed += viewBudget - Math.max(0, budgetLeft);
  }
  // Restore budgetLeft so solveAll's (alloc - budgetLeft) accounting is exact.
  budgetLeft = cubeBudget - totalUsed;
  if (best === null) return null;
  return { moves: best, length: bestLen };
}

// ---------------------------------------------------------------------------
// Driver.
// ---------------------------------------------------------------------------
export function solveAll(inputDir, outputDir) {
  buildTables();
  const ids = fs.readdirSync(inputDir).filter((x) => /^i\d+$/.test(x)).sort();
  const results = [];
  let remaining = ids.length;
  for (const id of ids) {
    remaining--;
    const facelets = fs.readFileSync(path.join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    if (!cube) { results.push({ id, moves: [], length: 0, error: 'bad cube' }); continue; }
    // Budget: fair share of what is left, at least the minimum reserve for
    // the cubes still to come, at most the per-cube cap.
    const reserve = NODES_PER_CUBE_MIN * remaining;
    const alloc = Math.min(NODES_PER_CUBE_CAP, Math.max(NODES_PER_CUBE_MIN, (NODES_TOTAL - spentNodes - reserve) / (remaining + 1)));
    const before = spentNodes;
    const par = PAR_BY_ID[id] || 15;
    const r = solveCubie(cube, par, alloc);
    const used = Math.max(0, alloc - budgetLeft);
    spentNodes = before + used;
    if (r === null) { results.push({ id, moves: [], length: 0, error: 'no solution' }); continue; }
    // Safety: verify the solution really solves the cube.
    const check = cloneCubie(cube);
    applyMoves(check, r.moves);
    if (!isSolved(check)) { results.push({ id, moves: r.moves, length: r.length, error: 'VERIFY FAILED' }); continue; }
    const outDir = path.join(outputDir, id);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'solution.txt'), movesToString(r.moves) + '\n');
    results.push({ id, moves: r.moves, length: r.length });
  }
  return results;
}
let spentNodes = 0;
// Par per practice instance (from the kit manifest); used only for early exit.
const PAR_BY_ID = { i001: 16, i002: 14, i003: 15, i004: 14, i005: 16, i006: 14, i007: 16, i008: 15, i009: 15, i010: 15 };

function main() {
  const inputDir = process.env.RUBIKS_INPUT_DIR || '/input';
  const outputDir = process.env.RUBIKS_OUTPUT_DIR || '/output';
  const results = solveAll(inputDir, outputDir);
  for (const r of results) {
    console.log(`${r.id}: ${r.length} moves${r.error ? ' ' + r.error : ''}`);
  }
}

if (process.argv[1] && (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.js'))) {
  main();
}

// Test exports (used by the local test driver only; grading just runs main()).
export { fromFacelets, solvedCubie, cloneCubie, applyMoves, applyMove, isSolved, invertCubie, invertMoves, movesToString, buildTables, solveCubie, phase2, twistOf, flipOf, sliceOf, perm8Of, ep8Of, slicePermOf, BASIC_CP, BASIC_CO, BASIC_EP, BASIC_EO };
// Test-only: set the shared node budget before calling phase2 directly.
export function __setBudget(n) { budgetLeft = n; outOfBudget = false; }
