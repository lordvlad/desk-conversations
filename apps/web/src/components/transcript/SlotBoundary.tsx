import { Component, type ReactNode } from 'react';

/**
 * Isolates extension components (slots, bubble decorations): a crashing add-on must never take the live
 * transcript down with it. The failed slot simply renders nothing.
 */
export class SlotBoundary extends Component<{ id: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error(`[live] extension "${this.props.id}" crashed`, error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
