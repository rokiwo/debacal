export type AppThemeId = 'sakura' | 'greige' | 'mint' | 'sky' | 'midnight';

export interface AppThemeOption {
  id: AppThemeId;
  label: string;
  shortLabel: string;
  emoji: string;
  swatchBg: string;
  swatchAccent: string;
  metaThemeColor: string;
  description: string;
}

export const APP_THEMES: AppThemeOption[] = [
  {
    id: 'sakura',
    label: 'さくらピンク',
    shortLabel: 'さくら',
    emoji: '🌸',
    swatchBg: '#FFFBF7',
    swatchAccent: '#FF8FAB',
    metaThemeColor: '#FFFBF7',
    description: 'やさしく華やかな定番ピンク',
  },
  {
    id: 'greige',
    label: '大人グレージュ',
    shortLabel: 'グレージュ',
    emoji: '🧸',
    swatchBg: '#FAF7F2',
    swatchAccent: '#A68A72',
    metaThemeColor: '#FAF7F2',
    description: '落ち着いたカフェラテ調',
  },
  {
    id: 'mint',
    label: 'ミントボタニカル',
    shortLabel: 'ミント',
    emoji: '🌿',
    swatchBg: '#F4FBF8',
    swatchAccent: '#34A885',
    metaThemeColor: '#F4FBF8',
    description: '爽やかで見やすいグリーン',
  },
  {
    id: 'sky',
    label: 'スカイブルー',
    shortLabel: 'スカイ',
    emoji: '🌊',
    swatchBg: '#F4F9FD',
    swatchAccent: '#3B9EE8',
    metaThemeColor: '#F4F9FD',
    description: 'すっきり透明感のあるブルー',
  },
  {
    id: 'midnight',
    label: 'ミッドナイト',
    shortLabel: 'ダーク',
    emoji: '🌙',
    swatchBg: '#12151E',
    swatchAccent: '#818CF8',
    metaThemeColor: '#12151E',
    description: '夜でも目に優しいダークモード',
  },
];

const LS_THEME_KEY = 'debacal_ui_theme_v1';

export function loadSavedThemeId(): AppThemeId {
  try {
    const raw = localStorage.getItem(LS_THEME_KEY) as AppThemeId | null;
    if (raw && APP_THEMES.some((t) => t.id === raw)) {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'sakura';
}

export function applyThemeToDocument(themeId: AppThemeId): void {
  if (typeof document === 'undefined') return;
  const resolved = APP_THEMES.find((t) => t.id === themeId) || APP_THEMES[0];
  document.documentElement.setAttribute('data-theme', resolved.id);
  document.documentElement.style.backgroundColor = resolved.swatchBg;
  document.documentElement.style.colorScheme = resolved.id === 'midnight' ? 'dark' : 'light';
  const existingMetas = document.querySelectorAll('meta[name="theme-color"]');
  existingMetas.forEach((m) => m.remove());
  const meta = document.createElement('meta');
  meta.setAttribute('name', 'theme-color');
  meta.setAttribute('content', resolved.metaThemeColor);
  document.head.appendChild(meta);
}

export function saveAndApplyTheme(themeId: AppThemeId): void {
  try {
    localStorage.setItem(LS_THEME_KEY, themeId);
  } catch {
    // ignore
  }
  applyThemeToDocument(themeId);
}
