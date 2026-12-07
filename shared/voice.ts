export type VoiceProviderId = 'piper' | 'browser' | 'deepgram';
export interface SpeechVoice { id: string; name: string; language?: string; description?: string }
export interface SpeechVoiceProvider { id: VoiceProviderId; name: string; ready: boolean; configured?: boolean; message: string; voices: SpeechVoice[] }
export interface SpeechVoicesResponse { providers: SpeechVoiceProvider[] }
