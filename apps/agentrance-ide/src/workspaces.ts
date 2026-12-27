import { zones, type CanvasGroup, type DockNode } from './canvasLayout';

export type WorkspaceTab = (
  | { kind: 'document'; path: string; preview?: boolean }
  | { kind: 'chat'; sessionId: string; providerId?: string }
  | { kind: 'new-chat'; providerId: string }
  | { kind: 'terminal' }) & { group?: CanvasGroup };

export type WorkspaceLayout = { version: 2; explorerHidden: boolean; explorerRatio: number };
export type Workspace = {
  project: string;
  tabs: WorkspaceTab[];
  selectedIndexes: Record<number, number>;
  focusedGroup: CanvasGroup;
  tree: DockNode;
  collapsedZones: CanvasGroup[];
  layout: WorkspaceLayout;
};

const storageKey = 'agentrance-ide.workspaces';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function workspaceTab(value: unknown): WorkspaceTab | undefined {
  if (!record(value)) return;
  switch (value.kind) {
    case 'document':
      if (typeof value.path === 'string' && value.path) {
        return { kind: 'document', path: value.path, preview: value.preview === true };
      }
      return;
    case 'chat':
      if (typeof value.sessionId === 'string' && value.sessionId) return { kind: 'chat', sessionId: value.sessionId, providerId: typeof value.providerId === 'string' ? value.providerId : undefined };
      return;
    case 'new-chat':
      if (typeof value.providerId === 'string' && value.providerId) return { kind: 'new-chat', providerId: value.providerId };
      return;
    case 'terminal': return { kind: 'terminal' };
  }
}

function readTree(value: unknown, ids = new Set<number>(), depth = 0): DockNode | null {
  if (!record(value) || depth > 32) return null;
  if (value.kind === 'zone') {
    const id = value.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || ids.has(id)) return null;
    ids.add(id);
    return { kind: 'zone', id };
  }
  if (value.kind !== 'split' || (value.axis !== 'horizontal' && value.axis !== 'vertical')) return null;
  const first = readTree(value.first, ids, depth + 1);
  const second = readTree(value.second, ids, depth + 1);
  if (!first || !second) return first ?? second;
  return { kind: 'split', axis: value.axis, ratio: ratio(value.ratio), first, second };
}

function ratio(value: unknown) {
  return typeof value === 'number' && value > 0 && value < 1 ? value : 0.5;
}

export function readWorkspaces(): Workspace[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (!record(saved) || (saved.version !== 1 && saved.version !== 2 && saved.version !== 3) || !Array.isArray(saved.workspaces)) return [];
    const projects = new Map<string, Workspace>();
    for (const value of saved.workspaces) {
      if (!record(value) || typeof value.project !== 'string' || !value.project.trim() ||
          projects.has(value.project) || !Array.isArray(value.tabs)) continue;
      const tabs: WorkspaceTab[] = [];
      const seen = new Map<string, number>();
      const first: DockNode = { kind: 'zone', id: 0 };
      const oldSplit = value.split;
      const tree: DockNode = saved.version === 3 ? readTree(value.tree) ?? first :
        saved.version === 2 && (oldSplit === 'horizontal' || oldSplit === 'vertical')
          ? { kind: 'split' as const, axis: oldSplit, ratio: ratio(value.divider), first, second: { kind: 'zone' as const, id: 1 } }
          : first;
      const ids = zones(tree);
      const savedCollapsed = value.collapsedZones;
      const collapsedZones = Array.isArray(savedCollapsed)
        ? ids.filter((id) => savedCollapsed.includes(id)) : [];
      const focusedGroup = typeof value.focusedGroup === 'number' && ids.includes(value.focusedGroup) ? value.focusedGroup : ids[0];
      const selections: Record<string, unknown> = record(value.selectedIndexes) ? value.selectedIndexes :
        Array.isArray(value.selectedIndexes) ? Object.fromEntries(value.selectedIndexes.entries()) : { 0: value.activeIndex };
      const selectedIndexes: Record<number, number> = {};
      for (const [index, candidate] of value.tabs.entries()) {
        const tab = workspaceTab(candidate);
        if (!tab || !record(candidate)) continue;
        const group = typeof candidate.group === 'number' && ids.includes(candidate.group) ? candidate.group : ids[0];
        tab.group = group;
        const key = tab.kind === 'document' ? `file:${tab.path}` :
          tab.kind === 'chat' ? `chat:${tab.sessionId}` : tab.kind === 'terminal' ? 'terminal' : undefined;
        if (key !== undefined) {
          const duplicate = seen.get(key);
          if (duplicate !== undefined) {
            if (index === selections[group] && tabs[duplicate].group === group) selectedIndexes[group] = duplicate;
            continue;
          }
          seen.set(key, tabs.length);
        }
        if (index === selections[group]) selectedIndexes[group] = tabs.length;
        tabs.push(tab);
      }
      const layout = record(value.layout) && value.layout.version === 2 ? value.layout : {};
      const explorerRatio = layout.explorerRatio;
      projects.set(value.project, {
        project: value.project, tabs, selectedIndexes, focusedGroup, tree, collapsedZones,
        layout: {
          version: 2,
          explorerHidden: layout.explorerHidden === true,
          explorerRatio: typeof explorerRatio === "number" && explorerRatio >= 0.1 && explorerRatio <= 0.9 ? explorerRatio : 0.26,
        },
      });
    }
    return [...projects.values()];
  } catch {
    return [];
  }
}

export function writeWorkspaces(workspaces: Workspace[]) {
  localStorage.setItem(storageKey, JSON.stringify({ version: 3, workspaces }));
}
