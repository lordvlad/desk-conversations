import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { levelFraction } from './quality';
import { onEnrollLevel } from './recorder';

/** Microphone level of the enrollment round. Readings (~50/s) are written into the DOM directly, never through React state. */
export function LevelMeter() {
  const { t } = useTranslation('enrollment');
  const trackRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const track = trackRef.current;
    const bar = barRef.current;
    if (!track || !bar) return;
    let level = 0;
    let shown = -1;
    let raf = 0;
    const draw = () => {
      raf = 0;
      bar.style.transform = `scaleX(${level})`;
      const pct = Math.round(level * 100);
      if (pct !== shown) {
        shown = pct;
        track.setAttribute('aria-valuenow', String(pct));
      }
    };
    const off = onEnrollLevel((db) => {
      level = levelFraction(db);
      if (!raf) raf = requestAnimationFrame(draw);
    });
    draw();
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div
      ref={trackRef}
      className="dc-enroll-meter"
      role="meter"
      aria-label={t('round.level')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
    >
      <div ref={barRef} className="dc-enroll-meter__bar" />
    </div>
  );
}
