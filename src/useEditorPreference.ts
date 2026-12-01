import {createContext,useEffect,useState} from 'react';

export const EditorPreference=createContext('');

export function useEditorPreference(channel:string){
 const key=`agentrance.editor.${channel}`;
 const [editor,setEditor]=useState('');
 useEffect(()=>{
  if(!channel)return;
  try{setEditor(localStorage.getItem(key)??'')}catch{setEditor('')}
 },[channel,key]);
 function choose(value:string){
  const path=value.trim();
  setEditor(path);
  if(channel)try{localStorage.setItem(key,path)}catch{/* Keep the preference for this run. */}
 }
 return {editor,choose};
}
