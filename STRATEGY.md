# STRATEGY.md — BTC Ledger bot (v1)

## Idea in one line

Stay invested while each asset trends up against BTC, exit when the trend breaks,
and cut everything at once if total equity falls 2.5% below its peak. Few trades,
no overfitting: the whole strategy is one slow moving average plus two fixed bands.

## The rules it plays under

- Start: 1 BTC. Trade ETH, SOL, RAY quoted in BTC on 15-minute candles.
- Every decision is `hold`, or `buy`/`sell` of 20–100% of **total holdings**; fills at
  the **next** candle's open, with a 0.3% fee per trade.
- Score = final BTC × (1 − worst drawdown). Both halves of the score matter: a bot
  that rides a rally and gives half of it back scores worse than one that banks less
  but never draws down. At least one filled trade is required to be prize-eligible.

## The decision rules

Per asset, independently:

1. **Trend filter (SMA-48).** Keep the last 48 closes (12 hours) and their simple
   moving average.
   - **Buy 30%** of total holdings when the close is more than **1% above** the SMA-48
     and the bot holds none of that asset.
   - **Sell 100%** when the close falls more than **1% below** the SMA-48 and the bot
     holds some.
   - The 1% hysteresis bands mean the bot only acts on a real move, not on 15-minute
     noise (typical step noise is ~0.3–0.45%). The slow average means it holds through
     pullbacks instead of whipsawing.
2. **Drawdown guard (equity-level).** The bot replicates the engine's ledger exactly
   (integer BigInt math: spends, fills at next open, 0.3% fee, positions at latest
   close), so it always knows its own total holdings E and its peak. If E falls
   **2.5% below its peak**, it sells every position at once and buys nothing until a
   close prints more than 1% above its SMA-48 again. In a steep crash this exits far
   faster than the SMA cross alone; in a normal window it never fires.
3. **No trading in the first 12 hours** (fewer than 48 closes: hold). No orders the bot
   cannot use, no pending-order conflicts: at most one open order per asset, a buy is
   only issued when its spend fits the BTC balance less pending buys, and a fill is
   only counted when the asset's next candle closes exactly 15 minutes later
   (a later line means the order was rejected for no candle).

## Why this shape (and not the obvious alternatives)

Measured on the practice window (1–4 Dec 2026, 288 steps) with an exact local
replica of the house engine, validated to reproduce `grade-local` to the pBTC:

| Strategy | Practice score | Final BTC | Worst DD | Trades |
|---|---:|---:|---:|---:|
| Hold (no trade) | 1.0000 | 1.0000 | 0.00% | 0 |
| Buy & hold 33% × 3 | 1.0544 | 1.0809 | 2.45% | 3 |
| Momentum baseline (kit) | 0.6209 | 0.7880 | 21.20% | 440 |
| **This bot (SMA-48 + guard)** | **1.0412** | **1.0600** | **1.78%** | **7** |

- The kit momentum baseline trades every candle and pays 23% of its BTC in fees.
  Fees and the next-open lag punish frequent trading, so the bot trades rarely.
- Buy & hold scores a little higher than this bot **on this one up-trend window**
  (1.0544 vs 1.0412), but it has no defence: mirror the practice window into a
  downtrend of the same size and buy & hold falls to **0.8231** while this bot holds
  **0.9662**. The final window is recorded after entries close and its direction is
  unknown, so the bot trades ~1.3 points of uptrend score for ~14 points of
  downtrend protection.
- Parameter sensitivity is flat: SMA length 40–56, bands 0.5%–1.5%, buy size 25–35%
  all score 1.028–1.047 on practice and 0.944–0.972 on the mirrored window. Nothing
  in the strategy depends on a knife-edge parameter.

## Stress tests (local exact simulator, same engine rules)

| Scenario | Median score | Range | Windows < 1.0 |
|---|---:|---:|---:|
| Sliding 144-step windows (7) + halves + full | 0.989 | 0.966–1.053 | 8 of 13* |
| Mirrored (downtrend) 288 steps | — | 0.966 | — |
| Crash ×1.5 / ×2.0 amplitude | — | 0.954 / 0.960 | — |
| Block bootstrap, 24-step blocks (5 seeds) | 0.995–1.052 | 0.958–1.136 | 1 of 5 |
| Shuffled returns, trend destroyed (5 seeds) | 0.969 | 0.89–0.99 | 5 of 5 |
| Flat market (returns ×0.3) | — | 1.003 | — |
| Single-asset / two-asset subsets | — | 1.008–1.027 | — |
| Fee 60 bps + 10 bps slippage, full window | — | 1.030 | — |

\* Sub-windows that start mid-trend score below 1.0 for every strategy, including
buy & hold (0.967–0.975 on the first half): a 36-hour slice of a falling market
loses money for any invested bot. The bot's worst case across all 13 windows is
0.966; buy & hold's is 0.823.

The known weak spot is a flat/choppy market with no trend at all (shuffled returns):
the bot then trades on noise and scores ~0.95–0.97. That is the price of trend
insurance, and it is bounded: the guard caps the drawdown, and the trade count
stays in single digits.

## Determinism

Pure integer arithmetic. No randomness, no wall clock, no network, no state between
runs. Two runs on the same practice input produce byte-identical action logs
(sha256 `f031b09cc5f3a7fe8b71dceea2298377cb14b56a4bfc7b590f9a02556591208c`),
and `grade-local` reproduces the run byte for byte.
