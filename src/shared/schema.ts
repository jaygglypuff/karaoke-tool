import { z } from 'zod';
import { FONTS, fullDesign } from './design.ts';
import { RIGHTS_BASIS } from './types.ts';
const hex = z.string().regex(/^#[0-9a-f]{6}$/i), n = (a: number, b: number) => z.number().min(a).max(b);
export const DesignSchema = z.preprocess((d) => (d && typeof d === 'object' ? fullDesign(d) : d), z.object({
  template: z.string().max(40), aspect: z.enum(['16:9', '9:16', '1:1']), resolution: z.enum(['720p', '1080p', '4k']), fps: z.union([z.literal(24), z.literal(30)]),
  background: z.object({ kind: z.enum(['scene', 'color', 'gradient', 'image', 'video']), scene: z.enum(['none', 'velvet', 'ridges', 'bokeh', 'strings', 'keys', 'ribbons', 'lake', 'grid', 'leaks']), colors: z.tuple([hex, hex, hex]), assetId: z.uuid().nullable(), dim: n(0, 0.9), motion: n(0, 2) }),
  type: z.object({ family: z.enum(FONTS), size: n(30, 160), weight: z.union([z.literal(400), z.literal(600), z.literal(700)]), color: hex, sungColor: hex, outline: n(0, 12), outlineColor: hex, shadow: n(0, 1), align: z.enum(['left', 'center', 'right']), y: n(0.1, 0.9), lineSpacing: n(1, 2.5), uppercase: z.boolean() }),
  highlight: z.enum(['line', 'word', 'sweep']), layout: z.enum(['page', 'scroll']), lines: z.number().int().min(1).max(5), transition: z.enum(['fade', 'rise', 'none']), lead: n(0.3, 6), countdown: z.boolean(),
  intro: z.object({ mode: z.enum(['none', 'overlay', 'card']), seconds: n(1, 15), title: z.string().max(160).nullable(), subtitle: z.string().max(160).nullable(), small: z.string().max(300).nullable(), size: n(40, 220), y: n(0.1, 0.9), color: hex.nullable(), subtitleColor: hex.nullable() }), outro: z.object({ enabled: z.boolean(), seconds: n(1, 15), text: z.string().max(160), small: z.string().max(300) }), parts: z.enum(['none', 'breaks', 'all']),
  brand: z.object({ text: z.string().max(60), logoAssetId: z.uuid().nullable(), corner: z.enum(['tl', 'tr', 'bl', 'br']) }), fades: z.object({ audioIn: n(0, 10), audioOut: n(0, 10), videoIn: n(0, 10), videoOut: n(0, 10) }), progressBar: z.boolean(),
}));
const t = z.number().min(0).max(1000);
export const LinesSchema = z.array(z.object({
  id: z.string().min(1).max(40), text: z.string().min(1).max(400), section: z.string().max(60).optional(), start: t.nullable(), end: t.nullable(),
  words: z.array(z.object({ text: z.string().max(100), start: t, end: t })).max(120), cue: z.boolean().optional(), origin: z.enum(['provided', 'melody', 'estimated', 'manual', 'voice']), confidence: n(0, 1),
})).max(600);
export const RightsSchema = z.object({
  basis: z.enum(Object.keys(RIGHTS_BASIS) as [keyof typeof RIGHTS_BASIS, ...(keyof typeof RIGHTS_BASIS)[]]), confirmed: z.literal(true, { error: 'Tick the box to confirm your rights.' }), note: z.string().max(1000).default(''), credit: z.string().max(500).default(''),
});
const fact = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
/** What can be changed about a song at any time. What is left out stays as it is. */
export const SongEdit = z.object({
  title: z.string().trim().min(1, 'Enter a song title.').max(200), artist: z.string().trim().max(200), album: fact(200), year: z.number().int().min(1000).max(2100).nullable(), version: fact(100), genre: fact(80),
  writers: fact(300), about: fact(1000), links: z.array(z.url({ protocol: /^https?$/ }).max(500)).max(10),
}).partial();
export const SettingsSchema = z.object({
  /** How the music is made. arrange: a cover with a written style. reproduce: the whole recording through ACE Music's Idea, always with the same prompt, and its own singer on top. */ workflow: z.enum(['arrange', 'reproduce']),
  preference: z.string().max(300), instruction: z.string().max(500), melodyRole: z.enum(['guide', 'lead', 'space']), referenceMode: z.enum(['score', 'audio']), lossless: z.enum(['flac', 'wav']).nullable(), wantsVideo: z.boolean(), detailed: z.boolean(), outputFolder: z.string().max(300),
  /** What the video of a re-produced song plays. Left out, it is the original singer on the new music. */ videoSound: z.enum(['singer', 'music']),
}).partial();
