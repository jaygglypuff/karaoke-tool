import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { arrangeByRule, ARRANGER, ArrangementOut, arrangerRequest, type Arrangement, type ArrangeInput } from '../../shared/arrange.ts';
import { env } from '../env.ts';

export const claude = () => (env.anthropicKey ? new Anthropic({ apiKey: env.anthropicKey }) : null);

async function arrangeByClaude(client: Anthropic, i: ArrangeInput): Promise<Arrangement> {
  const res = await client.beta.messages.parse({
    model: env.claudeModel, max_tokens: 16000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'medium', format: zodOutputFormat(ArrangementOut) },
    system: ARRANGER, messages: [{ role: 'user', content: arrangerRequest(i) }],
  });
  if (res.stop_reason !== 'end_turn' || !res.parsed_output) throw new Error(`Claude returned no usable arrangement (${res.stop_reason})`);
  const o = res.parsed_output as z.infer<typeof ArrangementOut>;
  return { ...o, caption: o.caption.slice(0, 1800), author: 'claude' };
}
/** Claude when configured; the built-in arranger otherwise, or if Claude fails. `author` always says which. */
export async function arrange(i: ArrangeInput): Promise<Arrangement> {
  const c = claude();
  if (c) try { return await arrangeByClaude(c, i); } catch (e) { console.warn('Claude arrangement failed, using the built-in arranger:', (e as Error).message); }
  return arrangeByRule(i);
}
