import type { LinkProbeResult, WifiRadioProfile, WifiStandardId } from '../types/transfer';

export const WIFI_RADIO_PROFILES: WifiRadioProfile[] = [
  {
    id: 'ethernet-10g',
    headerCode: 'ethernet',
    medium: 'ethernet',
    generationLabel: '2.5G Ethernet',
    ieeeLabel: 'IEEE 802.3bz',
    bandLabel: 'Wired LAN',
    channelWidth: 'Full Duplex',
    maxLinkMbps: 2500,
    typicalThroughputMBps: 210,
    compliant: true,
  },
  {
    id: 'ethernet-1g',
    headerCode: 'ethernet',
    medium: 'ethernet',
    generationLabel: 'Gigabit Ethernet',
    ieeeLabel: '1000BASE-T',
    bandLabel: 'Wired LAN',
    channelWidth: 'Full Duplex',
    maxLinkMbps: 1000,
    typicalThroughputMBps: 112,
    compliant: true,
  },
  {
    id: '802.11be',
    headerCode: '802.11be',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 7',
    ieeeLabel: 'IEEE 802.11be',
    bandLabel: '6 GHz MLO',
    channelWidth: '320 MHz',
    maxLinkMbps: 4800,
    typicalThroughputMBps: 185,
    compliant: true,
  },
  {
    id: '802.11ax-6e',
    headerCode: '802.11ax',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 6E',
    ieeeLabel: 'IEEE 802.11ax',
    bandLabel: '6 GHz',
    channelWidth: '160 MHz',
    maxLinkMbps: 2402,
    typicalThroughputMBps: 128,
    compliant: true,
  },
  {
    id: '802.11ax',
    headerCode: '802.11ax',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 6',
    ieeeLabel: 'IEEE 802.11ax',
    bandLabel: '5 GHz',
    channelWidth: '80 MHz',
    maxLinkMbps: 1201,
    typicalThroughputMBps: 84,
    compliant: true,
  },
  {
    id: '802.11ac',
    headerCode: '802.11ac',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 5',
    ieeeLabel: 'IEEE 802.11ac',
    bandLabel: '5 GHz',
    channelWidth: '80 MHz',
    maxLinkMbps: 866,
    typicalThroughputMBps: 56,
    compliant: true,
  },
  {
    id: '802.11n',
    headerCode: '802.11n',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 4',
    ieeeLabel: 'IEEE 802.11n',
    bandLabel: '2.4 GHz',
    channelWidth: '20 MHz',
    maxLinkMbps: 144,
    typicalThroughputMBps: 8.5,
    compliant: false,
    blockReason:
      'Legacy 2.4 GHz Wi-Fi 4 (802.11n) does not meet Vela SFTP’s Wi-Fi 5 (802.11ac) minimum link policy.',
  },
  {
    id: '802.11g',
    headerCode: '802.11g',
    medium: 'wifi',
    generationLabel: 'Wi-Fi 3',
    ieeeLabel: 'IEEE 802.11g',
    bandLabel: '2.4 GHz',
    channelWidth: '20 MHz',
    maxLinkMbps: 54,
    typicalThroughputMBps: 2.8,
    compliant: false,
    blockReason:
      'IEEE 802.11g (Wi-Fi 3) is blocked. Reconnect to a 5 GHz or 6 GHz Wi-Fi 5+ access point.',
  },
  {
    id: 'cellular',
    headerCode: 'cellular',
    medium: 'wifi',
    generationLabel: 'Cellular',
    ieeeLabel: '4G / 5G Mobile',
    bandLabel: 'Carrier WAN',
    channelWidth: 'Metered',
    maxLinkMbps: 120,
    typicalThroughputMBps: 11,
    compliant: false,
    blockReason:
      'Cellular data is blocked to prevent metered carrier transfers. Join a local Wi-Fi 5 (802.11ac) or newer network.',
  },
];

export function getWifiProfile(id: WifiStandardId): WifiRadioProfile {
  return WIFI_RADIO_PROFILES.find((p) => p.id === id) ?? WIFI_RADIO_PROFILES[4];
}

interface NetworkInfoLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  type?: string;
}

export function readBrowserNetworkHints(): {
  effectiveType: string;
  downlinkMbps: number | null;
  connectionType: string;
} {
  const nav = navigator as Navigator & { connection?: NetworkInfoLike };
  const conn = nav.connection;
  return {
    effectiveType: conn?.effectiveType ?? '4g',
    downlinkMbps: typeof conn?.downlink === 'number' ? conn.downlink : null,
    connectionType: conn?.type ?? 'wifi',
  };
}

export function detectInitialWifiStandard(): WifiStandardId {
  const hints = readBrowserNetworkHints();
  if (hints.connectionType === 'cellular') {
    return 'cellular';
  }
  if (hints.effectiveType === '2g' || hints.effectiveType === 'slow-2g') {
    return '802.11g';
  }
  if (hints.effectiveType === '3g') {
    return '802.11n';
  }
  if (hints.downlinkMbps !== null && hints.downlinkMbps < 5) {
    return '802.11ac';
  }
  return '802.11ax';
}

export async function probeServerLink(): Promise<LinkProbeResult> {
  const hints = readBrowserNetworkHints();
  const start = performance.now();
  const response = await fetch(`/api/link/probe?t=${Date.now()}`, {
    cache: 'no-store',
  });
  const headerDone = performance.now();
  const buf = await response.arrayBuffer();
  const end = performance.now();

  const rttMs = Math.max(1, Math.round(headerDone - start));
  const totalSec = Math.max(0.002, (end - start) / 1000);
  const measuredMBps = buf.byteLength / (1024 * 1024) / totalSec;

  return {
    rttMs,
    measuredMBps: Number(measuredMBps.toFixed(1)),
    browserEffectiveType: hints.effectiveType,
    browserDownlinkMbps: hints.downlinkMbps,
    checkedAt: Date.now(),
  };
}
