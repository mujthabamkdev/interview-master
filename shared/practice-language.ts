/** Practice language is independent of interface language and device readiness. */
export function normalizePracticeLanguage(raw: unknown): string {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) return 'en';
  if (typeof raw !== 'string' || raw.length > 120) throw new Error('Choose a single BCP 47 practice language tag.');
  const value = raw.trim();
  if (/^english$/i.test(value)) return 'en';
  try { return Intl.getCanonicalLocales(value)[0]!; }
  catch { throw new Error('Choose a single BCP 47 practice language tag, such as en or en-GB.'); }
}

export const PRACTICE_LANGUAGE_COVERAGE = {
  uiLanguage: 'English interface; interface language does not select practice language.',
  recognition: 'English Whisper transcription only when the configured engine is ready. Accuracy across accents and real devices is unmeasured.',
  captions: 'English transcripts are editable captions, not verified quotations. Review technical terms before submitting.',
  questions: 'English questions and follow-ups. Other practice languages are not supported.',
  tts: 'English playback requires an available English voice; device readiness is checked separately. Curated Piper voices use US English.',
  evaluation: 'English technical-content feedback only. No language proficiency score or cross-language calibration is claimed.',
  limits: 'Technical terms and code may occur in English answers; their recognition is uncertain. Mixed-language and code-switch recognition and evaluation are unverified. Correct or type an English answer; recognition failures are not knowledge gaps.',
} as const;

export function practiceLanguagePreflight(raw: unknown) {
  let language: string;
  try { language = normalizePracticeLanguage(raw); }
  catch { return { language: typeof raw === 'string' ? raw.trim() : '', supported: false, stages: { recognition: false, captions: false, questions: false, tts: false, evaluation: false }, message: 'Choose a single valid practice language tag. Switch to English and type your answer to continue.', alternative: { language: 'en', mode: 'text' } as const }; }
  const supported = new Intl.Locale(language).language === 'en';
  return {
    language, supported,
    stages: { recognition: supported, captions: supported, questions: supported, tts: supported, evaluation: supported },
    message: supported ? 'English practice is configured. Speech availability is checked separately; accuracy and evaluation calibration are unmeasured.' : `${language} practice is unsupported. Switch to English and type your answer to continue. Typing in this language does not enable evaluation.`,
    alternative: { language: 'en', mode: 'text' } as const,
  };
}

export const PRACTICE_LANGUAGE_PROMPT = 'Practice questions, follow-ups and feedback must be in English. Interface language is separate from practice language. Assess technical content, never accent or language fluency. Technical terms and code in an English answer are not evidence of poor fluency. Mixed-language recognition and evaluation are unverified: do not infer a knowledge gap from unsupported language, code-switching, recognition uncertainty or caption errors; ask for a corrected English transcript or typed English answer and withhold unsupported assessment. Do not claim language proficiency scoring or cross-language calibration.';
