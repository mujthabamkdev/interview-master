// Synthetic metadata matching shared/character-voices.ts. No service is contacted.
export const piperVoices = [
  { id: 'lessac', name: 'Lessac', description: 'American English · female', engine: 'piper' },
  { id: 'joe', name: 'Joe', description: 'American English · male', engine: 'piper' },
];
export const nativeVoices = [{ id: 'NATF1', name: 'Female voice 2', description: 'Natural female voice 2', engine: 'personaplex' }];
export function speechReadiness({ ready = true, destination = 'companion', playback = 'piper', native = 'unavailable', ...rest } = {}) {
  const service = state => ({ state, reason: 'Synthetic fixture capability', destination });
  return {
    ready, destination, playback, retention: 'temporary', message: 'Synthetic speech fixture.',
    voices: playback === 'piper' ? piperVoices : [], defaultVoiceId: playback === 'piper' ? 'lessac' : undefined,
    capabilities: {
      native: { ...service(native), voices: nativeVoices, defaultVoiceId: 'NATF1' },
      transcription: service(ready ? 'ready' : 'unavailable'),
      playback: { ...service(ready ? 'ready' : 'unavailable'), engine: playback },
    }, ...rest,
  };
}
