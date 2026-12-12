import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canReserveRelayStorage, getRelayFileReservationBytes } from '../src/server/relayQuota';

test('reserves AES-GCM authentication overhead for every encrypted chunk', () => {
  assert.equal(getRelayFileReservationBytes(100, 3), 148);
  assert.equal(getRelayFileReservationBytes(0, 1), 16);
});

test('rejects unsafe file reservations and enforces the aggregate limit', () => {
  assert.equal(getRelayFileReservationBytes(Number.MAX_SAFE_INTEGER, 1), null);
  assert.equal(getRelayFileReservationBytes(1, 0), null);
  assert.equal(canReserveRelayStorage(60, 40, 100), true);
  assert.equal(canReserveRelayStorage(60, 41, 100), false);
  assert.equal(canReserveRelayStorage(Number.MAX_SAFE_INTEGER, 1, 100), false);
});
