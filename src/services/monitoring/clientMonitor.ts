import {
  type LogCategory,
  type LogLevel,
  redactSensitiveString,
  sanitizeLogPayload,
} from './logger';

export interface ClientDiagnosticEvent {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly category: LogCategory;
  readonly message: string;
  readonly context?: Record<string, unknown>;
}

const MAX_BUFFER_SIZE = 50;
const recentEvents: ClientDiagnosticEvent[] = [];

/**
 * Lightweight, privacy-safe client error & diagnostic recorder.
 * Strips tokens, emails, and credentials before recording in a bounded ring buffer.
 * Never prints secrets or attaches third-party paid tracking SDKs by default.
 */
export function recordClientEvent(
  level: LogLevel,
  category: LogCategory,
  message: string,
  context?: Record<string, unknown>,
): ClientDiagnosticEvent {
  const event: ClientDiagnosticEvent = {
    timestamp: new Date().toISOString(),
    level,
    category,
    message: redactSensitiveString(message),
    ...(context
      ? { context: sanitizeLogPayload(context) as Record<string, unknown> }
      : {}),
  };

  recentEvents.push(event);
  if (recentEvents.length > MAX_BUFFER_SIZE) {
    recentEvents.shift();
  }

  if (typeof console !== 'undefined' && level === 'error') {
    console.error(`[UnifiedMusic:${category}] ${event.message}`);
  }

  return event;
}

export function getRecentClientEvents(): readonly ClientDiagnosticEvent[] {
  return [...recentEvents];
}

export function clearClientEvents(): void {
  recentEvents.length = 0;
}
