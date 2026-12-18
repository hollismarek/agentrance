export type ProviderIcon = 'auto'|'copilot'|'codex'|'gemini'|'kiro'|'opencode'|'terminal'|'generic';
export type Provider = {id: string; name: string; executable: string; args: string[]; env: Record<string,string>; pathAdditions?: string[]; cwd: string; icon?:ProviderIcon};
