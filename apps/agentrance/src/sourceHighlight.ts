import {common,createLowlight} from 'lowlight';
import {MAX_HIGHLIGHT_LENGTH} from './sourceHighlightLimits';

const highlighter=createLowlight(common);
const languages:Record<string,string>={
 cs:'csharp',csx:'csharp',java:'java',rs:'rust',py:'python',pyw:'python',pyi:'python',
 js:'javascript',mjs:'javascript',cjs:'javascript',jsx:'javascript',
 ts:'typescript',mts:'typescript',cts:'typescript',tsx:'typescript',
 json:'json',xml:'xml',csproj:'xml',config:'xml',props:'xml',targets:'xml',xaml:'xml',
};

export type SourceToken={text:string;className:string};
type HighlightNode=ReturnType<typeof highlighter.highlight>['children'][number];

export function highlightSource(path:string,text:string):SourceToken[][]|null{
 // Bound the work before invoking the synchronous grammar, and cap the
 // number of styled fragments created for dense source.
 if(text.length>MAX_HIGHLIGHT_LENGTH)return null;
 const extension=/\.([^.\\/]+)$/.exec(path)?.[1].toLowerCase();
 const language=extension&&Object.hasOwn(languages,extension)?languages[extension]:undefined;
 if(!language)return null;
 const lines:SourceToken[][]=[[]];
 let tokenCount=0;
 function append(nodes:HighlightNode[],classes:string[]):boolean{
  for(const node of nodes){
   if(node.type==='element'){
    const names=node.properties.className;
    if(!append(node.children,Array.isArray(names)?[...classes,...names.filter(name=>typeof name==='string')]:classes))return false;
   }else if(node.type==='text'){
    const chunks=node.value.split('\n');
    for(let index=0;index<chunks.length;index++){
     if(index>0)lines.push([]);
     const text=chunks[index];
     if(!text)continue;
     if(++tokenCount>12000)return false;
     lines.at(-1)!.push({text,className:classes.join(' ')});
    }
   }
  }
  return true;
 }
 return append(highlighter.highlight(language,text.replace(/\r\n/g,'\n')).children,[])?lines:null;
}
