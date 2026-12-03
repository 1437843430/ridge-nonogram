[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/1437843430/ridge-nonogram/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/1437843430/ridge-nonogram/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Ridge Nonogram

A nonogram solver for the [make.fun nonogram solver bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202). One run answers a whole set of 10 puzzles: it reads `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt` for each.

## How it works

- **Exact DP line solving.** Each row and column is solved by a forward/backward dynamic program over its block placements, which finds every cell all consistent placements agree on — or reports a contradiction. Lines are propagated to a fixed point with dirty row/column queues.
- **Probing.** At the root, every unknown cell is tried both ways with propagation only; a value that contradicts is ruled out, and cells both trials agree on are forced. On the practice set this settles the 44x43 puzzle down to 26 unknown cells.
- **Depth-first search.** The remaining cells are branched on, first unknown cell of the line with the fewest unknowns, filled first. The search is budgeted by counted work (line solves), never by the wall clock, so two runs write byte-identical output.
- **Always answers.** A puzzle that runs out of work budget still gets a valid-format grid (unknown cells written as `.`), so no instance is left unanswered.

## Practice set

6 of 10 solved on the kit practice set (600,000 points): all four small puzzles, both medium puzzles. The four 60-70-side puzzles resist line solving and probing almost entirely and need a deeper search.

## Run it

```sh
node main.ts
# sandbox: reads /input, writes /output
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

Node 22, standard library only, no dependencies, no network.

<sub>Entered on [make.fun](https://make.fun/?ref=6yj4kajf&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
