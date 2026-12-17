export type Appearance = 'system' | 'light' | 'dark';
export type Theme = Exclude<Appearance, 'system'>;

export const appearanceKey = 'agentrance-ide.appearance';

export function readAppearance(): Appearance {
  try {
    const value = localStorage.getItem(appearanceKey);
    if (value === 'light' || value === 'dark') return value;
  } catch {
    // Use the system appearance when storage is unavailable.
  }
  return 'system';
}

export function resolveTheme(appearance: Appearance, prefersDark: boolean): Theme {
  return appearance === 'system' ? (prefersDark ? 'dark' : 'light') : appearance;
}
