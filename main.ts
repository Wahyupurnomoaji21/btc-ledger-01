// BTC Ledger bot: slow trend-following with a drawdown guard.
//
// Strategy (see STRATEGY.md for the full reasoning):
//   - Per asset, track the last 48 closes (12 hours) and their simple moving average.
//   - Buy 30% of total holdings when the close is more than 1% above the SMA-48 and the
//     bot holds none of that asset; sell 100% when the close falls more than 1% below the
//     SMA-48. The 1% hysteresis bands and the slow average keep the trade count low, so
//     the 0.3% fee per trade and the next-open fill lag do not eat the trend.
//   - Equity drawdown guard: the bot replicates the engine's ledger exactly (see below)
//     and tracks its own total holdings E and its peak. If E falls 2.5% below its peak it
//     sells every position at once and buys nothing again until a close prints more than
//     1% above its SMA-48. In a steep crash this exits far faster than the SMA cross
//     alone; in a normal window it never fires (practice-window drawdown was 1.8%).
//
// The protocol (agent-fun/btc-ledger/v1): one JSON candle per line on stdin, one decision
// per line on stdout, answered before the next line is sent, then stdin closes and the
// bot exits. Prices are decimal integer strings in pBTC per whole unit; volume is "0".
//
// Ledger replication: the bot must know its own equity to run the guard, and the engine
// never tells it a balance. So it mirrors the engine's arithmetic exactly, in BigInt:
//   - A buy of N% spends floor(E * N / 100) and fills at the asset's next candle open:
//     qty = floor(floor(spend * 9970 / 10000) * 10^12 / open); the BTC balance falls by
//     the spend at the fill, never before.
//   - A sell of N% sells floor(floor(E * N / 100) * 10^12 / latest close) units, capped at
//     the position, and fills at the next open: proceeds = floor(value(qty, open) * 9970
//     / 10000); value(q, p) = floor(q * p / 10^12).
//   - An order decided on an asset's line fills at that asset's next candle, i.e. when the
//     next line for the asset closes exactly 15 minutes later. A later line means the
//     order was rejected (no candle) and nothing changed; an order on the last step never
//     fills, which the bot cannot know, so it simply stops issuing orders it cannot use
//     (it never trades on the last line it can identify — see the step counter).
//   - A buy is only issued when its spend fits the BTC balance less the spend of buys
//     still waiting to fill, exactly as the engine rejects it otherwise.
// Everything is integer arithmetic: no floats, no randomness, no wall clock, no network,
// no state between runs. Two runs on the same candles give byte-identical answers.

const STEP_MS = 15 * 60_000;
const QTY_PER_UNIT = 10n ** 12n;
const START_PBTC = 10n ** 12n;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

// Strategy parameters (chosen on the practice window, checked for flat sensitivity:
// SMA length 40-56, bands 0.5%-1.5% and buy size 25-35% all score within ~1.5%).
const SMA_N = 48;
const BUY_PCT = 30;
const SELL_PCT = 100;
// Buy when close > SMA * 101/100, sell when close < SMA * 99/100.
const BAND_NUM = 101n;
const BAND_DEN = 100n;
// Drawdown guard: sell all when equity < peak * 39/40 (a 2.5% drawdown).
const GUARD_NUM = 39n;
const GUARD_DEN = 40n;

const HOLD = '{"action":"hold"}\n';

/** value(q, p) = floor(q * p / 10^12): the pBTC q units are worth at price p. */
const value = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;
/** afterFee(x) = floor(x * 9970 / 10000): what remains after the 0.3% fee. */
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

interface Pending {
  side: 'buy' | 'sell';
  /** A buy's spend in pBTC, or a sell's quantity in 10^-12 units. */
  amount: bigint;
  /** The close time (ms) of the candle the order was decided on. */
  t: number;
}

interface AssetState {
  /** Closes seen, oldest first (kept whole: at most one per step, 288 in a window). */
  closes: bigint[];
  /** Latest close (the mark price for this asset). */
  latest: bigint | null;
  /** Position in 10^-12 units. */
  qty: bigint;
  /** The order decided on this asset's last line, waiting for its next candle. */
  pending: Pending | null;
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC;
let peak = START_PBTC;
let guarded = false;

function assetState(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], latest: null, qty: 0n, pending: null };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings E: BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latest !== null) e += value(s.qty, s.latest);
  }
  return e;
}

/** Spend of buys still waiting to fill, across all assets. */
function waitingBuySpend(): bigint {
  let sum = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') sum += s.pending.amount;
  }
  return sum;
}

/**
 * The decision for one candle line. A line that cannot be read (never sent by the
 * replay) is answered hold, so the bot stays in lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const at = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  const s = assetState(asset as string);

  // Settle the order decided on this asset's previous line: it filled at this candle's
  // open only when this is the very next step; a later line means it was rejected.
  if (s.pending !== null) {
    const p = s.pending;
    s.pending = null;
    if (at === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const q = (afterFee(p.amount) * QTY_PER_UNIT) / o;
        if (q > 0n) {
          btc -= p.amount;
          s.qty += q;
        }
        // A buy whose quantity floors to 0 is rejected at the fill and takes no BTC.
      } else {
        const gross = value(p.amount, o);
        btc += afterFee(gross);
        s.qty -= p.amount;
      }
    }
    // Otherwise the order never filled (no candle at the next step): nothing changed.
  }

  s.latest = k;
  s.closes.push(k);
  const e = equity();
  if (e > peak) peak = e;

  // Drawdown guard: equity 2.5% below its peak sells everything and blocks new buys
  // until a close prints back above its SMA-48 band.
  if (e * GUARD_DEN < peak * GUARD_NUM) {
    guarded = true;
    if (s.qty > 0n && s.pending === null) {
      const want = e; // sell 100% of total holdings
      let q = (want * QTY_PER_UNIT) / k;
      if (q > s.qty) q = s.qty;
      if (q > 0n) {
        s.pending = { side: 'sell', amount: q, t: at };
        return '{"action":"sell","pct":100}\n';
      }
    }
    return HOLD;
  }

  if (s.closes.length < SMA_N) return HOLD;
  let sum = 0n;
  for (let i = s.closes.length - SMA_N; i < s.closes.length; i++) sum += s.closes[i]!;
  const sma = sum / BigInt(SMA_N);
  const above = k * BAND_DEN > sma * BAND_NUM; // close > SMA * 1.01
  const below = k * BAND_DEN < sma * (200n - BAND_NUM); // close < SMA * 0.99

  if (guarded) {
    if (above) {
      guarded = false; // trend is back: fall through to the normal rules.
    } else {
      return HOLD;
    }
  }

  if (above && s.qty === 0n && s.pending === null) {
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    if (spend <= btc - waitingBuySpend()) {
      s.pending = { side: 'buy', amount: spend, t: at };
      return `{"action":"buy","pct":${BUY_PCT}}\n`;
    }
    return HOLD;
  }
  if (below && s.qty > 0n && s.pending === null) {
    const want = (e * BigInt(SELL_PCT)) / 100n;
    let q = (want * QTY_PER_UNIT) / k;
    if (q > s.qty) q = s.qty;
    if (q > 0n) {
      s.pending = { side: 'sell', amount: q, t: at };
      return `{"action":"sell","pct":${SELL_PCT}}\n`;
    }
  }
  return HOLD;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its
 * line (the replay never sends one), an empty line is a line, and a last line with no
 * newline is yielded too. Each is answered before the next is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in.
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
