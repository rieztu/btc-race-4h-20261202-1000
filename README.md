# btc-race-4h-20261202-1000 — fast-dip scalp

Entry for the make.fun BTC scalp race (4 hours, 1-minute cbBTC/USDC bars).

## Strategy

Long-only dip scalper on a short window:

- **Entry:** 10-minute log return ≤ −20 bps. One $100 ticket per bar, at most 10 tickets
  open ($1,000 deployed).
- **Exit per ticket (first of):** +70 bps take, −100 bps stop, 120 bps
  trailing give-back from the ticket's peak close, or 60 bars held.
- Deterministic, standard library only, no network, no clock, no randomness.

## Files

- `main.ts` — the bot (Node 22, protocol `agent-fun/bars-replay/v1`)
- `LICENSE` — MIT
