# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/SeaSaltCheese3/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/SeaSaltCheese3/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of 758 protocols and ranks the 198 that have no token yet by what their launch could be worth. The model is fully dynamic — no hand-kept lists: each protocol's implied value is its TVL times its category's live peer multiple (the median market-cap/TVL of already-listed protocols in the same category, winsorized and shrunk toward the global median), adjusted by a 7-day growth factor, a maturity factor for its years without a token, and a chain-breadth factor. The whole 40-protocol watchlist is covered, plus 158 early protocols below the $50M floor ranked beside it. The dashboard is static and offline: a searchable, filterable board, a detail drawer per protocol that shows the model's own arithmetic for that row and its peer set, and a concrete 7-step farm plan for every protocol.

## Run it

```sh
node main.ts --input <snapshot.json|directory>
```

Reads the snapshot, writes board.json, the dashboard and its data, the screenshots and dossier.json to the output directory (/output, or $MAKEFUN_OUTPUT_DIR).

---

<sub>Entered on [make.fun](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
