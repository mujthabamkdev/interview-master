export interface CharacterVoice {
  id: string;
  name: string;
  description: string;
  engine: 'piper' | 'personaplex';
}

export const PIPER_VOICES: CharacterVoice[] = [
  { id: 'lessac', name: 'Lessac', description: 'American English · female', engine: 'piper' },
  { id: 'joe', name: 'Joe', description: 'American English · male', engine: 'piper' },
];

export const PERSONAPLEX_VOICES: CharacterVoice[] = [
  ...['Female voice 1', 'Female voice 2', 'Female voice 3', 'Female voice 4'].map((name, index) => ({ id: `NATF${index}`, name, description: `Natural female voice ${index + 1}`, engine: 'personaplex' as const })),
  ...['Male voice 1', 'Male voice 2', 'Male voice 3', 'Male voice 4'].map((name, index) => ({ id: `NATM${index}`, name, description: `Natural male voice ${index + 1}`, engine: 'personaplex' as const })),
];
