import { zones, type CanvasGroup, type DockNode } from './canvasLayout';

export type ChatRole = 'coder' | 'reviewer';
export type ChatBriefs = Partial<Record<ChatRole, string>>;
export type ChatRoleSettings = { role?: ChatRole; briefs: ChatBriefs; customName?: string };

export function chatTitle(providerName: string, role?: ChatRole, customName?: string) {
  const roleLabel = role === 'coder' ? ' Coder' : role === 'reviewer' ? ' Reviewer' : '';
  return customName?.trim() || providerName + roleLabel;
}

export const defaultRoleBriefs = {
  coder: 'You are acting as a coder for this project. Implement the changes I request and ask before expanding scope. Follow the IDE’s permission prompts. Summarize what changed and how you verified it.',
  reviewer: 'You are acting as a reviewer for this project. Review the proposed changes without editing files. Report findings with severity, evidence, and the scenario that triggers each issue.',
} satisfies Record<ChatRole, string>;

export type WorkspaceTab = (
  | { kind: 'document'; path: string; preview?: boolean }
  | { kind: 'chat'; sessionId: string; providerId?: string; role?: ChatRole; briefs?: ChatBriefs; customName?: string }
  | { kind: 'new-chat'; providerId: string; role?: ChatRole; briefs?: ChatBriefs; customName?: string }
  | { kind: 'terminal' }) & { group?: CanvasGroup };

export type WorkspaceLayout = { version: 2; explorerHidden: boolean; explorerRatio: number };
export type Workspace = {
  project: string;
  chatRoles?: Record<string, ChatRoleSettings>;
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

function readChatRole(value: Record<string, unknown>): ChatRoleSettings {
  const role = value.role === 'coder' || value.role === 'reviewer' ? value.role : undefined;
  const briefs: ChatBriefs = {};
  if (record(value.briefs)) {
    for (const key of ['coder', 'reviewer'] as const) {
      const brief = value.briefs[key];
      if (typeof brief === 'string') briefs[key] = brief;
    }
  }
  if (role && briefs[role] === undefined && typeof value.roleBrief === 'string') briefs[role] = value.roleBrief;
  const customName = typeof value.customName === 'string' ? value.customName.trim() || undefined : undefined;
  return { role, briefs, customName };
}

function workspaceTab(value: unknown): WorkspaceTab | undefined {
  if (!record(value)) return;
  const settings = readChatRole(value);
  switch (value.kind) {
    case 'document':
      if (typeof value.path === 'string' && value.path) {
        return { kind: 'document', path: value.path, preview: value.preview === true };
      }
      return;
    case 'chat':
      if (typeof value.sessionId === 'string' && value.sessionId) return { kind: 'chat', sessionId: value.sessionId, ...settings, providerId: typeof value.providerId === 'string' ? value.providerId : undefined };
      return;
    case 'new-chat':
      if (typeof value.providerId === 'string' && value.providerId) return { kind: 'new-chat', providerId: value.providerId, ...settings };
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
        chatRoles: record(value.chatRoles) ? Object.fromEntries(Object.entries(value.chatRoles)
          .flatMap(([id, settings]) => record(settings) ? [[id, readChatRole(settings)]] : [])) : {},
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
