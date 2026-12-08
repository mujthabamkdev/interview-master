import type { CharacterVoice } from './character-voices.js';
export const LIVE_VOICE_PROTOCOL = 'interview-voice';
export const LIVE_VOICE_CONNECT_TIMEOUT_MS = 120_000;
export const LIVE_VOICE_SAMPLE_RATE = 24_000;
export const LIVE_VOICE_FRAME_MS = 80;
export const LIVE_VOICE_FRAME_BYTES = LIVE_VOICE_SAMPLE_RATE * LIVE_VOICE_FRAME_MS / 1000 * 2;
export const LIVE_VOICE_INPUT_BYTES = LIVE_VOICE_FRAME_BYTES + 1;
/** Browser transport adds a replay sequence; the local worker still receives PCM + flag. */
export const LIVE_VOICE_WIRE_BYTES = LIVE_VOICE_INPUT_BYTES + 4;
export const LIVE_VOICE_RECONNECT_MS = 10_000;
export const LIVE_VOICE_PENDING_FRAMES = 25;
export const LIVE_VOICE_MAX_SECONDS = 120 * 60;

export const NATIVE_CANDIDATE_PAUSE_MS = [1440, 3000, 6000] as const;
export type NativeCandidatePauseMs = typeof NATIVE_CANDIDATE_PAUSE_MS[number];
export const DEFAULT_NATIVE_CANDIDATE_PAUSE_MS: NativeCandidatePauseMs = 1440;

export type LiveVoiceStatus = 'warming' | 'ready' | 'unavailable';

/** Service readiness never implies that browser permission or hardware was checked. */
export type VoiceCapabilityState = 'unsupported' | 'assets_missing' | 'warming' | 'busy' | 'ready' | 'unavailable';
export interface VoiceServiceCapability {
  voices?: CharacterVoice[];
  defaultVoiceId?: string;
  state: VoiceCapabilityState;
  reason: string;
  languages: string[];
  destination: 'companion' | 'hosted' | 'browser';
}
export interface VoiceCapabilities {
  version: 'voice-capabilities-v1';
  native: VoiceServiceCapability;
  transcription: VoiceServiceCapability;
  playback: VoiceServiceCapability & { engine: 'piper' | 'browser' };
}

export type LiveVoicePhase = 'listening' | 'thinking' | 'speaking' | 'holding';
export type LiveVoiceControl = 'hold' | 'resume' | 'interrupt';
export interface LiveVoiceIdentity {
  callId: string;
  eventId: string;
  sequence: number;
  turnId: string;
  speakerId: 'candidate' | 'interviewer';
}
/** Caption timing describes the source frame; visibility begins only on playback. */
export interface LiveVoicePlaybackCaption {
  text: string;
  utteranceStartMs: number;
  sourceStartMs: number;
  sourceEndMs: number;
}
/** Immediately followed on the socket by exactly one PCM frame, even without a caption. */
export interface LiveVoicePlaybackFrame extends LiveVoiceIdentity {
  type: 'playback-frame';
  frameSequence: number;
  caption?: LiveVoicePlaybackCaption;
}
export type LiveVoiceEvent =
  | LiveVoicePlaybackFrame
  | { type: 'ready'; callId: string; nextFrameSequence: number; resumed: boolean }
  | { type: 'ack'; nextFrameSequence: number }
  | (LiveVoiceIdentity & (
    | { type: 'candidate-activity'; speaking: boolean }
    | { type: 'caption'; text: string; startMs: number; endMs: number; snapshot?: boolean; utteranceStartMs?: number }
    | { type: 'candidate-caption'; text: string; final: boolean; startMs: number; endMs: number }
    | { type: 'state'; phase: LiveVoicePhase }
    | { type: 'interrupted' }
  ))
  | { type: 'error'; message: string; terminal?: true };
