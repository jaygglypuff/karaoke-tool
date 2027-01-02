/** Real video files, and their sound as the browser version takes it out: packet by packet, without decoding anything. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as lib from 'mediabunny';
import { unwrap } from '../src/shared/unwrap.ts';
import { hear, match, PHONES, phoneFile, probe } from './support/look.ts';
import { makeSong, writeWav } from './support/synth.ts';

const dir = mkdtempSync(join(tmpdir(), 'kcs-unwrap-')), at = (n: string) => join(dir, n), song = at('song.wav'), ff = (...a: string[]) => void execFileSync('ffmpeg', ['-v', 'error', '-y', ...a]), PICTURE = ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=12'];
const video = (name: string, ...how: string[]) => ff(...PICTURE, '-i', song, '-map', '0:v', '-map', '1:a', '-shortest', ...how, at(name)), take = (name: string) => unwrap(lib, new Blob([readFileSync(at(name))]));
/** A mark for the sound in a file, as it is stored. For plain numbers, which cameras write the other way round, as it is heard. */
const sound = (file: string, codec: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', codec.startsWith('pcm') ? 'pcm_s16le' : 'copy', '-f', 'streamhash', '-hash', 'md5', '-']).toString();
beforeAll(() => { const x = makeSong({ bpm: 120, lead: 'voice', short: true }); writeWav(song, x.L, x.R); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('the sound of every common kind of video comes out as it was, and at its place', async () => {
  const kinds: [string, string, string[]][] = [['phone.mp4', 'aac', ['-c:v', 'mpeg4', '-c:a', 'aac', '-b:a', '192k', '-metadata', 'location=+37.3349-122.0090/', '-movflags', 'use_metadata_tags']], ['camera.mov', 'pcm_s16le', ['-c:v', 'mpeg4', '-c:a', 'pcm_s16be']], ['screen.webm', 'opus', ['-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus']], ['old.mkv', 'vorbis', ['-c:v', 'mpeg4', '-c:a', 'libvorbis']], ['disc.mkv', 'flac', ['-c:v', 'mpeg4', '-c:a', 'flac']], ['web.mp4', 'mp3', ['-c:v', 'mpeg4', '-c:a', 'libmp3lame', '-b:a', '192k']]];
  for (const [name, codec, how] of kinds) {
    video(name, ...how); const out = at(`${name}.sound`), b = await take(name); writeFileSync(out, Buffer.from(await b!.arrayBuffer())); const i = probe(out); expect(i.streams.map((x: any) => x.codec_name), name).toEqual([codec]); expect(JSON.stringify(i), name).not.toMatch(/37\.3349/);
    expect(Math.abs(Number(i.format.duration) - Number(probe(song).format.duration)), name).toBeLessThan(0.15); expect(sound(out, codec), `${name}: nothing is lost or changed`).toBe(sound(at(name), codec)); const { off, like } = match(hear(at(name)), hear(out), 5); expect(Math.abs(off), `${name}: it starts where it did`).toBeLessThan(0.001); expect(like, name).toBeGreaterThan(0.99);
  }
});
test('sound that is only wrapped like a video is taken out too, and a sound file is left alone', async () => {
  ff('-i', song, '-c:a', 'libopus', at('memo.webm')); const b = await take('memo.webm'); writeFileSync(at('memo.out'), Buffer.from(await b!.arrayBuffer())); expect(probe(at('memo.out')).format.format_name).toBe('ogg');
  for (const [name, ...how] of [['a.m4a', '-c:a', 'aac'], ['b.mp3'], ['c.flac']]) { ff('-i', song, ...how, at(name)); expect(await take(name), name).toBeNull(); } expect(await take('song.wav')).toBeNull();
});
test('next to spatial sound that nothing else can read, a phone stores the usual sound, and that is taken', async () => {
  for (const k of PHONES) { phoneFile(k, song, at(k.name)); const b = await take(k.name), out = at(`${k.name}.sound`); expect(b, k.name).not.toBeNull(); writeFileSync(out, Buffer.from(await b!.arrayBuffer())); expect(probe(out).streams.map((x: any) => x.codec_name), k.name).toEqual(['aac']); const { off, like } = match(hear(song), hear(out), 5); expect(Math.abs(off), k.name).toBeLessThan(0.05); expect(like, k.name).toBeGreaterThan(0.97); }
});
test('what cannot be used is said at once', async () => {
  ff(...PICTURE, '-t', '20', '-c:v', 'mpeg4', at('mute.mp4')); await expect(take('mute.mp4')).rejects.toThrow(/no sound/i); ff('-f', 'lavfi', '-i', 'color=size=64x64:rate=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '500', '-c:v', 'mpeg4', '-c:a', 'aac', at('long.mp4')); await expect(take('long.mp4')).rejects.toThrow(/9 minutes long/);
  writeFileSync(at('film.mp4'), 'not a film at all'); await expect(take('film.mp4')).rejects.toThrow(/MP3.*MP4/); video('disc.avi', '-c:v', 'mpeg4', '-c:a', 'ac3'); await expect(take('disc.avi')).rejects.toThrow(/MP3.*MP4/);
});
