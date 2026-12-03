// path: src/app/services/telemetry.service.ts

import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';

const CLIENT_ID_KEY = 'vlClientId';

/**
 * Anonymous "a scenario was opened" reporting.
 *
 * No identity model: the client id is a random UUID kept in `localStorage`
 * purely so repeat visits from one browser can be told apart from many
 * browsers. Nothing here is tied to a person, and a cleared browser is simply
 * a new client.
 *
 * Failures are swallowed by design — telemetry must never break playback.
 */
@Injectable({ providedIn: 'root' })
export class TelemetryService {

  private readonly http = inject(HttpClient);

  private sessionId: string | null = null;

  private get clientId(): string {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  }

  /**
   * The highest start issued so far. A start's response that arrives after a newer start, or after
   * an `endSession` while it was still in flight, must end its own session rather than store it.
   */
  private startToken = 0;
  /** Starts still awaiting their POST; a response that lands after a requested end is ended on the spot. */
  private inFlight = 0;
  /** Set by `endSession` while a start is still in flight, so its late response ends its session. */
  private endRequested = false;

  /**
   * Opens a session; a previous one is closed first.
   *
   * If `endSession` runs while the POST is still in flight (`sessionId` is null, nothing yet to close),
   * it cannot end what it has not stored — it records the request, and the response that arrives is
   * ended on the spot instead of kept open.
   */
  async startSession(scenarioId: string): Promise<void> {
    this.endSession();
    const token = ++this.startToken;
    this.endRequested = false;
    this.inFlight++;

    try {
      const response = await firstValueFrom(
        this.http.post<{ sessionId: string }>('/api/telemetry/session', {
          scenarioId,
          clientId: this.clientId,
        })
      );
      const id = response.sessionId;
      // A newer start superseded this one, or an end was requested while it was in flight:
      // the session it just opened is closed at once, not left dangling.
      if (token !== this.startToken || this.endRequested) this.sendEnd(id);
      else this.sessionId = id;
    } catch {
      this.sessionId = null;
    } finally {
      this.inFlight--;
    }
  }

  /**
   * Closes the open session, if any.
   *
   * Uses `sendBeacon` so the request survives page unload — a `fetch` issued
   * from `pagehide` is routinely cancelled. Falls back to `fetch(keepalive)`
   * where `sendBeacon` is unavailable.
   */
  endSession(): void {
    if (this.sessionId === null && this.inFlight > 0) {
      // A start is still awaiting its POST; when it lands it will end its own session.
      this.endRequested = true;
      return;
    }
    const sessionId = this.sessionId;
    if (!sessionId) return;
    this.sessionId = null;
    this.sendEnd(sessionId);
  }

  /**
   * Fires the end request for one session id. Uses `sendBeacon` so it survives page unload; falls
   * back to `fetch(keepalive)` where that is unavailable. Never throws.
   */
  private sendEnd(sessionId: string): void {
    const url = `/api/telemetry/session/${encodeURIComponent(sessionId)}/end`;

    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon(url, new Blob([], { type: 'text/plain' }));
      } else {
        void fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
      }
    } catch {
      // Telemetry is never allowed to surface an error to the student.
    }
  }
}
