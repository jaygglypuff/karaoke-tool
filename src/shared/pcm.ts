/** Small pieces of audio knowledge that the server and the browser version share. */
export interface Pcm { left: Float32Array; right: Float32Array }
/** The sample rate every recording is analyzed at. */
export const RATE = 22050;
export const NOT_AUDIO = 'Please choose an audio file: MP3, WAV, FLAC, M4A, OGG, AAC or AIFF.';
/** A recording may also be a video, of which only the sound is used. */
export const NOT_A_RECORDING = 'Please choose an audio file (MP3, WAV, FLAC, M4A, OGG or AAC) or a video (MP4, MOV or WebM).', NO_SOUND = 'That video has no sound. Choose one with sound, or an audio file.';
export const lengthProblem = (seconds: number): string | null => (seconds < 10 ? 'That recording is shorter than 10 seconds.' : seconds > 480 ? `That recording is ${Math.ceil(seconds / 60)} minutes long. ACE Music accepts up to 8 minutes; please trim it first.` : null);
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export function peaks(ch: { left: Float32Array; right: Float32Array }, points = 1600): number[] {
  const n = ch.left.length, out: number[] = [];
  let max = 0.0001;
  for (let i = 0; i < points; i++) {
    let m = 0;
    for (let j = Math.floor((i * n) / points); j < Math.floor(((i + 1) * n) / points); j++) m = Math.max(m, Math.abs(ch.left[j]), Math.abs(ch.right[j]));
    out.push(m); max = Math.max(max, m);
  }
  return out.map((v) => Math.round((v / max) * 100) / 100);
}

