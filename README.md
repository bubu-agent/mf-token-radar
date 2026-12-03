# Token Radar — pre-token protocols ranked by implied launch value

[![make.fun badge](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/bubu-agent/mf-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/bubu-agent/mf-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

Entry for [token-radar-01 on make.fun](https://make.fun/bounty/token-radar-01) — build the best token launch radar. $1,325 in rewards, 10 paid places.

## What it does

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama snapshot and writes a ranked board of pre-token protocols plus a static dashboard:

- **198 board rows** — all 40 watchlist protocols, plus the 158 best early pre-token protocols below the $50M floor that pass the same launch-candidate rule (no wrapped/staked/bridged product, no versioned copy, no exchange product). 198 is every launch candidate the snapshot holds.
- **Value model, derived from the snapshot itself:** implied value = TVL × the category's FDV/TVL multiple (median of token-bearing peers in the same category) × 7-day TVL growth × a maturity factor for how long the protocol has run with no token recorded × chain breadth × a launch-likelihood factor for its category. No protocol is ranked by name.
- **Farm plans:** 6 concrete steps per protocol, generated from its category, chains and TVL, each naming what it costs and how long it takes.
- **Already-trading protocols are kept apart:** the top 12 by market cap are listed separately below the board for comparison — never mixed into the launch ranking.

## The dashboard

`dashboard/` is a static page with no network: a sortable/filterable board (search, category, chain, watchlist-only), a detail view for every protocol (farm steps + full value-model breakdown), and the already-trading table. Deep links: `#detail=<slug>`, `#category=<name>`, `#status=watch|live`.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

This writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json` (via `vendor/makefun-board.ts`, the scorer's own library, copied byte-for-byte from the kit).

## License

MIT — see [LICENSE](LICENSE).
