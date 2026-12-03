// path: src/app/pages/viewer/viewer-draft-telemetry.spec.ts
//
// BH1-P3 AC-38 (4): a draft preview is not a student launch and must not open a telemetry session;
// a normal run still opens exactly one.

import { TestBed, ComponentFixture } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import type { PlayerHostOptions, PlayerLoadSource } from 'WebEngineTS/player-host';

import { ScenarioService } from '../../services/scenario.service';
import { TelemetryService } from '../../services/telemetry.service';
import { ViewerComponent } from './viewer.component';

const ITEM = { id: 'solar-system', title: 'Сонячна система', scenarioUrl: '/scenarios/a.zip', manifestUrl: '/a/solar-system.json' };
const HASH = 'ab'.repeat(32);

function makeHost() {
  const host = {
    options: undefined as unknown as PlayerHostOptions,
    container: undefined as unknown as HTMLElement,
    load: vi.fn(async (_s: PlayerLoadSource, _o: { diag: boolean }): Promise<void> => undefined),
    restart: vi.fn(async (): Promise<void> => undefined),
    pause: vi.fn(),
    resume: vi.fn(),
    measure: vi.fn(async (_s: number) => ({ timeToFirstFrameMs: 1, avgFps: 60, gpuMemoryBytes: 1, consoleErrors: 0, engineBuild: '0.1.0' })),
    dispose: vi.fn(),
  };
  return host;
}

function setup(query: Record<string, string>) {
  const host = makeHost();
  const service = {
    fetchScenarioById: vi.fn(async () => ({ ...ITEM })),
    downloadScenarioZip: vi.fn(async () => new ArrayBuffer(2_000_000)),
  };
  const telemetry = { startSession: vi.fn(async (_id: string) => undefined), endSession: vi.fn() };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.spyOn(ViewerComponent as any, 'supportsWebGL2').mockReturnValue(true);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.spyOn(ViewerComponent.prototype as any, 'createPlayerHost').mockImplementation(((container: HTMLElement, options: PlayerHostOptions) => {
    host.container = container;
    host.options = options;
    return host;
  }) as never);

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: ScenarioService, useValue: service },
      { provide: TelemetryService, useValue: telemetry },
      {
        provide: ActivatedRoute,
        useValue: {
          snapshot: { queryParamMap: convertToParamMap(query) },
          paramMap: new BehaviorSubject(convertToParamMap({ id: 'solar-system' })),
        },
      },
    ],
  });
  vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  const fixture = TestBed.createComponent(ViewerComponent);
  fixture.detectChanges();
  return { fixture, telemetry };
}

async function until(fixture: ComponentFixture<ViewerComponent>, check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true));
  fixture.detectChanges();
}
const running = (f: ComponentFixture<ViewerComponent>) => until(f, () => f.componentInstance.state() === 'running');

describe('ViewerComponent telemetry on a draft preview', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('DW-4.1 ?draft= starts no telemetry session', async () => {
    const { fixture, telemetry } = setup({ draft: HASH });
    await running(fixture);
    expect(telemetry.startSession).not.toHaveBeenCalled();
  });

  it('DW-4.1 a normal run starts exactly one telemetry session', async () => {
    const { fixture, telemetry } = setup({});
    await running(fixture);
    expect(telemetry.startSession).toHaveBeenCalledTimes(1);
    expect(telemetry.startSession).toHaveBeenCalledWith('solar-system');
  });
});
