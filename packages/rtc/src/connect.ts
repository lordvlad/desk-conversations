import { encode, parseHostMessage, PROTOCOL_VERSION } from './wire';
import type { GuestTransport, RtcLink, TransportKind } from './transport';

export type HostConnection = { link: RtcLink; transport: TransportKind; hostId: string };

export type ConnectOptions = {
  withMic: boolean;
  signal: AbortSignal;
  /** overall budget before giving up (all transports raced in parallel) */
  timeoutMs?: number;
  probeEveryMs?: number;
  onTransportFailed?: (kind: TransportKind, error: Error) => void;
};

export class ConnectError extends Error {
  constructor(public reason: 'unreachable' | 'timeout' | 'aborted', message?: string) {
    super(message ?? reason);
    this.name = 'ConnectError';
  }
}

/**
 * Races every transport and resolves with the first link whose peer answers the `probe` with a `host` message
 * (public Trystero rooms also contain the other guests, which never answer). The losing transports are closed.
 */
export function connectToHost(transports: GuestTransport[], o: ConnectOptions): Promise<HostConnection> {
  return new Promise<HostConnection>((resolve, reject) => {
    let settled = false;
    let failures = 0;
    const timers: ReturnType<typeof setInterval>[] = [];
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(budget);
      for (const t of timers) clearInterval(t);
      fn();
    };
    const budget = setTimeout(() => {
      finish(() => {
        for (const t of transports) t.close();
        reject(new ConnectError('timeout'));
      });
    }, o.timeoutMs ?? 25_000);
    o.signal.addEventListener(
      'abort',
      () =>
        finish(() => {
          for (const t of transports) t.close();
          reject(new ConnectError('aborted'));
        }),
      { once: true },
    );

    for (const transport of transports) {
      const onLink = (link: RtcLink) => {
        const probe = () => {
          if (!settled && link.state === 'open') link.send(encode({ t: 'probe', v: PROTOCOL_VERSION }));
        };
        const off = link.onMessage((text) => {
          const m = parseHostMessage(text);
          if (m?.t !== 'host' || settled) return;
          off();
          finish(() => {
            for (const other of transports) if (other !== transport) other.close();
            resolve({ link, transport: transport.kind, hostId: m.hostId });
          });
        });
        link.onState((s) => {
          if (s === 'open') probe();
        });
        probe();
        const iv = setInterval(probe, o.probeEveryMs ?? 1500);
        timers.push(iv);
      };
      transport.connect(onLink, { withMic: o.withMic, signal: o.signal }).catch((e: Error) => {
        o.onTransportFailed?.(transport.kind, e);
        failures++;
        if (failures === transports.length)
          finish(() => {
            for (const t of transports) t.close();
            reject(new ConnectError('unreachable', e.message));
          });
      });
    }
    if (transports.length === 0) finish(() => reject(new ConnectError('unreachable', 'no transport')));
  });
}
