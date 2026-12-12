import { useCallback, useEffect, useState } from 'react';
import {
  INITIAL_DIRECT_IP_SNAPSHOT,
  detectDirectIpSnapshot,
  type DirectIpSnapshot,
} from '../lib/directIp';
import type { NetworkInterfaceSummary } from '../types/transfer';
import type { WifiLinkInfo } from '../native/velaNative';

const PUBLIC_IP_LOOKUP_STORAGE_KEY = 'vela-sftp-public-ip-lookup';

function getInitialPublicIpLookupEnabled(): boolean {
  try {
    return localStorage.getItem(PUBLIC_IP_LOOKUP_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function useDirectIpLookup(options: {
  nativeWifiLink: WifiLinkInfo | null;
  isNativePluginReady: boolean;
  networkInterfaces: NetworkInterfaceSummary[];
}) {
  const { nativeWifiLink, isNativePluginReady, networkInterfaces } = options;
  const [directIpSnapshot, setDirectIpSnapshot] = useState<DirectIpSnapshot>(() => ({
    ...INITIAL_DIRECT_IP_SNAPSHOT,
    isLoading: true,
  }));
  const [publicIpLookupEnabled, setPublicIpLookupEnabled] = useState(
    getInitialPublicIpLookupEnabled
  );

  const refreshDirectIp = useCallback(async () => {
    setDirectIpSnapshot((previous) => ({ ...previous, isLoading: true, error: null }));
    try {
      const next = await detectDirectIpSnapshot({
        nativeWifiLink,
        isNativePluginReady,
        networkInterfaces,
        includePublicIpLookup: publicIpLookupEnabled,
      });
      setDirectIpSnapshot(next);
    } catch (error) {
      setDirectIpSnapshot((previous) => ({
        ...previous,
        isLoading: false,
        detectedAt: Date.now(),
        error: error instanceof Error ? error.message : 'Unable to detect IP addresses.',
      }));
    }
  }, [isNativePluginReady, nativeWifiLink, networkInterfaces, publicIpLookupEnabled]);

  const handleTogglePublicIpLookup = useCallback((enabled: boolean) => {
    try {
      localStorage.setItem(PUBLIC_IP_LOOKUP_STORAGE_KEY, String(enabled));
    } catch {
      // The preference still applies for this app session if storage is unavailable.
    }
    setPublicIpLookupEnabled(enabled);
  }, []);

  useEffect(() => {
    void refreshDirectIp();
  }, [refreshDirectIp]);

  return {
    directIpSnapshot,
    publicIpLookupEnabled,
    refreshDirectIp,
    handleTogglePublicIpLookup,
  };
}
