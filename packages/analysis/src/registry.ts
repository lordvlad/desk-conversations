import { createSourceAttributor, SOURCE_ATTRIBUTOR_ID } from './sourceAttributor';
import type { Attributor, AttributorContext, AttributorFactory } from './types';

const factories = new Map<string, AttributorFactory>();

/** Adds (or replaces, by id) a factory. */
export function registerAttributorFactory(factory: AttributorFactory): void {
  factories.set(factory.id, factory);
}

export function unregisterAttributorFactory(id: string): void {
  factories.delete(id);
}

/** Factories by descending priority; equal priorities keep registration order. */
export function listAttributorFactories(): AttributorFactory[] {
  return [...factories.values()].sort((a, b) => b.priority - a.priority);
}

/** The attributor of the highest-priority factory that does not decline (returns `undefined`). */
export function createAttributor(ctx: AttributorContext): Attributor {
  for (const factory of listAttributorFactories()) {
    const attributor = factory.create(ctx);
    if (attributor) return attributor;
  }
  throw new Error('No attributor factory accepted the session context (the default "source" factory was unregistered)');
}

registerAttributorFactory({ id: SOURCE_ATTRIBUTOR_ID, priority: 0, create: createSourceAttributor });
