import React, {memo,useMemo} from 'react';
import Markdown,{defaultUrlTransform,type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {Root,RootContent} from 'hast';
import {bareCodeReferences,codeReference} from '../codeReferences';
import type {ProjectFileLocation} from './ProjectFileView';
import {CopyButton} from './CopyButton';
import {ExternalLink} from './ExternalLink';

function markLinkedCode(){
 return (tree:Root)=>{
  function visit(node:Root|RootContent,linked:boolean){
   if(node.type==='element'&&linked&&node.tagName==='code')node.properties.dataInsideLink=true;
   if(node.type==='element'||node.type==='root'){
    const inside=linked||(node.type==='element'&&node.tagName==='a');
    for(const child of node.children)visit(child,inside);
   }
  }
  visit(tree,false);
 };
}

export const AnswerMarkdown = memo(function AnswerMarkdown({text,project,onOpenFile}: {
 text:string;project?:string;onOpenFile?:(location:ProjectFileLocation,project:string)=>void;
}) {
 // A pointer or focus event can rerender the active pane before click fires.
 // Keep the Markdown renderers stable so React preserves the link DOM node.
 const components=useMemo<Components>(()=> {
  function fileLink(location:ProjectFileLocation,children:React.ReactNode){
   return <a className="code-reference" href="#" onClick={event=>{event.preventDefault();if(project)onOpenFile?.(location,project)}}
    title={`Open ${location.path} at line ${location.line}`}>{children}</a>;
  }
  function link(reference:string,children:React.ReactNode){
   const location=project&&onOpenFile?codeReference(reference,project):undefined;
   return location?fileLink(location,children):null;
  }
  // Only response prose is scanned. Fenced snippets remain verbatim and
  // Markdown destinations are handled separately.
  function prose(children:React.ReactNode){
   if(!project||!onOpenFile)return children;
   const root=project;
   return React.Children.map(children,child=>{
    if(typeof child!=='string')return child;
    let end=0;
    const pieces:React.ReactNode[]=[];
    for(const reference of bareCodeReferences(child,root)){
     pieces.push(child.slice(end,reference.start),
      <React.Fragment key={reference.start}>{fileLink(reference.location,reference.label)}</React.Fragment>);
     end=reference.end;
    }
    return pieces.length?[...pieces,child.slice(end)]:child;
   });
  }
  return {
      a: ({children, href}) => (href&&link(href,children)) ||
       (href&&/^https?:\/\//i.test(href)?<ExternalLink href={href}>{children}</ExternalLink>:<span title={href || undefined}>{children}</span>),
      img: ({alt}) => alt ? <span>{alt}</span> : null,
      code: ({children,className,node}) => <code className={className}>{!node?.properties.dataInsideLink&&typeof children==='string'?link(children,children)??children:children}</code>,
      pre: ({children,node}) => {
       // Render the fenced body literally so source references inside a code
       // example cannot become controls.
       const code=node?.children[0];
       if(code?.type!=='element'||code.tagName!=='code')return <pre>{children}</pre>;
       const snippet=code.children.map(child=>child.type==='text'?child.value:'').join('');
       const className=Array.isArray(code.properties.className)?code.properties.className.join(' '):undefined;
       return <div className="answer-code-block"><CopyButton text={snippet.replace(/\n$/,'')} label="Copy code"/>
        <pre><code className={className}>{snippet}</code></pre></div>;
      },
      p: ({children}) => <p>{prose(children)}</p>,
      li: ({children}) => <li>{prose(children)}</li>,
      table: ({children}) => <div className="markdown-table"><table>{children}</table></div>,
  };
 },[project,onOpenFile]);
  return <div className="answer-markdown">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[markLinkedCode]} urlTransform={(url,key)=>
      key==='href'&&project&&onOpenFile&&codeReference(url,project)?url:defaultUrlTransform(url)} components={components}>{text}</Markdown>
  </div>;
});
