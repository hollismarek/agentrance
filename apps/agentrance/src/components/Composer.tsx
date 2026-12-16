import React from 'react';
import {AttachmentPicker,type AttachmentPickerHandle} from './AttachmentPicker';
import {matchingSlashCommands,sessionSlashCommands,type SlashCommand} from '../slashCommands';
import type {ActivityEvent} from '../activity';
import type {Attachment} from '../attachments';
export function Composer({text,onText,onSend,canSend,label='Message',sendLabel='Send',sendOnEnter=true,attachments=[],onAttachments,onAttachmentBusy,secondaryAction,commandEvents}: {
  commandEvents?:ActivityEvent[];
  secondaryAction?:React.ReactNode;
  onAttachmentBusy?:(busy:boolean)=>void;attachments?:Attachment[];onAttachments?:(files:Attachment[])=>void;
  text:string;onText:(text:string)=>void;onSend:()=>void;canSend:boolean;label?:string;sendLabel?:string;sendOnEnter?:boolean;
}) {
  const picker=React.useRef<AttachmentPickerHandle>(null);
  const listId=React.useId();
  const activeOption=React.useRef<HTMLLIElement>(null);
  const [focused,setFocused]=React.useState(false);
  const [dismissed,setDismissed]=React.useState<string|null>(null);
  const [selected,setSelected]=React.useState(0);
  const slashCommands=React.useMemo(()=>commandEvents?sessionSlashCommands(commandEvents):[],[commandEvents]);
  const matches=focused&&dismissed!==text?matchingSlashCommands(slashCommands,text):[];
  const current=Math.min(selected,matches.length-1);
  const showCommands=current>=0;
  React.useEffect(()=>activeOption.current?.scrollIntoView?.({block:'nearest'}),[current]);
  function insert(command:SlashCommand){
    const value='/'+command.name+(command.hint?' ':'');
    setDismissed(value);
    setSelected(0);
    onText(value);
  }
  return <footer>
    <textarea rows={3} spellCheck={true} autoCorrect="off" ref={element=>{
      if(!element)return;
      // Recalculate after controlled text changes and when the pane width changes.
      const fit=()=>{element.style.height='0px';element.style.height=`${element.scrollHeight+element.offsetHeight-element.clientHeight}px`};
      fit();
      let width=element.getBoundingClientRect().width;
      const observer=new ResizeObserver(()=>{
        const nextWidth=element.getBoundingClientRect().width;
        if(nextWidth!==width){width=nextWidth;fit()}
      });
      observer.observe(element);
      return ()=>observer.disconnect();
    }} aria-label={label} aria-autocomplete={slashCommands.length?'list':undefined}
      aria-controls={showCommands?listId:undefined} aria-activedescendant={showCommands?listId+'-'+current:undefined}
      onFocus={()=>{setFocused(true);setSelected(0)}} onBlur={()=>setFocused(false)} title="Enter to send · Shift+Enter for a new line" placeholder="Ask a question about your project…" value={text} onChange={e=>{setDismissed(null);setSelected(0);onText(e.target.value)}}
      onPaste={onAttachments ? e=>{
        const images=Array.from(e.clipboardData.files).filter(file=>file.type.startsWith('image/'));
        if(!images.length){
          for(const item of Array.from(e.clipboardData.items??[])){
            if(item.kind!=='file'||!item.type.startsWith('image/'))continue;
            const image=item.getAsFile();
            if(image)images.push(image);
          }
        }
        if(!images.length||!picker.current)return;
        // Let the textarea handle plain text, including its selection and undo history.
        if(!e.clipboardData.getData?.('text/plain'))e.preventDefault();
        void picker.current.addClipboardImages(images);
      } : undefined}
      onKeyDown={e=>{
        if(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
        if((e.key==='PageDown'||e.key==='PageUp')&&!e.shiftKey&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
          // WebKit can page the surrounding workspace from a focused textarea.
          e.preventDefault();
          const prompt=e.currentTarget;
          const offset=prompt.scrollTop+(e.key==='PageDown'?1:-1)*prompt.clientHeight;
          prompt.scrollTop=Math.max(0,Math.min(offset,prompt.scrollHeight-prompt.clientHeight));
          return;
        }
        if(showCommands){
          if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setDismissed(text);return}
          if(e.key==='ArrowDown'||e.key==='ArrowUp'){
            e.preventDefault();
            setSelected((current+(e.key==='ArrowDown'?1:-1)+matches.length)%matches.length);
            return;
          }
          if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(!e.repeat)insert(matches[current]);return}
        }
        if(!sendOnEnter||e.key!=='Enter'||e.shiftKey)return;
        e.preventDefault();
        if(canSend&&!e.repeat)onSend();
      }}/>
    {showCommands&&<ul className="slash-command-list" role="listbox" aria-label="Provider slash commands" id={listId}>
      {matches.map((command,index)=><li key={command.name} id={listId+'-'+index} role="option" aria-selected={index===current}
        ref={index===current?activeOption:undefined} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(command)}>
        <strong>/{command.name}</strong>{command.hint&&<span className="muted"> {command.hint}</span>}
        {command.description&&<small>{command.description}</small>}
      </li>)}
    </ul>}
    <div className="composer-actions">
      {onAttachments&&<AttachmentPicker ref={picker} onBusy={onAttachmentBusy} files={attachments} onFiles={onAttachments}/>}
      {secondaryAction}
      <button className="primary" disabled={!canSend} onClick={onSend}>{sendLabel}</button>
    </div>
  </footer>;
}
