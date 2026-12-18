export function resolveMarkdownLink(source: string, href: string) {
  if (/^[\w+.-]+:|^\/\//.test(href)) return null;
  const hash = href.indexOf('#');
  const encodedPath = (hash < 0 ? href : href.slice(0, hash)).split('?', 1)[0];
  try {
    const anchor = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1));
    if (!encodedPath) return { path: source, anchor };

    const parts = encodedPath.startsWith('/') ? [] : source.split('/').slice(0, -1);
    for (const encodedPart of encodedPath.split('/')) {
      const part = decodeURIComponent(encodedPart);
      if (/[\/\\\0]/.test(part)) return null;
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return null;
        parts.pop();
      } else {
        parts.push(part);
      }
    }
    return parts.length ? { path: parts.join('/'), anchor } : null;
  } catch {
    return null;
  }
}

export function markdownHeadingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s+/g, '-');
}
