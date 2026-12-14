import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowedCorsOrigin } from '../src/server/cors';

test('allows the app, Capacitor, localhost, and private LAN origins', () => {
  for (const origin of [
    'https://super-teachy.github.io',
    'capacitor://localhost',
    'http://localhost:3000',
    'https://127.0.0.1:8443',
    'http://192.168.1.40:3000',
    'https://10.2.3.4',
    'http://172.20.10.2:3000',
  ]) {
    assert.equal(isAllowedCorsOrigin(origin), true, origin);
  }
});

test('rejects lookalike or public origins that only share a local-IP prefix', () => {
  for (const origin of [
    'https://evil.example',
    'http://127.0.0.1.attacker.example',
    'http://10.attacker.example',
    'http://192.168.attacker.example',
    'http://172.16.attacker.example',
    'http://172.32.0.1',
    'http://192.168.300.1',
    'capacitor://attacker.example',
    'file://localhost',
  ]) {
    assert.equal(isAllowedCorsOrigin(origin), false, origin);
  }
});
