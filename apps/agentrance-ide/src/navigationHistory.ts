export type FilePosition = { line: number; column: number; length: number; scrollTop?: number; scrollLeft?: number };

export type NavigationLocation = { key: string } & (
  | { kind: 'document'; path: string; position?: FilePosition }
  | { kind: 'chat'; chatId: number; match?: { query: string; occurrence: number } }
  | { kind: 'terminal'; match?: { row: number; text: string } }
);

export type NavigationHistory = { entries: NavigationLocation[]; index: number };

function anchor(location: NavigationLocation) {
  if (location.kind !== 'document') return location.match;
  if (!location.position) return;
  const { line, column, length } = location.position;
  return { line, column, length };
}

export function recordVisit(history: NavigationHistory, location: NavigationLocation, previous?: NavigationLocation): NavigationHistory {
  const current = history.entries[history.index];
  if (current?.key === location.key) {
    const destination = anchor(location);
    if (!destination || JSON.stringify(anchor(previous ?? current)) === JSON.stringify(destination)) return history;
  }
  const entries = history.entries.slice(0, history.index + 1);
  if (previous) entries[history.index] = previous;
  entries.push(location);
  if (entries.length > 100) entries.shift();
  return { entries, index: entries.length - 1 };
}

export function nextVisit(history: NavigationHistory, step: -1 | 1, available: (location: NavigationLocation) => boolean): number {
  for (let index = history.index + step; index >= 0 && index < history.entries.length; index += step) {
    if (available(history.entries[index])) return index;
  }
  return -1;
}
