import type { CSSProperties } from 'react';
import { useStore } from 'zustand';
import { alertStore } from './alertStore';

/**
 * Full-screen alert layer (registered as a live-view overlay; pointer-events: none). The coloured wash fades softly in
 * and out at most 3 times per second (`planFlash`); under reduced motion it is a steady frame. The label sits on an
 * opaque card, so the message never depends on the colour, and is announced by an assertive live region.
 */
export function AlertFlash() {
  const current = useStore(alertStore, (s) => s.current);
  return (
    <div className="dc-alert-layer">
      {current ? (
        <div
          key={current.seq}
          className="dc-alert"
          data-plan={current.plan.kind}
          data-kind={current.kind}
          style={
            {
              '--dc-alert-color': current.color,
              '--dc-alert-period': current.plan.kind === 'flash' ? `${current.plan.periodMs}ms` : '0ms',
              '--dc-alert-pulses': current.plan.kind === 'flash' ? String(current.plan.pulses) : '1',
              '--dc-alert-duration': `${current.plan.durationMs}ms`,
            } as CSSProperties
          }
        >
          <div className="dc-alert-wash" aria-hidden="true" />
          <div className="dc-alert-frame" aria-hidden="true" />
          <div className="dc-alert-label" role="alert">
            {current.label}
          </div>
        </div>
      ) : null}
    </div>
  );
}
