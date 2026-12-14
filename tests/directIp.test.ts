import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectDirectIpSnapshot, isValidIpv4 } from '../src/lib/directIp';

test('validates IPv4 octets rather than just dotted-number shape', () => {
  assert.equal(isValidIpv4('192.168.1.1'), true);
  assert.equal(isValidIpv4('256.168.1.1'), false);
  assert.equal(isValidIpv4('192.168.1'), false);
});

test('contacts public IP providers only when explicitly enabled', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const requests: string[] = [];
  const fakeWindow = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    location: {
      protocol: 'http:',
      hostname: 'vela.test',
      origin: 'http://vela.test',
    },
  } as unknown as Window;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const ip = url.includes('api6.ipify.org') ? '2001:4860:4860::8888' : '8.8.8.8';
    const body = url.includes('ipify.org') ? { ip } : { interfaces: [] };
    return new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const snapshot = await detectDirectIpSnapshot({});
    assert.equal(requests.some((url) => url.includes('ipify.org')), false);
    assert.equal(snapshot.publicIpv4, null);
    assert.equal(snapshot.publicIpv6, null);

    requests.length = 0;
    await detectDirectIpSnapshot({ includePublicIpLookup: true });
    assert.deepEqual(
      requests.filter((url) => url.includes('ipify.org')).sort(),
      ['https://api.ipify.org?format=json', 'https://api6.ipify.org?format=json'].sort()
    );

    requests.length = 0;
    fakeWindow.location.hostname = 'super-teachy.github.io';
    await detectDirectIpSnapshot({});
    assert.equal(requests.some((url) => url.includes('/api/discovery/scan')), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  }
});
