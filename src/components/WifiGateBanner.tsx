import React from 'react';
import { ShieldAlert, Wifi } from 'lucide-react';
import type { WifiRadioProfile } from '../types/transfer';

interface WifiGateBannerProps {
  profile: WifiRadioProfile;
  profileEstimated: boolean;
  onSwitchToCompliant: () => void;
  onOpenRadioSettings: () => void;
}

export const WifiGateBanner: React.FC<WifiGateBannerProps> = ({
  profile,
  profileEstimated,
  onSwitchToCompliant,
  onOpenRadioSettings,
}) => {
  if (profile.compliant) {
    if (!profileEstimated) return null;
    return (
      <div
        role="status"
        className="rounded-2xl px-4 py-3 border border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-xs text-[var(--md-on-surface-variant)]"
      >
        Browser Wi-Fi profile is an estimate based on available network hints; it does not verify
        your actual Wi-Fi standard.
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="rounded-3xl p-5 border border-[var(--md-error)]/30 bg-[var(--md-error-container)] text-[var(--md-on-error-container)] transition-colors"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-2xl bg-[var(--md-error)]/15 flex items-center justify-center shrink-0 mt-0.5">
            <ShieldAlert className="w-5 h-5 text-[var(--md-error)]" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-semibold leading-snug">
              {profileEstimated ? 'Transfer Profile Not Allowed' : 'Transfer Locked'} —{' '}
              {profile.generationLabel} ({profile.ieeeLabel})
            </h2>
            <p className="text-xs sm:text-sm opacity-90 mt-1 max-w-2xl leading-relaxed">
              {profile.blockReason}{' '}
              {profileEstimated
                ? 'This browser profile is estimated from network hints and cannot verify the actual Wi-Fi standard.'
                : 'Transfers are blocked by the selected/native link profile until a Wi-Fi 5 (IEEE 802.11ac) or newer link is active.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onSwitchToCompliant}
            className="min-h-[44px] px-4 py-2 rounded-full bg-[var(--md-error)] text-white text-xs sm:text-sm font-medium hover:opacity-90 active:scale-[0.98] transition whitespace-nowrap inline-flex items-center gap-2 cursor-pointer"
          >
            <Wifi className="w-4 h-4" aria-hidden="true" />
            Select Wi-Fi 6 profile
          </button>
          <button
            type="button"
            onClick={onOpenRadioSettings}
            className="min-h-[44px] px-4 py-2 rounded-full border border-[var(--md-on-error-container)]/30 text-xs sm:text-sm font-medium hover:bg-[var(--md-on-error-container)]/10 transition whitespace-nowrap cursor-pointer"
          >
            Inspect Radio
          </button>
        </div>
      </div>
    </div>
  );
};
