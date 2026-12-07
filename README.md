# Rubik's Cube Solver — make.fun entry

[![competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/candaraz/rubiks-cube-solver-01-run-20261206-v5/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/candaraz/rubiks-cube-solver-01-run-20261206-v5/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Kociemba two-phase solver for the [rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) bounty on make.fun. Reads a 54-letter facelet cube from `/input/<id>/cube.txt`, writes a space-separated move list to `/output/<id>/solution.txt`.

## Algorithm

Two-phase (Kociemba) search, deterministic and node-budgeted (never wall-clock):

- **Phase 1** — IDA* over (corner twist, edge flip, slice) into the subgroup G1 = `<U,D,R2,L2,F2,B2>`, enumerating *all* solutions to depth 12 (iterative deepening, short first). The heuristic is the max of the single-coordinate tables plus two pairwise pattern databases, (twist × slice) and (flip × slice), which tighten the lower bound by 3–4 moves over the plain max. The slice coordinate's solved value is 494 (colexicographic combination encoding), not 0.
- **Phase 2** — optimal IDA* inside G1. The heuristic is the max of the corner-perm table, the edge-perm table, and two pattern databases: (edge-perm × slice-perm) and (corner-perm × slice-perm), each 967,680 states, exact distances in their relaxation. In G1 corner orientation is identically 0 (U/D and half-turns never twist a corner), so no orientation PDB is needed there.
- **Views** — the cube and its inverse are both solved (the inverse solution reversed/inverted solves the original); each view gets half the cube's node budget so a bad original view cannot starve the inverse.
- **Budget** — a fixed global node budget (200M nodes for the set, 30M cap per cube), shared fairly; the solver is fully deterministic and runs in ~18 s wall on the practice set.

## Practice result (grade-local, kit scorer)

| instance | par | moves | points |
|----------|-----|-------|--------|
| i001 | 16 | 19 | 767.3 |
| i002 | 14 | 20 | 592.0 |
| i003 | 15 | 20 | 650.0 |
| i004 | 14 | 20 | 592.0 |
| i005 | 16 | 19 | 767.3 |
| i006 | 14 | 20 | 592.0 |
| i007 | 16 | 20 | 712.0 |
| i008 | 15 | 18 | 755.6 |
| i009 | 15 | 20 | 650.0 |
| i010 | 15 | 16 | 903.1 |

**Total: 698,131** (mean 698.1 points). Below the 800,000 target. The bottleneck is the phase-2 heuristic: the separate corner/edge pattern databases underestimate hard G1 states by 6–8 moves (a state with heuristic 4 can have a true optimal phase-2 of 12), because they ignore the corner–edge interaction. Closing that gap needs a joint corner+edge pattern database (or a full optimal solver), which does not fit this build. All solutions are verified against the kit's own cube model.
