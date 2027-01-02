/**
 * Adaptive energy-based speech gate used when no (Silero) voice activity detector is injected.
 *
 * Tracks the noise floor (fast fall, slow rise) of the frame RMS in dB and declares speech when the level is
 * well above it; hysteresis plus a short hang time keep it from chattering between syllables. A level that never
 * dips for a few seconds is steady noise, not speech (talking has pauses): the floor jumps up to it.
 */
export type EnergyGateOptions = {
  /** speech starts when the frame is this many dB above the noise floor (default 9) */
  onDb?: number;
  /** speech stops once the frame is below this many dB above the floor (default 5) */
  offDb?: number;
  /** never treat anything quieter than this as speech, dBFS (default −52) */
  minDb?: number;
  /** hold speech for this long after the level drops (default 120 ms) */
  hangMs?: number;
  /** seconds the floor needs to double its distance to a louder level (default 8) */
  riseSeconds?: number;
};

export type EnergyGate = {
  /** classify one frame; `frameMs` is its duration */
  (frame: Float32Array, frameMs: number): boolean;
  readonly floorDb: number;
};

const FLOOR_INIT_DB = -62;
const FLOOR_MAX_DB = -30;
const MIN_BLOCK_MS = 500;
/** blocks whose quietest frame counts as the floor (4 s) */
const MIN_BLOCKS = 8;

export function rmsDb(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
  const rms = Math.sqrt(sum / Math.max(1, frame.length));
  return rms > 1e-5 ? 20 * Math.log10(rms) : -100;
}

export function createEnergyGate(opts: EnergyGateOptions = {}): EnergyGate {
  const onDb = opts.onDb ?? 9;
  const offDb = opts.offDb ?? 5;
  const minDb = opts.minDb ?? -52;
  const hangMs = opts.hangMs ?? 120;
  const riseDbPerSec = 6 / (opts.riseSeconds ?? 8);
  let floor = FLOOR_INIT_DB;
  let speaking = false;
  let hang = 0;
  const mins: number[] = [];
  let blockMin = Infinity;
  let blockMs = 0;

  const gate = ((frame: Float32Array, frameMs: number): boolean => {
    const db = rmsDb(frame);
    if (db < floor) floor = Math.max(-90, floor - Math.min(floor - db, 12 * (frameMs / 1000)));
    else if (!speaking) floor = Math.min(Math.max(floor, FLOOR_MAX_DB), floor + Math.min(db - floor, riseDbPerSec * (frameMs / 1000)));
    blockMin = Math.min(blockMin, db);
    blockMs += frameMs;
    if (blockMs >= MIN_BLOCK_MS) {
      mins.push(blockMin);
      if (mins.length > MIN_BLOCKS) mins.shift();
      if (mins.length === MIN_BLOCKS) floor = Math.max(floor, Math.min(...mins));
      blockMin = Infinity;
      blockMs = 0;
    }
    const above = db - floor;
    const loud = db >= minDb;
    if (speaking) {
      if (above >= offDb && loud) hang = hangMs;
      else {
        hang -= frameMs;
        if (hang <= 0) speaking = false;
      }
    } else if (above >= onDb && loud) {
      speaking = true;
      hang = hangMs;
    }
    return speaking;
  }) as EnergyGate;
  Object.defineProperty(gate, 'floorDb', { get: () => floor });
  return gate;
}
