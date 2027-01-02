export type SceneName = 'none' | 'velvet' | 'ridges' | 'bokeh' | 'strings' | 'keys' | 'ribbons' | 'lake' | 'grid' | 'leaks';
export type Aspect = '16:9' | '9:16' | '1:1';
export type Resolution = '720p' | '1080p' | '4k';
export interface Design {
  template: string;
  aspect: Aspect; resolution: Resolution; fps: 24 | 30;
  background: { kind: 'scene' | 'color' | 'gradient' | 'image' | 'video'; scene: SceneName; colors: [string, string, string]; assetId: string | null; dim: number; motion: number };
  type: {
    family: string; size: number; weight: 400 | 600 | 700; color: string; sungColor: string; outline: number; outlineColor: string; shadow: number;
    align: 'left' | 'center' | 'right'; y: number; lineSpacing: number; uppercase: boolean;
  };
  highlight: 'line' | 'word' | 'sweep';
  layout: 'page' | 'scroll'; lines: number;
  transition: 'fade' | 'rise' | 'none'; lead: number; countdown: boolean;
  /** The title screen. `null` follows the song: its title, its singer, who wrote it, and the colours of the lyrics. An empty text shows nothing. */
  intro: { mode: 'none' | 'overlay' | 'card'; seconds: number; title: string | null; subtitle: string | null; small: string | null; size: number; y: number; color: string | null; subtitleColor: string | null };
  outro: { enabled: boolean; seconds: number; text: string; small: string };
  /** Which parts are named on screen: none, those without singing, or also "Verse" and "Chorus". */
  parts: 'none' | 'breaks' | 'all';
  brand: { text: string; logoAssetId: string | null; corner: 'tl' | 'tr' | 'bl' | 'br' };
  fades: { audioIn: number; audioOut: number; videoIn: number; videoOut: number };
  progressBar: boolean;
  /** Only in the order for a video, and only if its version has the original singer: whether they are heard in it. It is chosen for the song, not for its look. */
  sound?: 'singer' | 'music';
}
export const FONTS = ['Poppins', 'Playfair Display', 'Oswald', 'Nunito', 'Lora', 'Bebas Neue'] as const;

const base: Design = {
  template: 'minimal', aspect: '16:9', resolution: '1080p', fps: 30,
  background: { kind: 'color', scene: 'none', colors: ['#141517', '#1d1f22', '#2b2e33'], assetId: null, dim: 0, motion: 1 },
  type: { family: 'Poppins', size: 74, weight: 600, color: '#f4f2ee', sungColor: '#ffb454', outline: 0, outlineColor: '#000000', shadow: 0.3, align: 'center', y: 0.5, lineSpacing: 1.45, uppercase: false },
  highlight: 'sweep', layout: 'page', lines: 3, transition: 'fade', lead: 2, countdown: true,
  intro: { mode: 'overlay', seconds: 5, title: null, subtitle: null, small: null, size: 112, y: 0.5, color: null, subtitleColor: null }, outro: { enabled: false, seconds: 4, text: 'Thank you for singing', small: '' }, parts: 'breaks',
  brand: { text: '', logoAssetId: null, corner: 'br' }, fades: { audioIn: 0, audioOut: 2, videoIn: 0.6, videoOut: 1.5 }, progressBar: false,
};
type Patch = { [K in keyof Design]?: Design[K] extends object ? Partial<Design[K]> : Design[K] };
export function withPatch(d: Design, p: Patch): Design {
  const o: any = structuredClone(d);
  for (const [k, v] of Object.entries(p)) if (v !== undefined) o[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...o[k], ...v } : v;
  return o;
}
/** A design saved before some settings existed, with those filled in. Then, an empty title meant the song's own. */
export function fullDesign(doc: any): Design {
  const d = withPatch(base, doc), old = doc.intro && typeof doc.intro === 'object' && doc.intro.small === undefined;
  return old ? withPatch(d, { intro: { title: doc.intro.title || null, subtitle: doc.intro.subtitle || null } }) : d;
}
/** A design without the files that are not there any more. A deleted background must not keep the rest of the design from being saved. */
export function onlyWith(files: string[], d: Design): Design {
  const keep = (id: string | null) => (id && files.includes(id) ? id : null);
  return withPatch(d, { background: { assetId: keep(d.background.assetId) }, brand: { logoAssetId: keep(d.brand.logoAssetId) } });
}
export const TEMPLATES: { id: string; name: string; note: string; doc: Design }[] = ([
  ['minimal', 'Minimalist', 'Plain ground, large type, nothing else', {}],
  ['elegant', 'Elegant dark', 'Slow light over deep charcoal', { background: { kind: 'scene', scene: 'velvet', colors: ['#0e0f12', '#23262d', '#6d5a3c'] }, type: { family: 'Playfair Display', weight: 600, size: 76, sungColor: '#e9c27c' }, transition: 'rise' }],
  ['cinematic', 'Cinematic landscape', 'Mountain ridges in evening haze', { background: { kind: 'scene', scene: 'ridges', colors: ['#16202e', '#56586f', '#e69a6b'] }, type: { family: 'Oswald', weight: 600, size: 78, y: 0.4, color: '#ffffff', sungColor: '#ffc187', shadow: 0.6 } }],
  ['romantic', 'Romantic', 'Out-of-focus lights, rose and wine', { background: { kind: 'scene', scene: 'bokeh', colors: ['#2a0f1b', '#7c2f4a', '#f2a6a0'] }, type: { family: 'Lora', weight: 600, size: 74, color: '#fff3ee', sungColor: '#ff9c9c', shadow: 0.5 }, transition: 'rise' }],
  ['acoustic', 'Acoustic', 'Guitar strings that ring with the music', { background: { kind: 'scene', scene: 'strings', colors: ['#2b1a10', '#6e4424', '#e8c48a'] }, type: { family: 'Nunito', weight: 700, size: 76, color: '#fff6e6', sungColor: '#ffcf70', y: 0.4, shadow: 0.55 } }],
  ['piano', 'Piano', 'A keyboard that follows the chords', { background: { kind: 'scene', scene: 'keys', colors: ['#0f1418', '#26333b', '#9fd3c7'] }, type: { family: 'Lora', weight: 600, size: 72, color: '#f2f6f5', sungColor: '#9fe0cf', y: 0.4 } }],
  ['abstract', 'Abstract motion', 'Ribbons that widen with the sound', { background: { kind: 'scene', scene: 'ribbons', colors: ['#0d1220', '#2c5a78', '#f08a5d'] }, type: { family: 'Poppins', weight: 700, size: 76, sungColor: '#ffae7a', shadow: 0.55 } }],
  ['nature', 'Nature', 'Sun on a still lake', { background: { kind: 'scene', scene: 'lake', colors: ['#173a4a', '#5f9aa0', '#ffd9a0'] }, type: { family: 'Nunito', weight: 700, size: 76, color: '#ffffff', sungColor: '#ffe08a', y: 0.36, outline: 3, outlineColor: '#12303c' } }],
  ['neon', 'Neon', 'Glowing horizon, tall type', { background: { kind: 'scene', scene: 'grid', colors: ['#07060f', '#21104a', '#ff3d81'] }, type: { family: 'Bebas Neue', weight: 400, size: 104, color: '#d8f7ff', sungColor: '#ff5c97', y: 0.38, shadow: 0.9, uppercase: true, lineSpacing: 1.2 }, highlight: 'word' }],
  ['premium', 'Premium lyric', 'Film light, one line at a time', { background: { kind: 'scene', scene: 'leaks', colors: ['#120d0b', '#5b2a1a', '#f4b36a'] }, type: { family: 'Playfair Display', weight: 700, size: 104, color: '#f7ede2', sungColor: '#ffcb8a' }, lines: 1, highlight: 'word', transition: 'rise', fades: { videoIn: 1.2, videoOut: 2.5 } }],
] as [string, string, string, Patch][]).map(([id, name, note, p]) => ({ id, name, note, doc: withPatch(base, { ...p, template: id }) }));
export const defaultDesign = TEMPLATES[1].doc;

export function frameSize(a: Aspect, r: Resolution): [number, number] {
  const s = { '720p': 720, '1080p': 1080, '4k': 2160 }[r], l = Math.round((s * 16) / 9);
  return a === '16:9' ? [l, s] : a === '9:16' ? [s, l] : [s, s];
}
export function timeline(d: Design, songDur: number) {
  const songStart = d.intro.mode === 'card' ? d.intro.seconds : 0;
  return { songStart, songEnd: songStart + songDur, total: songStart + songDur + (d.outro.enabled ? d.outro.seconds : 0) };
}
