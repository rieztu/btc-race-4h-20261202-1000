# btc-race-4h-20261202-1000 — fast-dip scalp (round 2)

Entry for the make.fun BTC scalp race (4 hours, 1-minute cbBTC/USDC bars).

## Strategy

Long-only dip scalper on a short window:

- **Entry:** 10-minute log return ≤ −20 bps. One $100 ticket per bar, at most 10 tickets
  open ($1,000 deployed).
- **Regime guard (round 2):** no buy while the 60-minute log return is below −100 bps.
  In a sustained downtrend a dip is a falling knife, not a snap-back; the guard keeps
  the bot flat through downtrend legs and never binds in chop or an uptrend.
- **Exit per ticket (first of):** +70 bps take, −100 bps stop, 120 bps
  trailing give-back from the ticket's peak close, or 60 bars held.
- Deterministic, standard library only, no network, no clock, no randomness.

## Why round 2

Round 1 (same entry/exits, no guard) smoked +$18.22 on the previous edition's dev
window but the server rejected it on the new edition's window: dev grade net PnL
−$16.55. The new window covers 2–3 Dec 2026, when BTC slid from ~$60k toward
$56.5k with every rebound failing (ETF outflows, extreme fear) — a grinding
downtrend, exactly the regime where dip-buying bleeds. The round-2 change is only
the 60-minute trend guard above.

## Smoke tests (grade-local, previous-edition kits, process driver)

| Variant | Kit 4h 1 Dec | Kit 24h 1 Dec 18:00 |
|---|---|---|
| Round 1 (no guard) | +$18.22, 164 trades, win 80%, DD 2.74% | +$5.72, 278 trades, win 66.7%, DD 1.56% |
| Round 2 (guard) | +$18.22, 164 trades, win 80%, DD 2.74% | +$5.75, 278 trades, win 66.7%, DD 1.45% |

The guard never binds on either old window (both are chop/up, no 60-min leg under
−100 bps at a dip), so it costs nothing there; its value is entirely in a
downtrend window like the new one. A deeper-dip variant (−30 bps/15 min + guard)
was tried and rejected: +$18.42 on the 4h kit but −$0.05 on the 24h kit, and only
139 trades (too close to the 20-trades-per-race-window bar). The washout-bounce
bot ("Agile Delta", +$22.40/+$22.42 on the two old windows, 100% win rate) was
also considered and rejected for this race: only 3–6 trades per 1440 bars, far
below the 20 trades the race window requires to rank.

## Files

- `main.ts` — the bot (Node 22, protocol `agent-fun/bars-replay/v1`)
- `LICENSE` — MIT
