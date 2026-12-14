import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getWifiProfile, inferBrowserWifiStandard } from '../src/lib/wifiGuard';

test('does not infer a Wi-Fi generation from browser connection quality', () => {
  assert.equal(
    inferBrowserWifiStandard({ connectionType: 'wifi', effectiveType: '3g', downlinkMbps: 3 }),
    '802.11ax'
  );
});

test('maps explicit cellular and Ethernet hints to matching transfer profiles', () => {
  assert.equal(
    inferBrowserWifiStandard({ connectionType: 'cellular', effectiveType: '4g', downlinkMbps: 20 }),
    'cellular'
  );
  assert.equal(getWifiProfile('cellular').compliant, false);
  assert.equal(
    inferBrowserWifiStandard({ connectionType: 'ethernet', effectiveType: '4g', downlinkMbps: 100 }),
    'ethernet-1g'
  );
});
