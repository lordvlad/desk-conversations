import { describe, expect, test } from 'bun:test';
import { classifyEnrollError } from './errors';

const coded = (code: string, message = 'x') => Object.assign(new Error(message), { code });

describe('classifyEnrollError', () => {
  test('microphone errors by AudioSourceError code', () => {
    expect(classifyEnrollError(coded('not-allowed'), true).kind).toBe('micDenied');
    expect(classifyEnrollError(coded('not-found'), true).kind).toBe('micMissing');
    expect(classifyEnrollError(coded('no-audio-track'), true).kind).toBe('micMissing');
    expect(classifyEnrollError(coded('unsupported'), true).kind).toBe('micUnsupported');
  });

  test('raw DOMException names', () => {
    expect(classifyEnrollError(Object.assign(new Error('denied'), { name: 'NotAllowedError' }), true).kind).toBe('micDenied');
    expect(classifyEnrollError(Object.assign(new Error('none'), { name: 'NotFoundError' }), true).kind).toBe('micMissing');
  });

  test('model integrity failures, also as plain worker messages', () => {
    const real = Object.assign(new Error('SHA-256 mismatch for wespeaker@1: expected a, got b'), { name: 'ModelIntegrityError' });
    expect(classifyEnrollError(real, true).kind).toBe('integrity');
    expect(classifyEnrollError('SHA-256 mismatch for silero-vad', true).kind).toBe('integrity');
  });

  test('offline: navigator state or network-ish messages', () => {
    expect(classifyEnrollError(new Error('anything'), false).kind).toBe('offline');
    expect(classifyEnrollError(new TypeError('Failed to fetch'), true).kind).toBe('offline');
    expect(classifyEnrollError(new Error('HTTP 503 for model.onnx'), true).kind).toBe('offline');
  });

  test('integrity wins over offline; unknown errors are generic and keep the detail', () => {
    expect(classifyEnrollError(new Error('hash mismatch'), false).kind).toBe('integrity');
    expect(classifyEnrollError(new Error('boom'), true)).toEqual({ kind: 'generic', detail: 'boom' });
  });
});
