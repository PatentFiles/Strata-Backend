# BRTI forward capture (research only)
No code below this directory is imported by the worker. Do not deploy this
branch to the trading service. The currently deployed observer has received
BRTI, but the startup/health evidence is not an archived market sequence.
Use a separately scoped read-only Kalshi signer, not INDEX2 or any trading
key. Never put credentials or journals in Git or chat.

Start both feeds before a preregistered future 15-minute window using the
same isolated host and immutable experiment:
```sh
python3 run_forward_pair.py --experiment /secure/experiment.json \
  --fee-export /secure/verified-fees.json --directory /secure/new-capture
```
The launcher verifies read-only scope, uses a new private output directory,
limits the capture to at most two hours, co-launches the existing full-depth
capture with BRTI publisher/relay/send/local receipt evidence, and stops
the peer if a component fails. A component-complete status is not research
qualification. The independent fee producer must capture both fee modes
as the market evolves. The exact worker-decision index is exported separately
from stored records using export_live_decision_index.sql, never on the
worker path. For an actual comparison, reject mismatched rollovers, journals
without closed digests, sequence gaps, missing time evidence, uncovered
fee windows, and unknown exact-market official settlements. Do not infer
depth from a last trade or a REST snapshot, or substitute a separately
polled Coinbase reading for the exact worker decision input.

The configured production observer, the dedicated read-only collector,
and the live signal path are different. This branch neither copies runtime
credentials nor starts nor replaces any of them.
