import type { LinkProbeResult, WifiRadioProfile, WifiStandardId } from '../types/transfer';
import {
  VelaNative,
  isVelaNativeAvailable,
  mapNativeWifiStandardToId,
  type WifiLinkInfo,
} from '../native/velaNative';
import { apiUrl, hasConfiguredServerUrl, isCapacitorNative } from './serverConfig';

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
    compliant: true,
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
      'IEEE 802.11g (Wi-Fi 3) is legacy. Reconnect to a Wi-Fi 4+ or 5 GHz access point.',
  },
  {
    id: 'wifi-off',
    headerCode: 'wifi-off',
    medium: 'wifi',
    generationLabel: 'Wi-Fi is Off',
    ieeeLabel: 'Disabled',
    bandLabel: 'Off',
    channelWidth: '0 MHz',
    maxLinkMbps: 0,
    typicalThroughputMBps: 0,
    compliant: false,
    blockReason:
      'Wi-Fi and mobile network are completely disabled. Enable Wi-Fi or Cellular to transfer files.',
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
    compliant: true,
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
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'wifi-off';
  }
  const hints = readBrowserNetworkHints();
  if (hints.connectionType === 'cellular') {
    return 'cellular';
  }
  if (hints.effectiveType === '2g' || hints.effectiveType === 'slow-2g') {
    return 'wifi-off';
  }
  if (hints.effectiveType === '3g') {
    return '802.11n';
  }
  if (hints.downlinkMbps !== null && hints.downlinkMbps < 5) {
    return '802.11ac';
  }
  return '802.11ax';
}

export async function openWifiSelector(): Promise<boolean> {
  if (typeof window !== 'undefined' && typeof (window as any).VelaNative !== 'undefined') {
    const vn = (window as any).VelaNative;
    if (typeof vn.openWifiSelector === 'function') {
      try {
        const raw = vn.openWifiSelector();
        const res = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Boolean(res?.success);
      } catch {
        // fallback
      }
    }
  }
  if (isVelaNativeAvailable()) {
    try {
      const res = await VelaNative.openWifiSelector();
      return Boolean(res?.success);
    } catch {
      return false;
    }
  }
  return false;
}

export async function inspectNativeWifiLink(strictWifi5Plus = false): Promise<{
  info: WifiLinkInfo;
  standardId: WifiStandardId;
} | null> {
  if (typeof window !== 'undefined' && typeof (window as any).VelaNative !== 'undefined') {
    const vn = (window as any).VelaNative;
    if (typeof vn.checkWifiLink === 'function') {
      try {
        const raw = vn.checkWifiLink(JSON.stringify({ strictWifi5Plus }));
        const info: WifiLinkInfo = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return {
          info,
          standardId: mapNativeWifiStandardToId(info),
        };
      } catch {
        // fallback
      }
    }
  }
  if (!isVelaNativeAvailable()) return null;
  const info = await VelaNative.checkWifiLink({ strictWifi5Plus });
  return {
    info,
    standardId: mapNativeWifiStandardToId(info),
  };
}

export async function probeServerLink(): Promise<LinkProbeResult> {
  const hints = readBrowserNetworkHints();
  const hasServer = hasConfiguredServerUrl();

  if (isCapacitorNative() && !hasServer) {
    if (isVelaNativeAvailable()) {
      const start = performance.now();
      const info = await VelaNative.checkWifiLink({ strictWifi5Plus: false });
      const rttMs = Math.max(1, Math.round(performance.now() - start));
      const measuredMBps = info.linkSpeedMbps > 0 ? Number((info.linkSpeedMbps / 8).toFixed(1)) : 0;
      return {
        rttMs,
        measuredMBps,
        browserEffectiveType: info.wifiStandard,
        browserDownlinkMbps: info.linkSpeedMbps || null,
        checkedAt: Date.now(),
      };
    }
    return {
      rttMs: 1,
      measuredMBps: hints.downlinkMbps ? Number((hints.downlinkMbps / 8).toFixed(1)) : 0,
      browserEffectiveType: hints.effectiveType,
      browserDownlinkMbps: hints.downlinkMbps,
      checkedAt: Date.now(),
    };
  }

  const start = performance.now();
  const response = await fetch(apiUrl(`/api/link/probe?t=${Date.now()}`), {
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Probe failed (${response.status})`);
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Relay server offline');
  }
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
