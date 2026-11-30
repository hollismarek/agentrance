import {reduceActivity,type ActivityEvent,type Operation} from './activity';
import type {Session} from './types';

export type PendingApproval = Operation['approvals'][number];
const empty:PendingApproval[]=[];
export const approvalEventKinds = new Set(['permission','permission_resolved','done','disconnected','session_closed','connection_started']);

export function pendingApprovals(events:ActivityEvent[],live:boolean):PendingApproval[]{
 if(!live)return empty;
 return reduceActivity(events.filter(event=>approvalEventKinds.has(event?.kind))).flatMap(op=>op.approvals.filter(a=>!a.expired&&!a.decision));
}

export function sessionApprovals(session:Session):PendingApproval[]{
 return session.live?(session.approvals??pendingApprovals(session.items,true)):empty;
}
