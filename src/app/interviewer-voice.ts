/** Device voice metadata has no gender field. Prefer known female voices for the default;
 * explicit installed local English selections always take precedence. */
interface DeviceVoice { name: string; lang: string; localService: boolean; voiceURI?: string; }
export function selectInterviewerVoice<T extends DeviceVoice>(voices: readonly T[], preferredVoiceURI?: string): T | undefined {
  const local = voices.filter(voice => voice.localService && /^en(?:[-_]|$)/i.test(voice.lang));
  const selected = preferredVoiceURI && local.find(voice => voice.voiceURI === preferredVoiceURI);
  if (selected) return selected;
  const score = (voice: T) => {
    const us = /^en[-_]us$/i.test(voice.lang);
    const female = /\b(samantha|ava|allison|susan|victoria|zira|aria|jenny|joanna|salli|female)\b/i.test(voice.name);
    return (us && female ? 100 : us ? 50 : 0)
      + (/natural|enhanced|premium|neural/i.test(voice.name) ? 8 : 0)
      - (/compact|basic|robot|espeak|eloquence/i.test(voice.name) ? 5 : 0);
  };
  return local.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name) || (a.voiceURI || '').localeCompare(b.voiceURI || ''))[0];
}
