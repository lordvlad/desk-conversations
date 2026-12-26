import type { BubbleContext, BubbleDecorationDef } from '../../ext/live';

export type DecorationPlacement = BubbleDecorationDef['placement'];

export type AppliedDecorations = {
  header: BubbleDecorationDef[];
  'before-text': BubbleDecorationDef[];
  'after-text': BubbleDecorationDef[];
  footer: BubbleDecorationDef[];
  /** extra class names contributed by `bubbleProps` */
  className: string;
  /** `data-*` attributes contributed by `bubbleProps` (keys without the `data-` prefix) */
  data: Record<string, string>;
};

/**
 * Evaluates the registered decorations for one bubble: drops invisible ones, buckets the rest by placement and
 * merges the class names / data attributes of their `bubbleProps`. Called during render, so everything is cheap and
 * a throwing `visible`/`bubbleProps` of an add-on only disables that add-on's contribution.
 */
export function applyDecorations(defs: readonly BubbleDecorationDef[], ctx: BubbleContext): AppliedDecorations {
  const out: AppliedDecorations = { header: [], 'before-text': [], 'after-text': [], footer: [], className: '', data: {} };
  for (const def of defs) {
    try {
      if (def.visible && !def.visible(ctx)) continue;
      const props = def.bubbleProps?.(ctx);
      if (props?.className) out.className += ` ${props.className}`;
      if (props?.data) {
        for (const [key, value] of Object.entries(props.data)) {
          if (value !== undefined) out.data[key.replace(/^data-/, '')] = value;
        }
      }
    } catch (error) {
      console.error(`[live] bubble decoration "${def.id}" failed`, error);
      continue;
    }
    out[def.placement].push(def);
  }
  return out;
}

/** `{ 'data-certainty': 'low' }` from `{ certainty: 'low' }`. */
export function dataAttributes(data: Record<string, string>): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) attrs[`data-${key}`] = value;
  return attrs;
}
