# AGENT.md — diff-speed-01

Entry for make.fun's "Diff two texts faster, 27 November 2026" bounty
(competition diff-speed-01-run-20261126).

## Files

- `solve.js` — the entry: `run({ old, new })` returns makefun-diff 1.0.0's
  patch as one JSON string. Own implementation, written in-session: lines are
  interned to integer ids (a shared Map per case; a bare last line folds its
  missing newline into its id), the common prefix/suffix are trimmed, then
  Myers's greedy search runs on typed arrays — the V row of each d is
  recorded once and the script is recovered by backtracking (no per-path
  objects, no allocations in the hot loop). The deletion wins ties, no edge
  diagonal is pruned, snakes run as far as lines are equal — exactly the
  rule in the house baseline's vendor/makefun-diff/index.js header.
- `main.ts` — the harness driver: reads /input/cases.json, answers each case
  with run, writes /output/answers.json. Turns V8 incremental marking off
  before importing solve.js, as the house baseline does.
- `package.json` — `{"type": "module"}`.

## Run it

```sh
MAKEFUN_INPUT_DIR=<cases dir> MAKEFUN_OUTPUT_DIR=<out dir> node main.ts
```

Node 22, no dependencies, nothing installed. Deterministic: two runs write
byte-identical answers. Repo at most 1 MiB.
