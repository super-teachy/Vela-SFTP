import type { MaterialSeed } from '../types/transfer';

export interface VelaThemePalette {
  id: MaterialSeed;
  name: string;
  shortLabel: string;
  swatch: string;
  accentSwatch: string;
  tintLight: string;
  tintDark: string;
}

export const VELA_THEME_PALETTES: VelaThemePalette[] = [
  {
    id: 'sage',
    name: 'Emerald Tide',
    shortLabel: 'Emerald',
    swatch: '#0d7a62',
    accentSwatch: '#3b6ea5',
    tintLight: '#eef7f4',
    tintDark: '#0b1412',
  },
  {
    id: 'cobalt',
    name: 'Ocean Cobalt',
    shortLabel: 'Cobalt',
    swatch: '#2259c9',
    accentSwatch: '#6d4c9c',
    tintLight: '#eff4fc',
    tintDark: '#0b111c',
  },
  {
    id: 'amber',
    name: 'Sunset Amber',
    shortLabel: 'Amber',
    swatch: '#b8620c',
    accentSwatch: '#4c7542',
    tintLight: '#fbf5ec',
    tintDark: '#16110b',
  },
  {
    id: 'coral',
    name: 'Coral Rose',
    shortLabel: 'Coral',
    swatch: '#c83e5b',
    accentSwatch: '#b56a1f',
    tintLight: '#fdf1f3',
    tintDark: '#170d11',
  },
  {
    id: 'iris',
    name: 'Royal Iris',
    shortLabel: 'Iris',
    swatch: '#5b46c8',
    accentSwatch: '#1f7a8c',
    tintLight: '#f3f1fd',
    tintDark: '#0f0d1b',
  },
  {
    id: 'slate',
    name: 'Nordic Slate',
    shortLabel: 'Slate',
    swatch: '#394f66',
    accentSwatch: '#217373',
    tintLight: '#f1f4f7',
    tintDark: '#0d1216',
  },
];

export function isValidMaterialSeed(val: string | null): val is MaterialSeed {
  return (
    val === 'sage' ||
    val === 'cobalt' ||
    val === 'amber' ||
    val === 'coral' ||
    val === 'iris' ||
    val === 'slate'
  );
}

export function getThemePalette(seed: MaterialSeed): VelaThemePalette {
  return VELA_THEME_PALETTES.find((p) => p.id === seed) ?? VELA_THEME_PALETTES[0];
}
