import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observationAllowed } from './reviewedObservation';

const pin = {
  signal_class: 'SCOUT', exchange_index: 2, side: 'YES' as const, contracts: 27,
  parameter_hash: '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
  strike: 25000, open_ms: '900000', close_ms: '1800000', limit_ticks: 5200,
};
test('open inclusive, close exclusive, no re-stamping', () => {
  for (const ms of [899999, 900000, 900001, 1799999, 1800000, 1800001])
    assert.equal(observationAllowed(pin, ms), ms >= 900000 && ms < 1800000);
});
test('only reviewed classes on the actual grid, either side', () => {
  for (const side of ['YES', 'NO'] as const) {
    for (const signal_class of ['SCOUT', 'CONFIRM']) {
      const cap = signal_class === 'SCOUT' ? 5200 : 5300;
      for (const limit_ticks of [0, 1, 1.5, 4900, cap - 1, cap, cap + 1, 5400]) {
        assert.equal(observationAllowed({...pin, side, signal_class, limit_ticks}, 900001),
          Number.isInteger(limit_ticks) && limit_ticks >= 1 && limit_ticks <= cap);
      }
    }
  }
});
test('malformed, missing and mismatched evidence cannot spend a grant', () => {
  for (const override of [{signal_class:null}, {signal_class:'OTHER'}, {parameter_hash:'e'.repeat(64)},
    {exchange_index:1}, {strike:Infinity}, {strike:0}, {side:null}, {contracts:0}, {contracts:1_000_001},
    {open_ms:'900000.0'}, {close_ms:'1801000'}, {limit_ticks:null}])
    assert.equal(observationAllowed({...pin,...override}, 900001), false);
});
