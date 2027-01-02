export type ReviewReply = { sessionId: string; name: string; status: string; text: string };
export type ReviewRun = {
  synopsis: string;
  replies: ReviewReply[];
  packet: string;
  feedbackStatus: string;
};

const key = 'agentrance-ide.reviews';

export function reviewKey(project: string, sessionId: string) {
  return JSON.stringify([project, sessionId]);
}

export function readReviews(): Record<string, ReviewRun> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).flatMap(([id, run]) => {
      if (!run || typeof run.synopsis !== 'string' || typeof run.packet !== 'string' ||
          typeof run.feedbackStatus !== 'string' || !Array.isArray(run.replies) ||
          !run.replies.every((reply: ReviewReply) => reply && typeof reply.sessionId === 'string' &&
            typeof reply.name === 'string' && typeof reply.status === 'string' && typeof reply.text === 'string')) return [];
      if (run.feedbackStatus === 'Sent') return [];
      const interrupted = run.replies.some((reply: ReviewReply) => reply.status === 'Reviewing');
      const replies = run.replies.map((reply: ReviewReply) => reply.status === 'Reviewing'
        ? { ...reply, status: 'Interrupted' } : reply);
      return [[id, { ...run, replies,
        feedbackStatus: run.feedbackStatus === 'Sending' ? 'Delivery unknown · check the coder transcript' : run.feedbackStatus,
        packet: interrupted && !run.packet ? reviewPacket(replies) : run.packet,
      }]];
    }));
  } catch {
    return {};
  }
}

export function writeReviews(reviews: Record<string, ReviewRun>) {
  localStorage.setItem(key, JSON.stringify(reviews));
}

export function reviewPacket(replies: ReviewReply[]) {
  return ['Reviewer feedback:', ...replies.map((reply) =>
    `## ${reply.name} — ${reply.status}\n\n${reply.text || 'No response captured.'}`)].join('\n\n');
}
