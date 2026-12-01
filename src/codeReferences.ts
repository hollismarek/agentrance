import type {ProjectFileLocation} from './components/ProjectFileView';

export function codeReference(reference:string,project:string):ProjectFileLocation|undefined{
 let value=reference;
 try{value=decodeURIComponent(value)}catch{return}
 if(value.startsWith('file:///')){
  value=value.slice('file://'.length);
  if(/^\/[a-z]:\//i.test(value))value=value.slice(1);
 }
 const match=/^(.+?)(?::(\d+)(?::\d+)?(?:[-–—]\d+(?::\d+)?)?|#L(\d+)(?:C\d+)?(?:[-–—]L?\d+(?:C\d+)?)?)$/i.exec(value);
 if(!match)return;
 let path=match[1].replaceAll('\\','/');
 const root=project.replaceAll('\\','/').replace(/\/+$/,'');
 if(/^(\/|[a-z]:)/i.test(path)){
  const windows=/^[a-z]:|^\/\//i.test(root);
  if(!(windows?path.toLowerCase():path).startsWith((windows?root.toLowerCase():root)+'/'))return;
  path=path.slice(root.length+1);
 }
 path=path.replace(/^\.\//,'');
 const line=Number(match[2]??match[3]);
 if(!root&&project!=='/'||!Number.isSafeInteger(line)||line<1||
    /[\x00-\x1f:?*<>|]/.test(path)||path.split('/').some(part=>!part||part==='..'||part==='.')||
    !/[^/]+\.[^/.]+$|(?:^|\/)(?:Dockerfile|Makefile|Gemfile|Rakefile|Justfile)$/i.test(path))return;
 return {path,line};
}

// Bare references require a recognizable file name and a line suffix. Markdown
// link destinations and inline code can also include paths containing spaces.
const bareCodeReference=/(?:[a-z]:[\\/]|\.\.?[\\/]|[\\/])?(?:[\w.@+-]+[\\/])*[\w.@+-]+\.[\w+-]+(?::\d+(?::\d+)?(?:[-–—]\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:[-–—]L?\d+(?:C\d+)?)?)(?![\w/:#–—-])/gi;

// A bare token immediately after an absolute path fragment may be the
// rest of a spaced path. Reject the suffix unless the full path is known.
const absolutePrefix=/(?:^|[\s(])(?:[a-zA-Z]:\/|\/)[^\s,;()[\]]+(?:[ \t]+[A-Z][^\s,;()[\].]*)*[ \t]+$/;

export function* bareCodeReferences(text:string,project:string){
 const normalized=text.replaceAll('\\','/');
 const root=project.replaceAll('\\','/').replace(/\/+$/,'');
 const escaped=root.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const windows=/^[a-z]:|^\/\//i.test(root);
 const projectPath=root?new RegExp(escaped+String.raw`/[^\r\n,:;<>()[\]"']+?(?::\d+(?::\d+)?(?:[-–—]\d+(?::\d+)?)?|#L\d+(?:C\d+)?(?:[-–—]L?\d+(?:C\d+)?)?)(?![\w/:#–—-])`,windows?'gi':'g'):null;
 const candidates=[...(projectPath?normalized.matchAll(projectPath):[]),...normalized.matchAll(bareCodeReference)]
  .sort((a,b)=>a.index-b.index||b[0].length-a[0].length);
 let scannedEnd=0;
 for(const match of candidates){
  const start=match.index,end=start+match[0].length;
  if(start<scannedEnd||(start>0&&/[\w/\\:%.-]/.test(text[start-1])))continue;
  const ambiguous=!match[0].startsWith('/')&&!/^[a-z]:/i.test(match[0])&&
   absolutePrefix.test(normalized.slice(scannedEnd,start));
  scannedEnd=end;
  if(ambiguous)continue;
  const label=text.slice(start,end);
  const location=codeReference(label,project);
  if(location)yield {start,end,label,location};
 }
}
