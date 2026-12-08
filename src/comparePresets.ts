export type CompareMode='all'|'selected'|'existing';
export type ComparePreset={
 name:string;mode:CompareMode;text:string;providers:{id:string;name:string}[];
 includeBrief:boolean;includeDiff:boolean;task:string;
};

export function readComparePresets(key:string):ComparePreset[]{
 const saved:unknown=JSON.parse(window.localStorage.getItem(key)??'[]');
 if(!Array.isArray(saved))return [];
 return saved.filter((value):value is ComparePreset=>value&&typeof value.name==='string'&&value.name.trim()&&
  ['all','selected','existing'].includes(value.mode)&&typeof value.text==='string'&&typeof value.task==='string'&&
  typeof value.includeBrief==='boolean'&&typeof value.includeDiff==='boolean'&&Array.isArray(value.providers)&&
  value.providers.every((provider:unknown)=>provider&&typeof provider==='object'&&
   'id' in provider&&typeof provider.id==='string'&&'name' in provider&&typeof provider.name==='string'));
}
