import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { getActiveSession } from '../../session';
import { useSessionStatus } from '../../state/hooks';
import { meterFraction } from './status';

/**
 * One input level meter. Levels arrive ~50×/s; they are written straight into the DOM from a single
 * `requestAnimationFrame` per frame, never through React state.
 */
function LevelMeter({ id, label, active }: { id: string; label: string; active: boolean }) {
  const { t } = useTranslation('live');
  const meterRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);
  const sessionId = useSessionStatus((s) => s.sessionId);

  useEffect(() => {
    const meter = meterRef.current;
    const bar = barRef.current;
    if (!meter || !bar) return;
    let level = 0;
    let shown = -1;
    let raf = 0;
    const draw = () => {
      raf = 0;
      bar.style.transform = `scaleX(${level})`;
      const pct = Math.round(level * 100);
      if (pct !== shown) {
        shown = pct;
        meter.setAttribute('aria-valuenow', String(pct));
      }
    };
    const reset = () => {
      level = 0;
      draw();
    };
    const handle = active ? getActiveSession()?.getHandle(id) : undefined;
    if (!handle) {
      reset();
      return;
    }
    const off = handle.onLevel((reading) => {
      level = meterFraction(reading.db);
      if (!raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, [id, active, sessionId]);

  return (
    <div className="dc-meter">
      <span className="dc-meter-label" aria-hidden="true">
        {label}
      </span>
      <div
        ref={meterRef}
        className="dc-meter-track"
        role="meter"
        aria-label={t('top.level', { name: label })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
      >
        <span ref={barRef} className="dc-meter-bar" />
      </div>
    </div>
  );
}

/** Per-source level meters of the running session. */
export function LevelMeters() {
  const sources = useSessionStatus((s) => s.sources);
  const phase = useSessionStatus((s) => s.phase);
  // a source that went away (a guest left, a track was removed) has no level to show any more
  const list = Object.values(sources).filter((source) => source.state !== 'closed');
  if (list.length === 0) return null;
  return (
    <div className="dc-meters">
      {list.map((source) => (
        <LevelMeter key={source.id} id={source.id} label={source.label} active={phase === 'live'} />
      ))}
    </div>
  );
}
