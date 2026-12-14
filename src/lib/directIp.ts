import { VelaNative, isVelaNativeAvailable, type WifiLinkInfo } from '../native/velaNative';
import type { NetworkInterfaceSummary } from '../types/transfer';
import {
  apiUrl,
  hasConfiguredServerUrl,
  isCapacitorNative,
  isGitHubPagesStaticHostWithoutServer,
  parseJsonResponseSafe,
} from './serverConfig';

export interface DirectIpSnapshot {
  lanIpv4: string | null;
  publicIpv4: string | null;
  publicIpv6: string | null;
  lanSource: 'native-wifi' | 'webrtc-ice' | 'relay-interface' | 'unavailable';
  wanSource: 'webrtc-stun' | 'ipify' | 'webrtc+ipify' | 'unavailable';
  wifiBandLabel: string | null;
  cgnatLikely: boolean;
  isLoading: boolean;
  detectedAt: number | null;
  error: string | null;
}

export const INITIAL_DIRECT_IP_SNAPSHOT: DirectIpSnapshot = {
  lanIpv4: null,
  publicIpv4: null,
  publicIpv6: null,
  lanSource: 'unavailable',
  wanSource: 'unavailable',
  wifiBandLabel: null,
  cgnatLikely: false,
  isLoading: false,
  detectedAt: null,
  error: null,
};

export function isValidIpv4(ip: string): boolean {
  const trimmed = ip.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

export function isPrivateOrLanIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function isCgnatIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

export function isUsableLanIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  if (ip === '0.0.0.0' || ip.startsWith('127.')) return false;
  return isPrivateOrLanIpv4(ip) || isCgnatIpv4(ip);
}

export function isValidPublicIpv4(ip: string): boolean {
  if (!isValidIpv4(ip)) return false;
  if (ip === '0.0.0.0' || ip.startsWith('127.')) return false;
  return !isPrivateOrLanIpv4(ip) && !isCgnatIpv4(ip);
}

export function isGlobalIpv6(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!clean.includes(':')) return false;
  if (clean === '::' || clean === '::1') return false;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return false;
  if (clean.startsWith('::ffff:')) return false;
  return /^[0-9a-f:]+$/.test(clean);
}

interface WebRtcGatheredIps {
  lanIpv4: string | null;
  publicIpv4: string | null;
  publicIpv6: string | null;
}

function parseCandidateString(raw: string): { ip: string; type: string } | null {
  // Format: "candidate:<foundation> <component> <protocol> <priority> <ip> <port> typ <type> ..."
  const match = raw.match(
    /candidate:\S+\s+\d+\s+\S+\s+\d+\s+([^\s]+)\s+\d+\s+typ\s+(\S+)/i
  );
  if (!match) return null;
  const ip = match[1].trim();
  const type = match[2].toLowerCase();
  if (!ip || ip.endsWith('.local')) return null;
  return { ip, type };
}

async function gatherWebRtcIps(
  timeoutMs = 2600,
  includePublicIpLookup = false
): Promise<WebRtcGatheredIps> {
  const result: WebRtcGatheredIps = {
    lanIpv4: null,
    publicIpv4: null,
    publicIpv6: null,
  };

  if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
    return result;
  }

  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({
      iceServers: includePublicIpLookup
        ? [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
          ]
        : [],
    });
    pc.createDataChannel('vela-ip-probe');

    const donePromise = new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, timeoutMs);
      if (!pc) {
        window.clearTimeout(timer);
        resolve();
        return;
      }
      pc.onicecandidate = (event) => {
        if (!event.candidate) {
          window.clearTimeout(timer);
          resolve();
          return;
        }
        const candStr = event.candidate.candidate || '';
        const parsed = parseCandidateString(candStr);
        if (!parsed) return;

        const { ip, type } = parsed;
        if (isValidIpv4(ip)) {
          if (type === 'host' && isUsableLanIpv4(ip) && !result.lanIpv4) {
            result.lanIpv4 = ip;
          } else if (type === 'srflx' && isValidPublicIpv4(ip) && !result.publicIpv4) {
            result.publicIpv4 = ip;
          } else if (!isPrivateOrLanIpv4(ip) && !isCgnatIpv4(ip) && !result.publicIpv4) {
            result.publicIpv4 = ip;
          }
        } else if (isGlobalIpv6(ip) && !result.publicIpv6) {
          result.publicIpv6 = ip.replace(/^\[|\]$/g, '').split('%')[0];
        }

        // Also check relatedAddress (raddr) for local IP when srflx arrives
        const raddrMatch = candStr.match(/\sraddr\s+([^\s]+)/i);
        if (raddrMatch) {
          const raddr = raddrMatch[1].trim();
          if (isUsableLanIpv4(raddr) && !result.lanIpv4) {
            result.lanIpv4 = raddr;
          } else if (isGlobalIpv6(raddr) && !result.publicIpv6) {
            result.publicIpv6 = raddr.replace(/^\[|\]$/g, '').split('%')[0];
          }
        }
      };

      pc.onicegatheringstatechange = () => {
        if (pc?.iceGatheringState === 'complete') {
          window.clearTimeout(timer);
          resolve();
        }
      };
    });

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await donePromise;
  } catch {
    // WebRTC probe may be blocked by strict privacy settings
  } finally {
    try {
      pc?.close();
    } catch {
      // ignore close errors
    }
  }

  return result;
}

async function fetchIpifyAddress(endpoint: string, timeoutMs = 3600): Promise<string | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      cache: 'no-store',
      signal: controller.signal,
    });
    const parsed = await parseJsonResponseSafe<{ ip?: string }>(res);
    if (!parsed.ok || !parsed.data || typeof parsed.data.ip !== 'string') {
      return null;
    }
    return parsed.data.ip.trim();
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function detectDirectIpSnapshot(options?: {
  nativeWifiLink?: WifiLinkInfo | null;
  isNativePluginReady?: boolean;
  networkInterfaces?: NetworkInterfaceSummary[];
  includePublicIpLookup?: boolean;
}): Promise<DirectIpSnapshot> {
  let wifiLink = options?.nativeWifiLink ?? null;
  const nativeReady = options?.isNativePluginReady ?? isVelaNativeAvailable();

  let lanIpv4: string | null = null;
  let lanSource: DirectIpSnapshot['lanSource'] = 'unavailable';

  // 1. Check native Android WifiManager / ConnectivityManager IP first
  if (nativeReady) {
    try {
      if (!wifiLink || !wifiLink.localIp) {
        wifiLink = await VelaNative.checkWifiLink({ strictWifi5Plus: false });
      }
      if (wifiLink?.localIp && isValidIpv4(wifiLink.localIp) && !wifiLink.localIp.startsWith('127.')) {
        lanIpv4 = wifiLink.localIp;
        lanSource = 'native-wifi';
      }
    } catch {
      // ignore native wifi check error and continue with WebRTC
    }
  }

  const includePublicIpLookup = options?.includePublicIpLookup ?? false;

  // 2. Public IP lookup is opt-in because it contacts third-party STUN and ipify services.
  const [webrtcIps, ipifyV4Fallback, ipifyV6Fallback] = await Promise.all([
    gatherWebRtcIps(2600, includePublicIpLookup),
    includePublicIpLookup ? fetchIpifyAddress('https://api.ipify.org?format=json') : null,
    includePublicIpLookup ? fetchIpifyAddress('https://api6.ipify.org?format=json') : null,
  ]);

  if (!lanIpv4 && webrtcIps.lanIpv4) {
    lanIpv4 = webrtcIps.lanIpv4;
    lanSource = 'webrtc-ice';
  }

  // 3. Fallback to server-reported local interface IP (helpful on desktop Chromium where mDNS obscures host ICE IP)
  if (!lanIpv4 && options?.networkInterfaces && options.networkInterfaces.length > 0) {
    const preferred =
      options.networkInterfaces.find((iface) => isUsableLanIpv4(iface.address)) ??
      options.networkInterfaces.find((iface) => isValidIpv4(iface.address));
    if (preferred) {
      lanIpv4 = preferred.address;
      lanSource = 'relay-interface';
    }
  }

  if (
    !lanIpv4 &&
    !isGitHubPagesStaticHostWithoutServer() &&
    (!isCapacitorNative() || hasConfiguredServerUrl())
  ) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2200);
      const res = await fetch(apiUrl('/api/discovery/scan'), {
        cache: 'no-store',
        signal: controller.signal,
      }).finally(() => window.clearTimeout(timer));
      const parsed = await parseJsonResponseSafe<{ interfaces?: NetworkInterfaceSummary[] }>(res);
      const ifaces = parsed.data?.interfaces ?? [];
      const preferred =
        ifaces.find((iface) => isUsableLanIpv4(iface.address)) ??
        ifaces.find((iface) => isValidIpv4(iface.address));
      if (preferred) {
        lanIpv4 = preferred.address;
        lanSource = 'relay-interface';
      }
    } catch {
      // relay optional
    }
  }

  const stunV4 = webrtcIps.publicIpv4;
  const httpV4 = ipifyV4Fallback && isValidPublicIpv4(ipifyV4Fallback) ? ipifyV4Fallback : null;
  const publicIpv4 = stunV4 || httpV4 || null;

  const stunV6 = webrtcIps.publicIpv6;
  const httpV6 = ipifyV6Fallback && isGlobalIpv6(ipifyV6Fallback) ? ipifyV6Fallback : null;
  const publicIpv6 = stunV6 || httpV6 || null;

  let wanSource: DirectIpSnapshot['wanSource'] = 'unavailable';
  if (stunV4 && httpV4) wanSource = 'webrtc+ipify';
  else if (stunV4 || stunV6) wanSource = 'webrtc-stun';
  else if (httpV4 || httpV6) wanSource = 'ipify';

  const wifiBandLabel = wifiLink
    ? `${wifiLink.wifiStandard}${wifiLink.frequencyMhz > 0 ? ` · ${wifiLink.frequencyMhz} MHz` : ''}`
    : null;

  const cgnatLikely =
    Boolean(lanIpv4 && isCgnatIpv4(lanIpv4)) ||
    Boolean(lanIpv4 && publicIpv4 && lanIpv4 !== publicIpv4);

  return {
    lanIpv4,
    publicIpv4,
    publicIpv6,
    lanSource,
    wanSource,
    wifiBandLabel,
    cgnatLikely,
    isLoading: false,
    detectedAt: Date.now(),
    error: !lanIpv4 && !publicIpv4 && !publicIpv6
      ? 'Could not detect LAN or WAN IP addresses. Verify Wi-Fi or internet connectivity.'
      : null,
  };
}
