/** Reads what ACE Music writes into an MP3: the title, its own number of the song, and the words as they are sung. */
export interface Tags { title?: string; comment?: string; lyrics?: string; /** ACE Music's number of the song. */ aceId?: string }
/** How many bytes from the start of the file the tag takes, or 0. Ten bytes are enough to tell. */
export const tagSize = (b: Uint8Array) => (b.length >= 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33 ? 10 + ((b[6] & 127) * 2 ** 21 + (b[7] & 127) * 2 ** 14 + (b[8] & 127) * 2 ** 7 + (b[9] & 127)) : 0);
export function readId3(b: Uint8Array): Tags {
  const end = Math.min(tagSize(b), b.length), v4 = b[3] === 4, out: Tags = {}; if (!end || b[3] < 3 || b[3] > 4) return out;
  const size = (p: number) => (v4 ? (b[p] & 127) * 2 ** 21 + (b[p + 1] & 127) * 2 ** 14 + (b[p + 2] & 127) * 2 ** 7 + (b[p + 3] & 127) : b[p] * 2 ** 24 + b[p + 1] * 2 ** 16 + b[p + 2] * 2 ** 8 + b[p + 3]);
  const text = (x: Uint8Array, kind: number) => { const be = kind === 2 || (x[0] === 0xfe && x[1] === 0xff), t = new TextDecoder(kind === 3 ? 'utf-8' : kind === 0 ? 'windows-1252' : be ? 'utf-16be' : 'utf-16le').decode(x); return t.replace(/^\ufeff/, '').replace(/\0+$/, '').replace(/\r\n?/g, '\n').trim(); };
  let p = 10; if (b[5] & 0x40) p += v4 ? size(p) : size(p) + 4; // a longer header
  for (; p + 10 <= end && b[p]; ) {
    const id = String.fromCharCode(...b.subarray(p, p + 4)), n = size(p + 4), body = b.subarray(p + 10, p + 10 + n); p += 10 + n; if (n < 2 || p > end) continue;
    const kind = body[0], wide = kind === 1 || kind === 2;
    if (id === 'TIT2') out.title = text(body.subarray(1), kind);
    else if (id === 'COMM' || id === 'USLT') { // three letters for the language, a short description, a zero, then the text
      let q = 4; if (wide) while (q + 1 < body.length && (body[q] || body[q + 1])) q += 2; else while (q < body.length && body[q]) q++; const t = text(body.subarray(q + (wide ? 2 : 1)), kind); if (id === 'USLT') { if (t) out.lyrics = t; } else if (t && !out.comment) out.comment = t;
    }
  }
  const ace = out.comment?.match(/\bid=(so_[0-9a-f]+)/i)?.[1]; if (ace) out.aceId = ace; return out;
}
