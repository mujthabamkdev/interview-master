interface DeviceVoice { name: string; lang: string; localService: boolean; voiceURI?: string; }

export function deviceVoiceId(voice: DeviceVoice): string { return voice.voiceURI || `${voice.lang}:${voice.name}`; }

/** Basic and novelty voices are never eligible, even when selected or marked as default. */
export function naturalInterviewerVoices<T extends DeviceVoice>(voices: readonly T[]): T[] {
  return voices.filter(voice => voice.localService && /^en(?:[-_]|$)/i.test(voice.lang)
    && /\b(natural|enhanced|premium|neural)\b/i.test(voice.name)
    && !/compact|basic|robot|espeak|eloquence|novelty|whisper|trinoids|zarvox|bubbles|bells|bad news|good news|boing|hysterical|wobble|bahh|cellos|jester|organ/i.test(voice.name))
    .sort((a, b) => a.name.localeCompare(b.name) || deviceVoiceId(a).localeCompare(deviceVoiceId(b)));
}

export function selectInterviewerVoice<T extends DeviceVoice>(voices: readonly T[], preferredVoiceURI?: string): T | undefined {
  const natural = naturalInterviewerVoices(voices);
  if (preferredVoiceURI) return natural.find(voice => deviceVoiceId(voice) === preferredVoiceURI);
  return natural.find(voice => /^en[-_]us$/i.test(voice.lang)) || natural[0];
}
