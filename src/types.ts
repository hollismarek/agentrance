import type {ActivityEvent} from './activity';
import type {PendingApproval} from './approvalState';
export type Provider = {id: string; name: string; executable: string; args: string[]; env: Record<string,string>; cwd: string};
export type SavedSession = {id: string; provider: string; cwd: string; providerId?: string | null; canResume?: boolean; title?:string; updatedAt?:number|null};
export type Session = SavedSession & {items: ActivityEvent[]; approvals?: PendingApproval[]; busy: boolean; replyReady?:boolean; canCorrect?: boolean; correcting?: boolean; compacting?: boolean; live: boolean; resuming?: boolean; resumeError?:string; changingAgent?:boolean; changingModel?:boolean; identity?: unknown};
