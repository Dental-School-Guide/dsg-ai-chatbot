/**
 * Progress lines shown while Eden works on an answer. Only sent to chats opened
 * from the mentorship dashboard; the public chat never gets them.
 */
const TOOL_PROGRESS: Record<string, string> = {
  read_student_document: 'Reading the documents…',
  get_student_essays: 'Reading the essays…',
  search_dental_schools: 'Checking the school stats…',
  find_school_website: 'Finding the school website…',
  get_predental_events: 'Checking upcoming events…',
  read_dashboard_resource: 'Reading a resource…',
};

export const START_PROGRESS = 'Looking at your question…';
export const ANSWER_PROGRESS = 'Putting the answer together…';

export function toolProgress(toolName: string): string | null {
  return TOOL_PROGRESS[toolName] ?? null;
}

/** Why an answer stopped early. */
export type ChatFailure = 'timeout' | 'empty' | 'failed';

export function failureMessage(reason: ChatFailure, hasPartialAnswer: boolean): string {
  if (hasPartialAnswer) return 'My answer was cut off here. Ask me to continue and I’ll pick it up.';
  if (reason === 'timeout') {
    return 'That question took too long, so I had to stop. Try splitting it up. For example, ask me to read the transcript first, then ask about schools.';
  }
  if (reason === 'empty') return 'I looked things up but didn’t finish an answer. Try asking for one part at a time.';
  return 'Something interrupted my answer. Please try again. If it keeps happening, try a shorter question.';
}
