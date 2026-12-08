import React from 'react';

export type FileActionIconName='folder'|'refresh'|'back'|'close'|'editor-file'|'editor-folder'|'markdown'|'code'|'find'|'expand'|'collapse'|'terminal'|'note'|'check'|'trash';

export function FileActionIcon({name}:{name:FileActionIconName}){
 const paths:Record<FileActionIconName,React.ReactNode>={
  folder:<path d="M2.5 5.5h5l2 2h8v8.5h-15zM2.5 8h15"/>,
  refresh:<><path d="M16.5 8A6.5 6.5 0 0 0 5 5.5L3.5 7"/><path d="M3.5 3.5V7h3.5M3.5 12a6.5 6.5 0 0 0 11.5 2.5l1.5-1.5M16.5 16.5V13H13"/></>,
  back:<path d="M12.5 4.5 6 10l6.5 5.5M6.5 10H18"/>,
  close:<path d="m5 5 10 10M15 5 5 15"/>,
  'editor-file':<><path d="M4 3.5h7l4 4v4"/><path d="M11 3.5v4h4M4 3.5v13h5"/><path d="m11 14 5-5 2 2-5 5-3 1z"/></>,
  'editor-folder':<><path d="M2.5 5.5h5l2 2h8v8.5h-15z"/><path d="M10 11h6m-2.5-2.5L16 11l-2.5 2.5"/></>,
  markdown:<><path d="M4 2.5h8l4 4v11H4zM12 2.5v4h4"/><path d="M6.5 10h7m-7 3h7"/></>,
  code:<path d="m7 5-5 5 5 5m6-10 5 5-5 5m-1-12-2 14"/>,
  find:<><circle cx="8.5" cy="8.5" r="5.5"/><path d="m12.5 12.5 5 5"/></>,
  expand:<path d="M7.5 3H3v4.5M3 3l5.5 5.5M12.5 17H17v-4.5M17 17l-5.5-5.5"/>,
  terminal:<path d="M2.5 4h15v12h-15zM5.5 7.5 8 10l-2.5 2.5M10.5 12.5H14"/>,
  note:<path d="M4 3h9v5M4 3v14h8M6.5 6h4M6.5 9h3m.5 5 5-5 2 2-5 5-3 1z"/>,
  check:<path d="m4 10 4 4 8-8"/>,
  trash:<path d="M4 6h12M8 6V3.5h4V6M6 6l.8 11h6.4L14 6M9 9v5m2-5v5"/>,
  collapse:<path d="M8.5 3v5.5H3M8.5 8.5 3 3m8.5 14v-5.5H17m-5.5 0L17 17"/>,
 };
 return <svg className="file-action-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
