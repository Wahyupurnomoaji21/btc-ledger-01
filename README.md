# BTC Ledger Bot — v1

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Wahyupurnomoaji21/btc-ledger-01/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Wahyupurnomoaji21/btc-ledger-01/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun bounty
[**BTC Ledger: Trade 14 Assets, Keep the Most BTC**](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
($50: 1st $30 / 2nd $14 / 3rd $6). It starts with 1 BTC of paper money and trades
ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst
drawdown).

## Strategy

Slow trend-following with a drawdown guard — see [STRATEGY.md](STRATEGY.md):

- **Buy 30%** of total holdings when an asset's close is >1% above its 48-close
  moving average (12 h); **sell 100%** when it falls >1% below it.
- **Drawdown guard:** if total equity falls 2.5% below its peak, sell everything and
  stop buying until the trend turns up again.
- 7 trades on the whole practice window; the kit momentum baseline makes 440 and
  pays 23% of its BTC in fees.

## Practice-window results (`grade-local`, process driver)

| Item | Value |
|---|---:|
| **Score** | **1,041,155,023,458 pBTC** |
| Final BTC | 1,060,031,911,238 pBTC |
| Worst drawdown | 17,807 ppm (1.78%) |
| Trades | 7 (ETH 1, SOL 1, RAY 5), 0 rejected |
| Hold baseline | 1,000,000,000,000 pBTC |
| Momentum baseline (kit) | 620,892,344,722 pBTC |

## Run it

```sh
node main.ts   # reads candle lines on stdin, writes one decision per line on stdout
```

Node 22+ (the grader runs Node 22.23.4). No dependencies, no network, fully
deterministic: two runs on the same input give byte-identical action logs.

## Files

- `main.ts` — the bot (one file, no imports).
- `STRATEGY.md` — how it decides, and the numbers behind it.
- `LICENSE` — MIT.
