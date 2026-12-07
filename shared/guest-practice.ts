/** Guest practice is deliberately independent of authentication, providers and persistence. */
export const GUEST_ANSWER_LIMIT = 5000;
export const GUEST_EXPERIENCE_LEVELS = ['Student / new graduate', 'Early career (0–2 years)', 'Experienced (3–7 years)', 'Senior (8+ years)'] as const;
export interface GuestDetails { name: string; role: string; experience: string; }
export const GUEST_QUESTIONS = [
  { title: 'Introduce yourself', prompt: 'Tell me about yourself and why you are interested in your target role.', hint: 'Connect your background, a relevant strength and what you want to do next.' },
  { title: 'A project you owned', prompt: 'Walk me through a project you are proud of. What did you personally contribute, and what was the outcome?', hint: 'A work, study, volunteer or personal project is a good example. Explain your own decisions.' },
  { title: 'Solving a difficult problem', prompt: 'Describe a difficult problem you faced. How did you decide what to do, and what did you learn?', hint: 'Describe the situation, your action, the result and what you would change.' },
  { title: 'Working with others', prompt: 'Tell me about a time you worked through a disagreement or helped a team move forward.', hint: 'Explain how you listened, communicated and reached a practical next step.' },
  { title: 'Learning and growth', prompt: 'What skill would you like to develop for your target role, and how would you start improving it?', hint: 'Choose a specific skill and a realistic first step you could take this week.' },
] as const;
export function validGuestDetails(details: GuestDetails): boolean {
  return details.name.trim().length >= 1 && details.name.length <= 80
    && details.role.trim().length >= 2 && details.role.length <= 100
    && (GUEST_EXPERIENCE_LEVELS as readonly string[]).includes(details.experience);
}
export function validGuestAnswer(answer: string): boolean {
  return answer.trim().length > 0 && answer.length <= GUEST_ANSWER_LIMIT;
}
export function guestCoverage(answers: readonly string[]): { answered: number; total: number; percent: number } {
  const total = GUEST_QUESTIONS.length;
  const answered = answers.slice(0, total).filter(validGuestAnswer).length;
  return { answered, total, percent: Math.round(answered / total * 100) };
}

/** Plain text is generated only from guest input and the fixed questions. No profile/name is exported. */
export function guestAnswerExport(answers: readonly string[], draft = '', draftIndex = -1): string {
  return ['Guest practice — Default interview', 'Candidate answers; not assessed by AI.', ...GUEST_QUESTIONS.map((question, index) => {
    const answer = answers[index] ?? '';
    const currentDraft = index === draftIndex && draft.length > 0;
    return `Question ${index + 1}: ${question.title}\n${question.prompt}\nAnswer${currentDraft ? ' (draft, not submitted)' : answer.length ? '' : ' (empty / not answered)'}:\n${currentDraft ? draft : answer}`;
  })].join('\n\n') + '\n';
}
