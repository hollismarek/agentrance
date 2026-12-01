import React from 'react';
import type {Compaction} from '../conversation';
import {formatContext} from '../contextUsage';
import {AnswerMarkdown} from './AnswerMarkdown';
import {ProviderError} from './ProviderError';

const statusLabels:Record<string,string>={
 in_progress:'Compacting context…',completed:'Context compacted',
 cancelled:'Context compaction stopped',failed:'Context compaction failed',
};

export function CompactionEntry({entry}:{entry:Compaction}){
 const label=Object.hasOwn(statusLabels,entry.status)?statusLabels[entry.status]:'Context compaction';
 return <div className="compaction-entry">
  <strong>{label}</strong>
  {entry.before&&entry.after&&<small>Reported context before and after · {formatContext(entry.before)} → {formatContext(entry.after)}</small>}
  {entry.error&&<ProviderError text={entry.error}/>}
  {entry.summary&&<details><summary>Retained summary</summary><AnswerMarkdown text={entry.summary}/></details>}
 </div>;
}
