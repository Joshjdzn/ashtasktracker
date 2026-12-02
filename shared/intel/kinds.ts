// The names the suggestions system and proposals share with shared/ops.ts
// (kept apart so the op schema doesn't import the rules themselves).

/** Every kind of suggestion the rules make (shared/intel/detect.ts). */
export const SUGGESTION_KINDS = [
  'commitment_overdue', 'no_response', 'schedule_follow_up', 'project_stalled', 'deadline_capacity', 'project_capacity',
  'prep_unfinished', 'routine_missed', 'area_neglected', 'duplicate', 'bottleneck', 'overloaded_day', 'large_task',
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

/** What you can say about a suggestion: useful, not useful, wrong, or already handled. */
export const SUGGESTION_FEEDBACK = ['useful', 'not_useful', 'wrong', 'handled'] as const;
export type SuggestionFeedback = (typeof SUGGESTION_FEEDBACK)[number];
export const FEEDBACK_LABEL: Record<SuggestionFeedback, string> = { useful: 'Useful', not_useful: 'Not useful', wrong: 'Wrong', handled: 'Already handled' };

/** Where an approved proposal came from. */
export const PROPOSAL_SOURCES = ['suggestion', 'capture', 'schedule', 'assistant'] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

/** What you decided about a suggestion (the suggestion itself is never stored: the rules make it again). */
export interface SuggestionState {
  key: string;
  kind: SuggestionKind;
  /** the facts when you decided */
  fingerprint: string;
  state: 'open' | 'dismissed' | 'snoozed' | 'accepted';
  /** snoozed until this day (it's back on it) */
  until: string | null;
  feedback: SuggestionFeedback | null;
  note: string;
  updatedAt: string;
}

/** A suggestion as a decision about it names it (kind, subjects, facts): what suggestion.act and proposal.apply carry. */
export const refOf = (s: { kind: SuggestionKind; subjects: string[]; fingerprint: string }) => ({ kind: s.kind, subjects: s.subjects, fingerprint: s.fingerprint });
