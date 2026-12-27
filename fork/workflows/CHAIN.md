# The chain workflow: cards done one after another

The chain takes a list of cards and does them in order. Each card is a thread in its own worktree, and each starts only
when the one before it has ended. By default each card starts from the last commit of the card before, so card 3 sees
the work of cards 1 and 2, and the last card's branch holds everything.

It ships with the release, as `bot.ts` does, because it pushes nothing and opens no pull request: it makes local
worktrees and branches and runs agents in them, as starting the threads by hand would.

## Starting one

From Workflows on the web or the phone (Start a run), or from a shell:

```
invapp workflow start chain --key <key> --input '{"project":"/…","cards":[{"task":"Add the API"},{"task":"Use it in the UI"}]}'
```

- `project`: the repository's root folder, a project of this server. The first card starts from `origin`'s `base`.
- `cards`: 1 to 12, each `{ "task": "…", "title"?: "…" }`. A card's title is its thread's name; the task's first line
  when left out.
- `base`: `origin`'s branch the first card starts from; `main` when left out.
- `stack`: `true` when left out. `false` starts every card from `base`, for cards that only need to go in order.
- `model`: `{ "instanceId": "…", "model": "…" }` for every card; the project's default agent when left out.
- `branchPrefix`: `chain` when left out. Card _n_'s branch is `<prefix>/<run>-<n>`.
- `timeoutMinutes`: how long one card's agent may take; 240 when left out.
- `alchemi`: has Alchemi review each card's commits before the next card starts from them
  ([ALCHEMI.md](ALCHEMI.md)). `{}` turns it on with its defaults; left out, it doesn't run.

## How it goes

- Each card's agent is told its place in the chain, its branch and where that starts, and to commit as it goes without
  pushing.
- A card that ends its turn with changes it didn't commit is asked once to commit them. If it still leaves some, the
  run pauses there.
- A card that fails, or a worktree that can't be made, pauses the run at that card. The cards after it wait. Resuming
  the run runs that card again; stopping it ends the chain there.
- With `alchemi`, a card's own findings go back to its thread to repair, and its commits are reviewed up to 3 times.
  What an earlier card brought in stays that card's. The next card starts from the commit that passed. What reaches the
  card's branch after that commit stays on it, reviewed by nobody, and is in no other card. When findings are still
  open, the run asks whether to try again, let them through or give up. Giving up ends the chain there, as stopped.
- The worktrees stay when the run ends, under `<home>/chain/<run>/<n>`, so each card's thread keeps its files. The
  branches stay too. The run returns them in order, with `alchemi`'s outcome and evidence when it ran.
