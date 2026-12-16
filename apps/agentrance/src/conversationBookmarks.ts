import {invoke} from '@tauri-apps/api/core';

export const bookmarkKeyPrefix='agentrance.conversationBookmarks.';

export function readBookmarks(key:string):Map<string,string>{
 try{
  const saved:unknown=JSON.parse(window.localStorage.getItem(key)??'null');
  if(saved&&typeof saved==='object'&&!Array.isArray(saved)){
   return new Map(Object.entries(saved).filter(([,note])=>typeof note==='string'));
  }
 }catch{/* The conversation can still be read. */}
 return new Map();
}

export async function migrateBookmarksForBackup(){
 let keys:string[];
 try{
  const storage=window.localStorage;
  keys=Array.from({length:storage.length},(_,index)=>storage.key(index))
   .filter((key):key is string=>!!key?.startsWith(bookmarkKeyPrefix));
 }catch{return}
 if(!keys.length)return;
 const legacy=Object.fromEntries(keys.map(key=>[key.slice(bookmarkKeyPrefix.length),Object.fromEntries(readBookmarks(key))]));
 await invoke('migrate_conversation_bookmarks',{legacy});
 for(const key of keys)try{window.localStorage.removeItem(key)}catch{/* Already saved in the database. */}
}
