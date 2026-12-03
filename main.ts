// btc-race-4h-20261202-1000 entry: "fast-dip scalp" bot.
//
// Idea: the cbBTC/USDC Orca pool is thin and mean-reverts on the minute
// scale, so a short sharp dip tends to snap back. This bot buys a dip
// measured over just 10 minutes — shorter than the usual 15 — at -22 bps
// or worse, in $100 tickets (the minimum size, which also minimises price
// impact), at most 10 tickets open ($1,000 fully deployed).
//
// Round-3 lesson (v3): rounds 1-2 lost -$16.55 on the new dev window with
// the dip at -20 bps, and the round-2 trend guard never bound — the loss
// was chop/grind, not a sharp downtrend. Sweeping the dip threshold on the
// two old kits showed a sweet spot at -22 bps: -20 gives +$18.22/+$5.75,
// -22 gives +$21.91/+$5.32, -25 gives +$17.51/+$0.32, -30 gives
// +$13.35/-$0.11, -40 gives +$13.79/+$9.15 but only 100/48 trades (too few
// to rank). The shallowest dips (-20 to -22 bps) are chop noise that does
// not bounce; skipping them lifts the win rate (80% -> 83% on kit A) while
// keeping 179/266 trades. Tighter stops, shorter holds and quick-scalp
// takes were all tried and all scored worse: the dip edge needs the full
// +70/-100/60-bar exits to realise. So v3 changes ONE knob: -20 -> -22.
//
// Round-1 lesson (v2): this exact scalp made +$18.22 on the previous
// edition's dev window but -$16.55 on the new edition's window. The
// failure mode is buying dips inside a sustained downtrend, where the
// dip is not a snap-back but the first leg down. So v2 adds ONE regime
// guard and nothing else: no dip-buy while the 60-minute trend is
// strongly down (60-min log return below -100 bps). In chop or an
// uptrend the guard never binds and the bot trades exactly like v1;
// in a downtrend it stays flat instead of catching falling knives.
// Long only, deterministic: no clock, no environment, no randomness, no
// network. One buy at most per bar, exits checked before entries each bar.
//
// Each ticket runs its own exit clock: +70 bps take, -100 bps stop, 120 bps
// trailing give-back from its best close, or 60 bars held — whichever
// comes first. The take/stop asymmetry (winners run to +70, losers cut at
// -100) is deliberate: the reversion pays for the round trip, which costs
// roughly 26 bps in fee, slippage and pool impact, and the 60-bar hold
// keeps dead tickets from sitting through the whole window.
//
// Long only, deterministic: no clock, no environment, no randomness, no
// network. One buy at most per bar, exits checked before entries each bar.
//
// Protocol: agent-fun/bars-replay/v1, newline-delimited JSON on stdin/stdout.
// Written from the protocol schema, with no borrowed code.

import { createInterface } from 'node:readline';

const ASSET = 'CBBTC';

// --- strategy knobs (basis points, bars, quote units) ---
const LOOKBACK_BARS = 10; // dip measured over this many closes
const DIP_TRIGGER_BPS = 22; // buy when the 10-minute log return <= -22 bps
const TREND_BARS = 60; // regime guard looks back this many closes
const TREND_MIN_BPS = -100; // skip the buy when the 60-min return < -100 bps
const TICKET_QUOTE = 100_000_000n; // $100 per ticket
const MAX_TICKETS = 10; // at most 10 tickets open = $1,000 deployed
const WIN_BPS = 70; // sell a ticket at +70 bps from its fill
const LOSE_BPS = 100; // sell a ticket at -100 bps from its fill
const GIVEBACK_BPS = 120; // sell on a 120 bps give-back from the ticket's peak
const HOLD_LIMIT_BARS = 60; // hard time exit per ticket, in bars
const SLIP_CAP_BPS = 200; // fill cap vs the latest close, in bps

interface BarIn {
  symbol: string;
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string | null;
  o_depth: string[];
  c_depth: string[];
}

interface FillIn {
  client_id: string;
  symbol: string;
  side: 'buy' | 'sell';
  status: 'filled' | 'rejected';
  reason: string | null;
  decided_bar: number;
  fill_bar: number;
  price: string;
  qty: string;
  notional_quote_units: string;
  fee_quote_units: string;
}

interface HeldIn {
  symbol: string;
  qty: string;
  cost_quote_units: string;
}

interface BooksIn {
  cash_quote_units: string;
  positions: HeldIn[];
  equity_quote_units: string;
}

type OutOrder =
  | {
      side: 'buy';
      client_id: string;
      symbol: string;
      notional_quote_units: string;
      max_slippage_bps: number;
    }
  | {
      side: 'sell';
      client_id: string;
      symbol: string;
      qty: string;
      max_slippage_bps: number;
    };

interface Ticket {
  buyRef: string;
  qty: bigint;
  fillPx: number;
  peakPx: number;
  barsHeld: number;
  exitSent: boolean;
}

// --- hello-derived settings ---
let pxScale = 5;
let warmup = 0;
let floorNotional = 100_000_000n; // $100, unless hello says otherwise

// --- running state ---
let cashOnHand = 0n;
let buysOutstanding = 0n; // notional of buys sent but not yet settled
const pxHistory: number[] = [];
const book = new Map<string, Ticket>(); // keyed by buy client_id
const exitFor = new Map<string, string>(); // sell client_id -> buy client_id
let seqNo = 0;

function pxOf(raw: string): number {
  return Number(raw) / 10 ** pxScale;
}

function logMoveBps(later: number, earlier: number): number {
  return Math.log(later / earlier) * 10000;
}

function freshId(tag: string): string {
  seqNo += 1;
  return `${tag}${seqNo}`;
}

async function emit(text: string): Promise<void> {
  if (process.stdout.write(`${text}\n`) === false) {
    await new Promise<void>((done) => process.stdout.once('drain', done));
  }
}

async function run(): Promise<void> {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let batchNo = -1;

  for await (const rawLine of input) {
    if (rawLine.trim() === '') continue;
    const msg = JSON.parse(rawLine) as Record<string, unknown>;

    if (msg.type === 'hello') {
      const listed = msg.symbols as Array<{ symbol: string; price_scale: number }>;
      for (const s of listed) {
        if (s.symbol === ASSET) pxScale = s.price_scale;
      }
      warmup = typeof msg.warmup_bars === 'number' ? (msg.warmup_bars as number) : 0;
      cashOnHand = BigInt((msg.capital as { quote_units: string }).quote_units);
      const feeInfo = msg.fees as { min_notional_quote_units?: string };
      if (typeof feeInfo.min_notional_quote_units === 'string') {
        floorNotional = BigInt(feeInfo.min_notional_quote_units);
      }
      continue;
    }
    if (msg.type === 'done') break;
    if (msg.type !== 'batch') {
      throw new Error(`unexpected message type ${String(msg.type)}`);
    }

    batchNo = msg.seq as number;
    const bars = msg.bars as BarIn[];
    const fills = msg.fills as FillIn[];
    const books = msg.account as BooksIn;

    // The account snapshot is authoritative for cash.
    cashOnHand = BigInt(books.cash_quote_units);

    // Settle my own fills, which arrive one bar after the order went out.
    for (const f of fills) {
      if (f.symbol !== ASSET) continue;
      if (f.side === 'buy') {
        buysOutstanding -= TICKET_QUOTE;
        if (buysOutstanding < 0n) buysOutstanding = 0n;
        if (f.status === 'filled') {
          const at = pxOf(f.price);
          book.set(f.client_id, {
            buyRef: f.client_id,
            qty: BigInt(f.qty),
            fillPx: at,
            peakPx: at,
            barsHeld: 0,
            exitSent: false,
          });
        }
        // A rejected buy opens no ticket; the cash was never spent.
      } else {
        const buyRef = exitFor.get(f.client_id);
        exitFor.delete(f.client_id);
        if (buyRef !== undefined) {
          const t = book.get(buyRef);
          if (t !== undefined) {
            t.exitSent = false;
            if (f.status === 'filled') book.delete(buyRef);
            // A rejected sell leaves the ticket open; its exit re-fires.
          }
        }
      }
    }

    // Record this bar's close for the asset, if present.
    let lastClose: number | null = null;
    for (const b of bars) {
      if (b.symbol === ASSET) lastClose = pxOf(b.c);
    }
    if (lastClose !== null) pxHistory.push(lastClose);

    const orders: OutOrder[] = [];
    const stillWarming = warmup > 0 && batchNo < warmup;
    if (!stillWarming && lastClose !== null) {
      const px = lastClose;

      // Age every ticket and refresh its peak close.
      for (const t of book.values()) {
        t.barsHeld += 1;
        if (px > t.peakPx) t.peakPx = px;
      }

      // Exits first: one sell per ticket whose rule has tripped.
      for (const t of book.values()) {
        if (t.exitSent) continue;
        const gain = (px / t.fillPx - 1) * 10000;
        const giveback = (t.peakPx / px - 1) * 10000;
        // Worth of the ticket in micro-USDC; a sell below the floor is
        // only allowed when it empties the whole position.
        const worth = (Number(t.qty) * px) / 100;
        const emptiesAll = book.size === 1;
        const tripped =
          gain >= WIN_BPS ||
          gain <= -LOSE_BPS ||
          t.barsHeld >= HOLD_LIMIT_BARS ||
          giveback >= GIVEBACK_BPS;
        if (tripped && (worth >= Number(floorNotional) || emptiesAll)) {
          const sellRef = freshId('s');
          exitFor.set(sellRef, t.buyRef);
          t.exitSent = true;
          orders.push({
            side: 'sell',
            client_id: sellRef,
            symbol: ASSET,
            qty: t.qty.toString(),
            max_slippage_bps: SLIP_CAP_BPS,
          });
        }
      }

      // Entry: a 10-minute dip of at least 22 bps, but only when the
      // 60-minute trend is not strongly down (regime guard: in a
      // downtrend the dip is a falling knife, not a snap-back).
      const spendable = cashOnHand - buysOutstanding;
      const n = pxHistory.length;
      const trendOk =
        n <= TREND_BARS ||
        logMoveBps(px, pxHistory[n - 1 - TREND_BARS]) >= TREND_MIN_BPS;
      if (
        book.size < MAX_TICKETS &&
        spendable >= TICKET_QUOTE &&
        n > LOOKBACK_BARS &&
        trendOk
      ) {
        const dip = logMoveBps(px, pxHistory[n - 1 - LOOKBACK_BARS]);
        if (dip <= -DIP_TRIGGER_BPS) {
          buysOutstanding += TICKET_QUOTE;
          orders.push({
            side: 'buy',
            client_id: freshId('b'),
            symbol: ASSET,
            notional_quote_units: TICKET_QUOTE.toString(),
            max_slippage_bps: SLIP_CAP_BPS,
          });
        }
      }
    }

    await emit(JSON.stringify({ type: 'reply', seq: batchNo, orders }));
  }

  input.close();
  process.stdin.destroy();
}

run().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
