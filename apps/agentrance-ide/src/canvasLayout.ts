export type CanvasGroup = number;
export type CanvasDirection = 'horizontal' | 'vertical';
export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type DockNode =
  | { kind: 'zone'; id: CanvasGroup }
  | { kind: 'split'; axis: CanvasDirection; ratio: number; first: DockNode; second: DockNode };

export type VisibleDockNode =
  | { kind: 'zone'; id: CanvasGroup }
  | { kind: 'split'; source: Extract<DockNode, { kind: 'split' }>; first: VisibleDockNode; second: VisibleDockNode };

export function zones(node: DockNode): CanvasGroup[] {
  return node.kind === 'zone' ? [node.id] : [...zones(node.first), ...zones(node.second)];
}

export function visibleDockTree(node: DockNode, collapsed: readonly CanvasGroup[]): VisibleDockNode | null {
  if (node.kind === 'zone') return collapsed.includes(node.id) ? null : node;
  const first = visibleDockTree(node.first, collapsed);
  const second = visibleDockTree(node.second, collapsed);
  return first && second ? { kind: 'split', source: node, first, second } : first ?? second;
}

export function zoneEdge(node: DockNode, id: CanvasGroup, edge: DockEdge = 'bottom'): DockEdge {
  if (node.kind === 'zone') return edge;
  if (zones(node.first).includes(id)) {
    return zoneEdge(node.first, id, node.axis === 'horizontal' ? 'left' : 'top');
  }
  return zoneEdge(node.second, id, node.axis === 'horizontal' ? 'right' : 'bottom');
}

export function replaceZone(node: DockNode, id: CanvasGroup, replacement: DockNode | null): DockNode | null {
  if (node.kind === 'zone') return node.id === id ? replacement : node;
  const first = replaceZone(node.first, id, replacement);
  const second = replaceZone(node.second, id, replacement);
  return first && second ? { ...node, first, second } : first ?? second;
}
