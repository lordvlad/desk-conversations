import type { Platt } from '../speakers/contracts';
import { DEFAULT_PLATT, FUSION_TUNING } from './defaults';

const A_MIN = 1;
const A_MAX = 100;

export function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

export function logit(p: number): number {
  const q = Math.min(1 - 1e-12, Math.max(1e-12, p));
  return Math.log(q / (1 - q));
}

/** log-likelihood ratio same/different of a cosine under a calibration (balanced prior) */
export function plattLogit(platt: Platt, cos: number): number {
  return platt.a * cos + platt.b;
}

/** calibrated P(same | cos) */
export function plattProb(platt: Platt, cos: number): number {
  return sigmoid(plattLogit(platt, cos));
}

/** cosine at which the calibrated P(same) equals `p` (e.g. `tauFor(platt, 0.8)` = tauAccept) */
export function tauFor(platt: Platt, p: number): number {
  return (logit(p) - platt.b) / platt.a;
}

/**
 * Class-balanced, L2-regularised logistic regression of `P(same | cos) = σ(a·cos + b)` by damped Newton (IRLS).
 * Positives and negatives each carry half of the total weight (balanced prior ⇒ the logit is a log-likelihood ratio).
 * The ridge pulls (a, b) toward `prior` with strength `priorWeight` (a pseudo-count: the penalty is
 * `½·priorWeight·((Δa/s)² + (Δb/s)²)`, `s = max(1,|prior.a|)`), so few samples stay near the prior.
 * Without positives or without negatives there is nothing to separate: the prior is returned unchanged.
 * `a` is kept within [1, 100] so the logit stays monotone and bounded.
 */
export function fitPlatt(
  positives: readonly number[],
  negatives: readonly number[],
  prior: Platt = DEFAULT_PLATT,
  priorWeight: number = FUSION_TUNING.plattPriorWeight,
): Platt {
  const pos = positives.filter(Number.isFinite);
  const neg = negatives.filter(Number.isFinite);
  if (pos.length === 0 || neg.length === 0) return { ...prior };

  const n = pos.length + neg.length;
  const wPos = n / (2 * pos.length);
  const wNeg = n / (2 * neg.length);
  const xs: number[] = [...pos, ...neg];
  const ys: number[] = [...pos.map(() => 1), ...neg.map(() => 0)];
  const ws: number[] = [...pos.map(() => wPos), ...neg.map(() => wNeg)];
  const s = Math.max(1, Math.abs(prior.a));
  const lam = priorWeight / (s * s);

  const objective = (a: number, b: number): number => {
    let f = 0;
    for (let i = 0; i < xs.length; i++) {
      const z = a * xs[i]! + b;
      // log(1 + e^z) − y·z, numerically stable
      f += ws[i]! * ((z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z))) - ys[i]! * z);
    }
    return f + 0.5 * lam * ((a - prior.a) ** 2 + (b - prior.b) ** 2);
  };

  let a = prior.a;
  let b = prior.b;
  let f = objective(a, b);
  for (let iter = 0; iter < 60; iter++) {
    let ga = lam * (a - prior.a);
    let gb = lam * (b - prior.b);
    let haa = lam;
    let hab = 0;
    let hbb = lam;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i]!;
      const p = sigmoid(a * x + b);
      const r = ws[i]! * (p - ys[i]!);
      const h = ws[i]! * p * (1 - p);
      ga += r * x;
      gb += r;
      haa += h * x * x;
      hab += h * x;
      hbb += h;
    }
    const det = haa * hbb - hab * hab;
    if (!(det > 1e-12)) break;
    const da = (hbb * ga - hab * gb) / det;
    const db = (haa * gb - hab * ga) / det;
    let step = 1;
    let moved = false;
    for (let k = 0; k < 30; k++) {
      const na = a - step * da;
      const nb = b - step * db;
      const nf = objective(na, nb);
      if (nf <= f + 1e-12) {
        const delta = Math.abs(na - a) + Math.abs(nb - b);
        a = na;
        b = nb;
        f = nf;
        moved = delta > 1e-9;
        break;
      }
      step /= 2;
    }
    if (!moved) break;
  }
  return { a: Math.min(A_MAX, Math.max(A_MIN, a)), b };
}
