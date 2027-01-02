/** Takes the sound out of a video. Nothing is decoded: its packets move into a sound file of their own, so the size of the video hardly matters. */
import { Final } from './final.ts';
import { lengthProblem, NO_SOUND, NOT_A_RECORDING } from './pcm.ts';

/** Nothing if the file is a sound file already. What kind of sound file comes out depends on what is in the video. */
export async function unwrap(m: typeof import('mediabunny'), file: Blob): Promise<Blob | null> {
  const input = new m.Input({ source: new m.BlobSource(file), formats: m.ALL_FORMATS });
  try {
    const f = await input.getFormat().catch(() => { throw new Final(NOT_A_RECORDING); }); if (f !== m.WEBM && f !== m.MATROSKA && !(await input.getPrimaryVideoTrack())) return null;
    const a = await input.getPrimaryAudioTrack(), codec = a?.codec, config = await a?.getDecoderConfig(); if (!a) throw new Final(NO_SOUND); const bad = lengthProblem(await a.computeDuration()); if (bad) throw new Final(bad); // before the work, not after it
    const format = codec === 'aac' ? new m.Mp4OutputFormat() : codec === 'mp3' ? new m.Mp3OutputFormat() : codec === 'flac' ? new m.FlacOutputFormat() : codec === 'opus' || codec === 'vorbis' ? new m.OggOutputFormat() : codec?.startsWith('pcm') ? new m.WavOutputFormat() : null; if (!format || !codec || !config) throw new Final(NOT_A_RECORDING);
    const target = new m.BufferTarget(), out = new m.Output({ format, target });
    if (codec.startsWith('pcm')) { const src = new m.AudioSampleSource({ codec: 'pcm-s16' }); out.addAudioTrack(src); await out.start(); for await (const s of new m.AudioSampleSink(a).samples()) { await src.add(s); s.close(); } } // cameras write these numbers the other way round
    else { const src = new m.EncodedAudioPacketSource(codec); out.addAudioTrack(src); await out.start(); let late: number | null = null; for await (const p of new m.EncodedPacketSink(a).packets()) { late ??= Math.max(0, p.timestamp); await src.add(p.clone({ timestamp: p.timestamp - late }), { decoderConfig: config }); } } // what lies before zero is the coder's run-in, which players skip
    await out.finalize(); return new Blob([target.buffer!]);
  } finally { input.dispose(); }
}
