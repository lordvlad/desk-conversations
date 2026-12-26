import type { Participant, Segment, SoundEvent } from '@dc/core';
import type { SessionBundle } from './history';

export type ExportFormat = 'txt' | 'md' | 'srt' | 'vtt' | 'json';

/** Strings supplied by the UI: the store is i18n-free. */
export type ExportLabels = {
  /** fallback title for sessions without one */
  title?: string;
  date: string;
  language: string;
  engine: string;
  participants: string;
  unknownSpeaker: string;
  /** fallback text of a sound event without its own label */
  sound: string;
  duration?: string;
};

export type ExportOptions = {
  /** BCP-47 locale for date formatting */
  locale: string;
  labels: ExportLabels;
  /** IANA zone for dates/filename; default: the runtime's zone */
  timeZone?: string;
};

export type ExportResult = { filename: string; mime: string; content: string };

export const EXPORT_FORMATS: readonly { id: ExportFormat; extension: string; mime: string; nameKey: string }[] = [
  { id: 'txt', extension: 'txt', mime: 'text/plain;charset=utf-8', nameKey: 'export:formats.txt' },
  { id: 'md', extension: 'md', mime: 'text/markdown;charset=utf-8', nameKey: 'export:formats.md' },
  { id: 'srt', extension: 'srt', mime: 'application/x-subrip;charset=utf-8', nameKey: 'export:formats.srt' },
  { id: 'vtt', extension: 'vtt', mime: 'text/vtt;charset=utf-8', nameKey: 'export:formats.vtt' },
  { id: 'json', extension: 'json', mime: 'application/json;charset=utf-8', nameKey: 'export:formats.json' },
];

export const SESSION_EXPORT_FORMAT = 'desk-conversations-session';
export const SESSION_EXPORT_VERSION = 1;

/** consecutive same-speaker segments closer than this (end → next start) form one turn in txt/md */
export const TURN_MERGE_GAP_MS = 3000;
export const CUE_MIN_MS = 1200;
export const CUE_CHARS_PER_SECOND = 15;
export const CUE_MAX_LINE_CHARS = 42;

// ───────────────────────── helpers ─────────────────────────

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `hh:mm:ss` (hours grow beyond 2 digits when needed), seconds truncated. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

function formatCueTime(ms: number, separator: ',' | '.'): string {
  const t = Math.max(0, Math.round(ms));
  return `${pad(Math.floor(t / 3_600_000))}:${pad(Math.floor(t / 60_000) % 60)}:${pad(Math.floor(t / 1000) % 60)}${separator}${pad(t % 1000, 3)}`;
}

/** Greedy word wrap to `max` code points per line; words longer than `max` are split. */
export function wrapText(text: string, max = CUE_MAX_LINE_CHARS): string[] {
  const lines: string[] = [];
  let line = '';
  let lineLen = 0;
  const flush = () => {
    if (line) lines.push(line);
    line = '';
    lineLen = 0;
  };
  for (const word of collapse(text).split(' ')) {
    if (!word) continue;
    let chars = Array.from(word);
    if (lineLen > 0 && lineLen + 1 + chars.length <= max) {
      line += ` ${word}`;
      lineLen += 1 + chars.length;
      continue;
    }
    flush();
    while (chars.length > max) {
      lines.push(chars.slice(0, max).join(''));
      chars = chars.slice(max);
    }
    line = chars.join('');
    lineLen = chars.length;
  }
  flush();
  return lines;
}

function slugify(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

function isoDate(epoch: number, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).formatToParts(
    epoch,
  );
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// ───────────────────────── shared model ─────────────────────────

type Entry =
  | { kind: 'segment'; t0: number; segment: Segment }
  | { kind: 'sound'; t0: number; event: SoundEvent; text: string };

type Ctx = {
  bundle: SessionBundle;
  opts: ExportOptions;
  title: string;
  entries: Entry[];
  nameOf(speakerId: string | undefined): string;
};

function buildContext(bundle: SessionBundle, opts: ExportOptions): Ctx {
  const { labels } = opts;
  const byId = new Map<string, Participant>(bundle.participants.map((p) => [p.id, p]));
  const entries: Entry[] = [];
  for (const segment of bundle.segments) {
    if (segment.final && collapse(segment.text)) entries.push({ kind: 'segment', t0: segment.t0, segment });
  }
  for (const event of bundle.soundEvents) {
    entries.push({ kind: 'sound', t0: event.t0, event, text: collapse(event.label) || collapse(labels.sound) });
  }
  // stable: segments precede sound events on ties because they were pushed first
  entries.sort((a, b) => a.t0 - b.t0);
  return {
    bundle,
    opts,
    title: collapse(bundle.session.title) || collapse(labels.title ?? '') || 'Session',
    entries,
    nameOf: (id) => (id !== undefined ? byId.get(id)?.name : undefined) || labels.unknownSpeaker,
  };
}

type Turn = { speakerId: string | undefined; t0: number; end: number; text: string };
type Block = { kind: 'turn'; turn: Turn } | { kind: 'sound'; t0: number; text: string };

function buildBlocks(ctx: Ctx): Block[] {
  const blocks: Block[] = [];
  let current: Turn | undefined;
  for (const e of ctx.entries) {
    if (e.kind === 'sound') {
      current = undefined;
      blocks.push({ kind: 'sound', t0: e.t0, text: e.text });
      continue;
    }
    const seg = e.segment;
    const text = collapse(seg.text);
    const end = Math.max(seg.t1, seg.t0);
    if (current && current.speakerId === seg.speakerId && seg.t0 - current.end <= TURN_MERGE_GAP_MS) {
      current.text += ` ${text}`;
      current.end = Math.max(current.end, end);
    } else {
      current = { speakerId: seg.speakerId, t0: seg.t0, end, text };
      blocks.push({ kind: 'turn', turn: current });
    }
  }
  return blocks;
}

function sessionDuration(ctx: Ctx): number {
  const { session } = ctx.bundle;
  if (session.endedAt !== undefined) return Math.max(0, session.endedAt - session.startedAt);
  let end = 0;
  for (const e of ctx.entries) end = Math.max(end, e.kind === 'segment' ? e.segment.t1 : e.event.t1, e.t0);
  return end;
}

// ───────────────────────── formats ─────────────────────────

function toTxt(ctx: Ctx): string {
  const lines = buildBlocks(ctx).map((b) =>
    b.kind === 'sound'
      ? `[${formatClock(b.t0)}] [${b.text}]`
      : `[${formatClock(b.turn.t0)}] ${ctx.nameOf(b.turn.speakerId)}: ${b.turn.text}`,
  );
  return lines.length ? `${lines.join('\n')}\n` : '';
}

function escapeMd(text: string): string {
  const escaped = text.replace(/[\\`*_[\]<>]/g, (c) => `\\${c}`);
  return escaped.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/, '$1\\$2');
}

function toMd(ctx: Ctx): string {
  const { session, participants } = ctx.bundle;
  const { labels, locale, timeZone } = ctx.opts;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short', timeZone }).format(
    session.startedAt,
  );
  const meta = [
    `- **${escapeMd(labels.date)}:** ${date}`,
    `- **${escapeMd(labels.language)}:** ${escapeMd(session.language)}`,
    `- **${escapeMd(labels.engine)}:** ${escapeMd(session.engineId)}`,
  ];
  if (participants.length) {
    meta.push(`- **${escapeMd(labels.participants)}:** ${participants.map((p) => escapeMd(p.name)).join(', ')}`);
  }
  if (labels.duration) meta.push(`- **${escapeMd(labels.duration)}:** ${formatClock(sessionDuration(ctx))}`);

  const out = [`# ${escapeMd(ctx.title)}`, '', meta.join('\n')];
  for (const b of buildBlocks(ctx)) {
    out.push('');
    if (b.kind === 'sound') out.push(`> 🔔 ${escapeMd(b.text)}`);
    else {
      out.push(`**${escapeMd(ctx.nameOf(b.turn.speakerId))}** _(${formatClock(b.turn.t0)})_`, '', escapeMd(b.turn.text));
    }
  }
  return `${out.join('\n')}\n`;
}

type Cue = { start: number; end: number; speaker?: string; text: string };

function buildCues(ctx: Ctx): Cue[] {
  const cues: Cue[] = [];
  for (const e of ctx.entries) {
    if (e.kind === 'sound') {
      cues.push({ start: e.t0, end: e.event.t1, text: `[${e.text}]` });
    } else {
      cues.push({
        start: e.segment.t0,
        end: e.segment.t1,
        speaker: ctx.nameOf(e.segment.speakerId),
        text: collapse(e.segment.text),
      });
    }
  }
  cues.forEach((cue, i) => {
    if (cue.end - cue.start >= CUE_MIN_MS) return;
    // unusable timing (missing/zero/too short): derive a reading-speed based duration, never running into the next cue
    const chars = Array.from(cue.text).length;
    let end = cue.start + Math.max(CUE_MIN_MS, Math.ceil((chars / CUE_CHARS_PER_SECOND) * 1000));
    const next = cues[i + 1];
    if (next && next.start < end) end = next.start;
    cue.end = Math.max(end, cue.start + 1);
  });
  return cues;
}

function escapeVtt(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toSrt(ctx: Ctx): string {
  const blocks = buildCues(ctx).map((cue, i) => {
    const text = wrapText(cue.speaker ? `${cue.speaker}: ${cue.text}` : cue.text).join('\n');
    return `${i + 1}\n${formatCueTime(cue.start, ',')} --> ${formatCueTime(cue.end, ',')}\n${text}`;
  });
  return blocks.length ? `${blocks.join('\n\n')}\n` : '';
}

function toVtt(ctx: Ctx): string {
  const blocks = buildCues(ctx).map((cue) => {
    const body = wrapText(cue.text).map(escapeVtt).join('\n');
    const text = cue.speaker ? `<v ${escapeVtt(cue.speaker)}>${body}</v>` : body;
    return `${formatCueTime(cue.start, '.')} --> ${formatCueTime(cue.end, '.')}\n${text}`;
  });
  return `WEBVTT\n\n${blocks.length ? `${blocks.join('\n\n')}\n` : ''}`;
}

function toJson(ctx: Ctx): string {
  const { session, participants, sources } = ctx.bundle;
  const segments: Segment[] = [];
  const soundEvents: SoundEvent[] = [];
  for (const e of ctx.entries) {
    if (e.kind === 'segment') segments.push(e.segment);
    else soundEvents.push(e.event);
  }
  return `${JSON.stringify(
    { format: SESSION_EXPORT_FORMAT, version: SESSION_EXPORT_VERSION, session, participants, sources, segments, soundEvents },
    null,
    2,
  )}\n`;
}

// ───────────────────────── entry point ─────────────────────────

/**
 * Renders a stored session. Only final segments are exported. See `EXPORT_FORMATS` for the format metadata; headers
 * come from `opts.labels`, dates are formatted with `Intl.DateTimeFormat(opts.locale)`.
 */
export function exportSession(bundle: SessionBundle, format: ExportFormat, opts: ExportOptions): ExportResult {
  const ctx = buildContext(bundle, opts);
  const meta = EXPORT_FORMATS.find((f) => f.id === format);
  if (!meta) throw new Error(`Unknown export format: ${String(format)}`);
  const content = { txt: toTxt, md: toMd, srt: toSrt, vtt: toVtt, json: toJson }[format](ctx);
  const base = slugify(ctx.title) || 'session';
  return {
    filename: `${base}-${isoDate(bundle.session.startedAt, opts.timeZone)}.${meta.extension}`,
    mime: meta.mime,
    content,
  };
}
