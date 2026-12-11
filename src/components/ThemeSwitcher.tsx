import React, { useEffect, useRef, useState } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { VELA_THEME_PALETTES, getThemePalette } from '../lib/themes';
import type { MaterialSeed, SpeedUnit } from '../types/transfer';

interface ThemeSwitcherProps {
  theme: 'light' | 'dark';
  seed: MaterialSeed;
  speedUnit: SpeedUnit;
  onToggleTheme: () => void;
  onSelectSeed: (seed: MaterialSeed) => void;
  onChangeSpeedUnit: (unit: SpeedUnit) => void;
}

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = ({
  theme,
  seed,
  speedUnit,
  onToggleTheme,
  onSelectSeed,
  onChangeSpeedUnit,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activePalette = getThemePalette(seed);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Customize theme color (${activePalette.name}) and display preferences`}
        className="min-h-[40px] sm:min-h-[42px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 rounded-full bg-[var(--md-surface-container-high)] border border-[var(--md-outline-variant)] text-xs sm:text-sm font-medium text-[var(--md-on-surface)] hover:border-[var(--md-primary)] transition inline-flex items-center gap-1.5 sm:gap-2 whitespace-nowrap cursor-pointer"
      >
        <span
          className="w-4 h-4 rounded-full shrink-0 border border-black/15 shadow-xs"
          style={{
            background: `linear-gradient(135deg, ${activePalette.swatch} 55%, ${activePalette.accentSwatch} 55%)`,
          }}
          aria-hidden="true"
        />
        <span className="hidden sm:inline">{activePalette.shortLabel}</span>
        <Palette className="w-3.5 h-3.5 text-[var(--md-on-surface-variant)]" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Theme color and display settings"
          className="absolute right-0 mt-2 w-[288px] sm:w-[312px] rounded-3xl bg-[var(--md-surface-container-high)] border border-[var(--md-outline-variant)] shadow-xl p-4 z-50 space-y-4"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-[var(--md-on-surface)]">
                Theme Color
              </div>
              <div className="text-xs text-[var(--md-on-surface-variant)]">
                {activePalette.name}
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-h-[38px] px-3 py-1.5 rounded-full bg-[var(--md-secondary-container)] text-[var(--md-on-secondary-container)] text-xs font-medium hover:opacity-90 transition inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  Light
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  Dark
                </>
              )}
            </button>
          </div>

          {/* 6-Color Theme Grid */}
          <div
            role="radiogroup"
            aria-label="Select Vela color theme"
            className="grid grid-cols-2 gap-2"
          >
            {VELA_THEME_PALETTES.map((palette) => {
              const selected = palette.id === seed;
              const surfaceTint = theme === 'dark' ? palette.tintDark : palette.tintLight;
              return (
                <button
                  key={palette.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSelectSeed(palette.id)}
                  className={`min-h-[48px] px-3 py-2 rounded-2xl border flex items-center justify-between gap-2 transition cursor-pointer ${
                    selected
                      ? 'border-[var(--md-primary)] bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                      : 'border-[var(--md-outline-variant)] bg-[var(--md-surface-container-low)] text-[var(--md-on-surface)] hover:border-[var(--md-outline)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-6 h-6 rounded-full shrink-0 border border-black/15 flex items-center justify-center"
                      style={{
                        background: `linear-gradient(135deg, ${palette.swatch} 55%, ${palette.accentSwatch} 55%)`,
                        boxShadow: `0 0 0 2px ${surfaceTint}`,
                      }}
                      aria-hidden="true"
                    >
                      {selected && <Check className="w-3.5 h-3.5 text-white drop-shadow-xs" />}
                    </span>
                    <span className="text-xs font-semibold truncate">{palette.shortLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Speed Unit Selector */}
          <div className="pt-3 border-t border-[var(--md-outline-variant)] flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[var(--md-on-surface-variant)]">
              Speed Unit
            </span>
            <div
              role="group"
              aria-label="Choose speed display unit"
              className="inline-flex items-center p-0.5 rounded-full bg-[var(--md-surface-container-low)] border border-[var(--md-outline-variant)]"
            >
              {(
                [
                  { id: 'MB', label: 'MB/s' },
                  { id: 'Mb', label: 'Mb/s' },
                ] as const
              ).map((opt) => {
                const active = speedUnit === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeSpeedUnit(opt.id)}
                    aria-pressed={active}
                    className={`min-h-[32px] px-3 py-1 rounded-full font-mono-tabular text-xs font-medium transition cursor-pointer ${
                      active
                        ? 'bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)]'
                        : 'text-[var(--md-on-surface-variant)] hover:text-[var(--md-on-surface)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
