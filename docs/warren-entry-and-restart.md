# Warren entry and owner restart verification

The direct trading path now rechecks the original 15-second crossing deadline when it reads the sealed source, before dispatch and again at the final transport clock. A more recent book cannot extend that deadline. A rejected price consumes only the evaluated observation. The next independent BTC observation can still qualify within the original window. Pre-open samples, invalid side tags and contradictory books fail closed. This applies to entries only. Existing C52/C53 decisions, fee limits, position management, the approved Warren parameter identity and protective exits are unchanged.

A stored Warren selection can survive a release on which the bot is unavailable. The catalog reports the saved identity and withholds approval in that case. A safely stopped, eligible owner can explicitly save C52/C53. No automatic substitution occurs. Once a bot is saved, ARM and START remain separate actions.

## Experiment

The matched replay command now also evaluates `PERSISTENT_DELAYED`. It retains immediate champion entries. For a delayed fallback it requires the same pending crossing, the same Scout or Confirm band and nondecreasing distance from the target for at least one second of BTC provider time. Contraction restarts the interval. A gap, recross or missing qualifying observation removes continuity. The entry must use the later available book and respect the original expiration. The filter does not authorize production trades.

Run `pnpm run test:warren-matched-replay` in `artifacts/api-server` for deterministic examples. For the journal and fee-export procedure see [matched replay](../research/warren-matched-20261203/README.md). Compare against CHAMPION and RETAIN_ALL on matching unseen windows at each latency, keeping fees, partial fills, missed winners, drawdown and rejected signals. Historical Coinbase inputs are a proxy. Verify performance separately against the actual settlement index and executable book before proposing a promotion. Synthetic examples are regression tests only.

## Release

This patch is based on the effective stake and exact transfer repair. Its two existing migrations must precede the backend. This follow-up has no new DDL. Require the paired browser tests, exact backend release checks and normal release qualification. Verify the served release digest on https://stratatrading.bolt.host/ and the backend's qualified release separately. A release must never auto-arm an account, start the worker, retry a transfer, or overwrite a financial hold.
