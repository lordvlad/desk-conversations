import { assemblyai } from './assemblyai.ts';
import { deepgram } from './deepgram.ts';
import { gladia } from './gladia.ts';
import { openai } from './openai.ts';
import { speechmatics } from './speechmatics.ts';
import type { TokenProvider } from './types.ts';

export { TokenError } from './types.ts';
export type { MintContext, MintResult, TokenProvider } from './types.ts';

export const TOKEN_PROVIDERS: Record<string, TokenProvider> = {
  assemblyai,
  speechmatics,
  gladia,
  deepgram,
  openai,
};
