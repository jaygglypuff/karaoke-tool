/** Writes a title, a comment and sung words in front of an MP3, the way ACE Music does. */
export function tagged(mp3: Buffer, o: { title?: string; comment?: string; lyrics?: string }): Buffer {
  const seven = (n: number) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]), frame = (id: string, body: Buffer) => Buffer.concat([Buffer.from(id), seven(body.length), Buffer.from([0, 0]), body]), utf8 = (s: string) => Buffer.from(s, 'utf8');
  const frames = Buffer.concat([...(o.title ? [frame('TIT2', Buffer.concat([Buffer.from([3]), utf8(o.title)]))] : []), ...(o.comment ? [frame('COMM', Buffer.concat([Buffer.from([3]), utf8('eng\0'), utf8(o.comment)]))] : []), ...(o.lyrics ? [frame('USLT', Buffer.concat([Buffer.from([3]), utf8('eng\0'), utf8(o.lyrics)]))] : [])]);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), seven(frames.length), frames, mp3]);
}
