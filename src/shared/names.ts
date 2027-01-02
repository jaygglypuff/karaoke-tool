/** File names, the same wherever a file is made. */
export const safeName = (s: string, max = 120) =>
  s.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, max).trim() || 'Untitled';
interface Named { title: string; artist?: string | null }
export const songName = (s: Named) => `${s.artist ? `${s.artist} - ` : ''}${s.title}`;
/** The small line on the title screen. */
export const creditOf = (s: { writers?: string | null }) => (s.writers ? `Written by ${s.writers}` : '');
export const coverName = (s: Named, version: number) => safeName(`${songName(s)} - Instrumental Cover`) + (version > 1 ? ` v${version}` : '');
export const sungName = (s: Named, version: number) => safeName(`${songName(s)} - Sung Cover`) + (version > 1 ? ` v${version}` : '');
/** Songs whose own music is made again. Their singer stays the same, so the files are called after the music. */
const again = (what: string) => (s: Named, version: number) => safeName(`${songName(s)} - ${what}`) + (version > 1 ? ` v${version}` : '');
export const remadeName = again('New Instrumental'), mixName = again('New Instrumental with Singer');
export const originalMusicName = (s: Named) => safeName(`${songName(s)} - Original Instrumental`), originalVoiceName = (s: Named) => safeName(`${songName(s)} - Original Vocals`);
export const karaokeName = (s: Named) => safeName(`${songName(s)} - Karaoke`);
export const videoTag = (d: { resolution: string; aspect: string; sound?: 'singer' | 'music' }, preview: boolean) => (d.sound === 'singer' ? ' with Singer' : '') + (preview ? ' preview' : ` ${d.resolution}${d.aspect === '16:9' ? '' : ` ${d.aspect.replace(':', 'x')}`}`);
export const withoutExt = (name: string) => name.replace(/\.[a-z0-9]{1,5}$/i, '');
/** "03 - Artist - Title.mp3" → artist and title. A guess for the user to correct, never a lookup. */
export function guessSong(file: string): { artist: string; title: string } {
  const m = withoutExt(file).replace(/_/g, ' ').match(/^(?:\d+[\s.-]+)?(?:(.+?)\s+-\s+)?(.+)$/);
  return { artist: m?.[1]?.trim() ?? '', title: m?.[2]?.trim() ?? '' };
}
