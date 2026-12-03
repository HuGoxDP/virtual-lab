// path: src/app/pages/admin/scenario-meta-form/scenario-meta-form-trim.spec.ts
//
// BH1-P3 AC-38 (1): a title saved trimmed by the server must not keep the form dirty after the
// parent's refetch. Comparison is padded-insensitive for `title` only.

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { AdminScenario } from '../../../models/scenario.model';
import { AdminService } from '../../../services/admin.service';
import { ToastService } from '../../../ui/toast/toast.service';
import { adminRow, settle } from '../admin-testing';
import { ScenarioMetaFormComponent } from './scenario-meta-form.component';

const CATEGORIES = [
  { slug: 'physics', label: 'Фізика', icon: 'atom', sortOrder: 10, isVisible: true },
  { slug: 'biology', label: 'Біологія', icon: 'dna', sortOrder: 20, isVisible: true },
];
const CONFIG = { maxArchiveBytes: 1, preview: { maxBytes: 5 * 1024 * 1024, minWidth: 800, aspect: 1.6 } };

describe('ScenarioMetaFormComponent trimmed title', () => {
  let fixture: ComponentFixture<ScenarioMetaFormComponent>;
  let root: HTMLElement;
  let http: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(AdminService).setToken('code');
    TestBed.inject(ToastService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  async function open(scenario: AdminScenario): Promise<void> {
    fixture = TestBed.createComponent(ScenarioMetaFormComponent);
    fixture.componentRef.setInput('scenario', scenario);
    fixture.componentRef.setInput('role', 'moderator');
    root = fixture.nativeElement;
    fixture.detectChanges();
    http.expectOne('/api/categories').flush({ categories: CATEGORIES });
    http.expectOne('/api/config').flush(CONFIG);
    await settle(fixture);
  }

  const title = () => root.querySelector<HTMLInputElement>('#meta-title')!;

  function type(el: HTMLElement, value: string): void {
    (el as HTMLInputElement).value = value;
    el.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('DW-1.1 a padded title is clean once the refetched row holds the trimmed title', async () => {
    await open(adminRow('alpha', { title: 'Альфа' }));
    type(title(), '  Нова назва  ');
    expect(fixture.componentInstance.dirty()).toBe(true);

    // The save trimmed the title; the parent's refetch now carries the trimmed value.
    fixture.componentRef.setInput('scenario', adminRow('alpha', { title: 'Нова назва' }));
    fixture.detectChanges();
    await settle(fixture, 2);

    expect(fixture.componentInstance.dirty()).toBe(false);
    expect(title().value).toBe('Нова назва');
  });

  it('DW-1.2 a genuinely different refetched title stays dirty', async () => {
    await open(adminRow('alpha', { title: 'Альфа' }));
    type(title(), '  Нова назва  ');

    fixture.componentRef.setInput('scenario', adminRow('alpha', { title: 'Зовсім інша' }));
    fixture.detectChanges();
    await settle(fixture, 2);

    expect(fixture.componentInstance.dirty()).toBe(true);
  });
});
