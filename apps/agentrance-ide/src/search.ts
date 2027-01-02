export const searchResultLimit = 300;

export function literalMatches(text: string, query: string) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.matchAll(new RegExp(literal, 'giu'));
}

export function matchPreview(text: string, index: number) {
  const start = Math.max(0, index - 48);
  return (start ? '…' : '') + text.slice(start, start + 160).trim() +
    (start + 160 < text.length ? '…' : '');
}

export type FileMatch = {
  path: string;
  line: number;
  column: number;
  length: number;
  preview: string;
};

export type SearchResult =
  | ({ kind: 'file' } & FileMatch)
  | { kind: 'chat'; id: number; name: string; occurrence: number; preview: string }
  | { kind: 'terminal'; row: number; text: string; preview: string };
