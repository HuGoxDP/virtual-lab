// path: src/app/services/telemetry-inflight.spec.ts
//
// BH1-P3 AC-38 (3): a session start still in flight when the viewer ends telemetry must be closed
// when its POST resolves, exactly once; overlapping starts must not leak a session.

import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { TelemetryService } from './telemetry.service';

describe('TelemetryService in-flight start', () => {
  let service: TelemetryService;
  let http: HttpTestingController;
  let beacons: string[];

  beforeEach(() => {
    localStorage.clear();
    beacons = [];

    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      writable: true,
      value: (url: string) => {
        beacons.push(url);
        return true;
      },
    });

    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(TelemetryService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  const endUrl = (id: string) => `/api/telemetry/session/${encodeURIComponent(id)}/end`;

  it('DW-3.1 ends a session whose start was still in flight when the viewer left', async () => {
    const pending = service.startSession('solar-system');
    const req = http.expectOne('/api/telemetry/session');

    service.endSession(); // nothing stored yet: the request must be remembered
    expect(beacons).toEqual([]);

    req.flush({ sessionId: 'late' });
    await pending;

    expect(beacons).toEqual([endUrl('late')]);
  });

  it('DW-3.2 overlapping starts end the older one once and keep only the newest', async () => {
    const first = service.startSession('solar-system');
    const second = service.startSession('solar-system');

    const [req1, req2] = http.match('/api/telemetry/session');
    req1.flush({ sessionId: 'older' });
    req2.flush({ sessionId: 'newest' });
    await Promise.all([first, second]);

    expect(beacons).toEqual([endUrl('older')]); // the superseded start ended itself

    service.endSession();
    expect(beacons).toEqual([endUrl('older'), endUrl('newest')]); // and the newest was kept
  });

  it('DW-3.2 a normal start and end sends exactly one beacon', async () => {
    const pending = service.startSession('solar-system');
    http.expectOne('/api/telemetry/session').flush({ sessionId: 'normal' });
    await pending;

    service.endSession();
    expect(beacons).toEqual([endUrl('normal')]);
  });

  it('DW-3.1 a failed start sends no beacon', async () => {
    const pending = service.startSession('solar-system');
    http.expectOne('/api/telemetry/session').flush('nope', { status: 500, statusText: 'Server Error' });
    await pending;

    service.endSession();
    expect(beacons).toEqual([]);
  });
});
