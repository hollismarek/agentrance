export type WorkspaceTab =
  | { kind: 'document'; path: string; preview?: boolean }
  | { kind: 'chat'; sessionId: string }
  | { kind: 'new-chat'; providerId: string }
  | { kind: 'terminal' };

export type WorkspaceLayout = { version: 2; explorerHidden: boolean; explorerRatio: number };
export type Workspace = {
  project: string;
  tabs: WorkspaceTab[];
  activeIndex: number;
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
      if (typeof value.sessionId === 'string' && value.sessionId) return { kind: 'chat', sessionId: value.sessionId };
      return;
    case 'new-chat':
      if (typeof value.providerId === 'string' && value.providerId) return { kind: 'new-chat', providerId: value.providerId };
      return;
    case 'terminal': return { kind: 'terminal' };
  }
}

export function readWorkspaces(): Workspace[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (!record(saved) || saved.version !== 1 || !Array.isArray(saved.workspaces)) return [];
    const projects = new Map<string, Workspace>();
    for (const value of saved.workspaces) {
      if (!record(value) || typeof value.project !== 'string' || !value.project.trim() ||
          projects.has(value.project) || !Array.isArray(value.tabs)) continue;
      const tabs: WorkspaceTab[] = [];
      const seen = new Map<string, number>();
      let activeIndex = -1;
      for (const [index, candidate] of value.tabs.entries()) {
        const tab = workspaceTab(candidate);
        if (!tab) continue;
        const key = tab.kind === 'document' ? `file:${tab.path}` :
          tab.kind === 'chat' ? `chat:${tab.sessionId}` : tab.kind === 'terminal' ? 'terminal' : undefined;
        if (key !== undefined) {
          const duplicate = seen.get(key);
          if (duplicate !== undefined) {
            if (index === value.activeIndex) activeIndex = duplicate;
            continue;
          }
          seen.set(key, tabs.length);
        }
        if (index === value.activeIndex) activeIndex = tabs.length;
        tabs.push(tab);
      }
      const layout = record(value.layout) && value.layout.version === 2 ? value.layout : {};
      const ratio = layout.explorerRatio;
      projects.set(value.project, {
        project: value.project, tabs, activeIndex,
        layout: {
          version: 2,
          explorerHidden: layout.explorerHidden === true,
          explorerRatio: typeof ratio === 'number' && ratio >= 0.1 && ratio <= 0.9 ? ratio : 0.26,
        },
      });
    }
    return [...projects.values()];
  } catch {
    return [];
  }
}

export function writeWorkspaces(workspaces: Workspace[]) {
  localStorage.setItem(storageKey, JSON.stringify({ version: 1, workspaces }));
}
