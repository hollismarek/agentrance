import type {Provider,ProviderIcon} from './types.ts';

export const providerIconOptions:{value:ProviderIcon;label:string}[]=[
  {value:'auto',label:'Automatic'},
  {value:'copilot',label:'Copilot'},
  {value:'codex',label:'Codex'},
  {value:'gemini',label:'Gemini'},
  {value:'kiro',label:'Kiro'},
  {value:'opencode',label:'OpenCode'},
  {value:'terminal',label:'Terminal'},
  {value:'generic',label:'Initials'}
];

export function resolveProviderIcon(provider:Pick<Provider,'icon'|'id'|'name'|'executable'>):Exclude<ProviderIcon,'auto'>{
  if(provider.icon&&provider.icon!=='auto')return provider.icon;
  const identity=`${provider.id} ${provider.name} ${provider.executable}`.toLowerCase();
  for(const name of ['copilot','codex','gemini','kiro','opencode'] as const){
    if(identity.includes(name))return name;
  }
  return 'generic';
}

export function providerInitials(name:string):string{
  const words=name.trim().split(/\s+/).filter(Boolean);
  if(words.length>1)return words.slice(0,2).map(word=>word[0]).join('').toUpperCase();
  return words[0]?.slice(0,2).toUpperCase()||'?';
}
