import type { Fitting } from './quality.ts';

export interface Word { text: string; start: number; end: number }
export type TimingOrigin = 'provided' | 'melody' | 'estimated' | 'manual' | 'voice';
export interface Line {
  id: string;
  text: string;
  section?: string;
  start: number | null;
  end: number | null;
  words: Word[];
  /** The name of a part without singing, such as "Interlude": shown, but not sung. */
  cue?: boolean;
  origin: TimingOrigin;
  confidence: number;
}
export interface Section { start: number; end: number; label: string; energy: number }
export interface Report {
  durationSec: number;
  tempo: number; tempoConfidence: number; feel: string;
  key: string; keyConfidence: number;
  chords: { start: number; end: number; chord: string }[];
  progression: string[];
  sections: Section[];
  energy: number[];
  dynamicRange: number;
  loudness: number | null;
  brightness: number; percussiveness: number;
  mood: string[];
  arc: string;
  vocalShare: number;
  detail?: { description?: string | null; structureFromAce?: boolean };
}
export interface QcCheck { id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'unknown'; detail: string }
export interface Qc { verdict: 'pass' | 'warn' | 'fail'; checks: QcCheck[]; loudness?: number; truePeak?: number; duration?: number; /** Only of music that was made again from the recording. */ fit?: Fitting }

export const STATUSES = ['waiting', 'researching', 'awaiting_confirmation', 'awaiting_source', 'analyzing', 'awaiting_arrangement', 'awaiting_cover', 'awaiting_instrumental', 'generating', 'awaiting_review',
  'awaiting_lyrics', 'synchronizing', 'ready_to_render', 'rendering', 'completed', 'failed', 'paused', 'cancelled'] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = {
  waiting: 'Waiting', researching: 'Researching', awaiting_confirmation: 'Confirm version', awaiting_source: 'Needs source', analyzing: 'Analyzing',
  awaiting_arrangement: 'Review arrangement', awaiting_cover: 'Ready for Claude', awaiting_instrumental: 'Ready for ACE Music', generating: 'Generating', awaiting_review: 'Listen and approve', awaiting_lyrics: 'Needs lyrics',
  synchronizing: 'Synchronizing', ready_to_render: 'Ready to render', rendering: 'Rendering video', completed: 'Completed', failed: 'Failed', paused: 'Paused', cancelled: 'Cancelled',
};
/** How far through production each status is, 0 to 1. */
export const STATUS_PROGRESS: Record<Status, number> = {
  waiting: 0.02, researching: 0.05, awaiting_confirmation: 0.1, awaiting_source: 0.15, analyzing: 0.25, awaiting_arrangement: 0.35, awaiting_cover: 0.4, awaiting_instrumental: 0.4, generating: 0.45, awaiting_review: 0.6,
  awaiting_lyrics: 0.65, synchronizing: 0.72, ready_to_render: 0.8, rendering: 0.88, completed: 1, failed: 0, paused: 0, cancelled: 0,
};
export const NEEDS_YOU: Status[] = ['awaiting_confirmation', 'awaiting_source', 'awaiting_arrangement', 'awaiting_cover', 'awaiting_instrumental', 'awaiting_review', 'awaiting_lyrics', 'ready_to_render', 'failed'];

export const RIGHTS_BASIS = {
  owner: 'I own the recording and the composition',
  licensed: 'I hold licences that cover this use',
  permission: 'I have written permission from the rights holders',
  public_domain: 'The composition and the recording are in the public domain',
  open_licence: 'It is under an open licence that allows derivative works',
} as const;
export type RightsBasis = keyof typeof RIGHTS_BASIS;

/** ACE Music list prices in USD, from acemusic.ai/api-docs/pricing (read 2027-01-01). */
export const ACE_PRICES = { song_cover: 0.3, score_transcribe: 0.1, song_describe: 0.5, upload: 0.01 } as const;
