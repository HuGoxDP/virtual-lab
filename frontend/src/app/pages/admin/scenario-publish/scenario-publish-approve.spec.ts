// path: src/app/pages/admin/scenario-publish/scenario-publish-approve.spec.ts
//
// BH1-P3 AC-38 (2): an approve carries the version the moderator reviewed; every other action
// keeps the body it had.

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, TestRequest, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import { AdminRole } from '../../../models/admin.model';
import { AdminScenario } from '../../../models/scenario.model';
import { AdminService } from '../../../services/admin.service';
import { ToastService } from '../../../ui/toast/toast.service';
import { adminRow, settle } from '../admin-testing';
import { ScenarioPublishComponent } from './scenario-publish.component';

describe('ScenarioPublishComponent approve payload', () => {
  let fixture: ComponentFixture<ScenarioPublishComponent>;
  let root: HTMLElement;
  let http: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(AdminService).setToken('code');
    TestBed.inject(ToastService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function open(scenario: AdminScenario, role: AdminRole): Promise<void> {
    fixture = TestBed.createComponent(ScenarioPublishComponent);
    fixture.componentRef.setInput('scenario', scenario);
    fixture.componentRef.setInput('role', role);
    root = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne('/api/scenarios/alpha/history').flush([]);
    await settle(fixture);
  }

  const action = (name: string) => root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;

  /** Presses an action and answers its POST plus the history reload that follows. */
  async function press(name: string): Promise<TestRequest> {
    action(name).click();
    const req = http.expectOne(`/api/scenarios/alpha/${name}`);
    req.flush({ id: 'alpha', status: 'review', isPublished: false, moderatorNote: null, submittedAt: null });
    await settle(fixture, 2);
    http.expectOne('/api/scenarios/alpha/history').flush([]);
    await settle(fixture);
    return req;
  }

  it('DW-2.1 approve sends the reviewed currentVersion id', async () => {
    await open(adminRow('alpha', { status: 'review', currentVersion: { id: 7, sha256: 'a'.repeat(64), bytes: 1, checked: true, checks: { errors: 0, warnings: 0 } } }), 'moderator');
    const req = await press('approve');
    expect(req.request.body).toEqual({ versionId: 7 });
  });

  it('DW-2.1 approve without a currentVersion sends an empty body', async () => {
    await open(adminRow('alpha', { status: 'review', currentVersion: null }), 'moderator');
    const req = await press('approve');
    expect(req.request.body).toEqual({});
  });

  it('DW-2.1 submit keeps its empty body', async () => {
    await open(adminRow('alpha', { status: 'draft' }), 'author');
    const req = await press('submit');
    expect(req.request.body).toEqual({});
  });

  it('DW-2.1 reject keeps only its note', async () => {
    await open(adminRow('alpha', { status: 'review' }), 'moderator');
    const note = root.querySelector<HTMLTextAreaElement>('#reject-note')!;
    note.value = '  Додайте опис  ';
    note.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const req = await press('reject');
    expect(req.request.body).toEqual({ note: 'Додайте опис' });
  });
});
