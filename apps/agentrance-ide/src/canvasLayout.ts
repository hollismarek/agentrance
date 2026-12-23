export type CanvasGroup = number;
export type CanvasDirection = 'horizontal' | 'vertical';
export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type DockNode =
  | { kind: 'zone'; id: CanvasGroup }
  | { kind: 'split'; axis: CanvasDirection; ratio: number; first: DockNode; second: DockNode };

export function zones(node: DockNode): CanvasGroup[] {
  return node.kind === 'zone' ? [node.id] : [...zones(node.first), ...zones(node.second)];
}

export function replaceZone(node: DockNode, id: CanvasGroup, replacement: DockNode | null): DockNode | null {
  if (node.kind === 'zone') return node.id === id ? replacement : node;
  const first = replaceZone(node.first, id, replacement);
  const second = replaceZone(node.second, id, replacement);
  return first && second ? { ...node, first, second } : first ?? second;
}
