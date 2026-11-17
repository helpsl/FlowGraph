import type { TraceEvent } from './graph'

// Fan-out for runtime trace events, so a preview or a live host can drive the
// flow editor's flashing without the two knowing about each other.
export interface Tracer {
  emit(e: TraceEvent): void
  subscribe(fn: (e: TraceEvent) => void): () => void
}

export function createTracer(): Tracer {
  const subs = new Set<(e: TraceEvent) => void>()
  return {
    emit: e => subs.forEach(fn => fn(e)),
    subscribe: fn => { subs.add(fn); return () => { subs.delete(fn) } },
  }
}
