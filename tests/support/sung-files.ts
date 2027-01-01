/** A sung cover the way ACE Music hands it out, and the files of its own split. For the browser checks, with the studio's very small test models. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buffer } from 'node:stream/consumers';
import { join } from 'node:path';
import yazl from 'yazl';
import { phrase, type Sung } from './singer.ts';
import { tagged } from './tags.ts';
import { sungSong, writeSung } from './tiny-models.ts';
import { writeWav } from './synth.ts';

const SUNG: Sung[] = [...phrase(6, 'morning light is moving'), ...phrase(10, 'over silver water'), ...phrase(24, 'golden rivers carry home')];
/** When each line starts. */
export const STARTS = [6, 10, 24], SECONDS = 40, HEARD = '[Verse 1]\nMorning light is moving\nOver silver water\n\n[Interlude]\n\n[Chorus]\nGolden rivers carry home';
export async function sungFiles(dir: string) {
  mkdirSync(dir, { recursive: true }); const at = (name: string) => join(dir, name), ff = (from: string, to: string, ...args: string[]) => { execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', from, ...args, to]); return to; };
  const song = writeSung(at('River Song.wav'), SECONDS, SUNG), instrumental = writeSung(at('River Song - Instrumental.wav'), SECONDS, []), vocal = writeSung(at('River Song - Vocal.wav'), SECONDS, SUNG, { music: 0 }), other = at('Another Take - Instrumental.wav'); const o = sungSong(SECONDS, []).L; writeWav(other, ...([0, 1].map(() => o.map((_, i) => o[Math.max(0, i - Math.round(0.7 * 44100 * (1 + 0.1 * Math.sin(i / 200_000))))])) as [Float32Array, Float32Array])); // the same piece, played again
  const mp3 = at('River Song.mp3'); writeFileSync(mp3, tagged(readFileSync(ff(song, at('plain.mp3'), '-map_metadata', '-1', '-id3v2_version', '0', '-b:a', '320k')), { title: 'River Song', comment: 'Made with ACE Music; id=so_0123abcd', lyrics: HEARD }));
  const z = new yazl.ZipFile(), zip = at('River Song - Stems.zip'); z.addFile(vocal, 'Vocal.wav'); z.addFile(instrumental, 'Instrumental.wav'); z.end(); writeFileSync(zip, await buffer(z.outputStream as any)); return { song, mp3, vocal, instrumental, other, zip };
}
