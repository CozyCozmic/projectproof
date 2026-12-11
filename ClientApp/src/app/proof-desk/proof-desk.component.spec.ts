// PURPOSE: Verifies routed Proof Desk shell, User Dashboard, Focused Proof Desk, Queue/History, Admin analytics, and guards.
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '../app.routes';
import { AppUser, ProofFormat, ProofSummary, QueueJobItem, UserSettingsPayload } from '../models/api-contracts';
import { ExportService } from '../services/export.service';
import { ProofApiService } from '../services/proof-api.service';
import { ProofStateService } from '../services/proof-state.service';
import { ProofSyncService } from '../services/proof-sync.service';
import { ProofDeskComponent } from './proof-desk.component';

describe('ProofDeskComponent navigation & admin user activity', () => {
  it('renders sidebar links in order (Dashboard, Workbench, Queue/History, Admin, User Settings) and enforces adminGuard', async () => {
    const adminUser: AppUser = {
      id: 'sam', name: 'Sam', role: 'Admin', active: true,
      createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 1, inputTokens: 100, outputTokens: 50, itemsChecked: 1,
    };
    const proofreader: AppUser = { ...adminUser, id: 'alex', name: 'Alex', role: 'Proofreader' };

    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        { provide: ProofApiService, useValue: { getProofs: () => of([]), getQueue: () => of([]), getUsers: () => of([adminUser, proofreader]) } },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.users.set([adminUser, proofreader]);
    state.selectedUserId.set(adminUser.id);

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/');
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    const topNavLabels = [...desk.querySelectorAll('.left-sidebar-nav-list .sidebar-nav-btn span:first-child')]
      .map((el) => el.textContent?.trim());
    expect(topNavLabels).toEqual(['Dashboard', 'Workbench', 'Queue/History', 'Admin']);
    const bottomLabels = [...desk.querySelectorAll('.left-sidebar-bottom .sidebar-nav-btn span:first-child')]
      .map((el) => el.textContent?.trim());
    expect(bottomLabels).toContain('User Settings');
    expect(desk.querySelector('app-user-dashboard')).not.toBeNull();

    await router.navigateByUrl('/admin');
    await fixture.whenStable();
    expect(router.url).toBe('/admin');
    expect(desk.querySelector('app-admin-dashboard')).not.toBeNull();

    // Switching to non-admin/non-executive hides Admin link and redirects /admin -> /
    state.selectUser(proofreader.id);
    await fixture.whenStable();
    expect(router.url).toBe('/');
    const restrictedNavLabels = [...desk.querySelectorAll('.left-sidebar-nav-list .sidebar-nav-btn span:first-child')]
      .map((el) => el.textContent?.trim());
    expect(restrictedNavLabels).toEqual(['Dashboard', 'Workbench', 'Queue/History']);

    await router.navigateByUrl('/admin');
    await fixture.whenStable();
    expect(router.url).toBe('/');
  });

  it('opens the selected user’s queue and includes proofs outside the dashboard date range', async () => {
    const recentDate = '2026-11-20T12:00:00Z';
    const otherProof: ProofSummary = {
      id: '1',
      jobNumber: '101',
      clientName: 'Other client',
      projectName: 'Other proof',
      createdByUser: 'Sam',
      createdAtUtc: recentDate,
      timeElapsedMs: 100,
      status: 'Done',
    };
    const recentProof = { ...otherProof, id: '2', projectName: 'Recent proof', createdByUser: 'Alex' };
    const olderProof = { ...recentProof, id: '3', projectName: 'Older proof', createdAtUtc: '2026-10-20T12:00:00Z' };
    const alexJob: QueueJobItem = {
      id: 'db-q-1',
      fileName: 'alex.pdf',
      mode: 'standard',
      status: 'queued',
      stageLabel: 'Waiting',
      progressPct: 0,
      submittedBy: 'Alex',
      createdAtUtc: recentDate,
    };
    const samJob = { ...alexJob, id: 'db-q-2', fileName: 'sam.pdf', submittedBy: 'Sam' };
    const sam: AppUser = {
      id: 'sam',
      name: 'Sam',
      role: 'Admin',
      active: true,
      createdAtUtc: recentDate,
      proofsRun: 1,
      inputTokens: 0,
      outputTokens: 0,
      itemsChecked: 0,
    };
    const scopedHistory = new Subject<ProofSummary[]>();

    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        {
          provide: ProofApiService,
          useValue: {
            getQueue: () => of([alexJob, samJob]),
            getProofs: () => of([otherProof, recentProof, olderProof]),
            getProofsByUser: () => scopedHistory,
          },
        },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.users.set([sam, { ...sam, id: 'alex', name: 'Alex', role: 'Proofreader' }]);
    state.selectedUserId.set(sam.id);
    state.hideOtherUsersProofs.set(true);
    state.loadUserHistory();
    state.dateFrom.set('2026-11-01');
    state.proofHistory.set([otherProof, recentProof]);
    state.queueFilterStatus.set('failed');
    state.queueFilterUser.set('Sam');
    state.queueHistoryFilterUser.set('Sam');
    state.searchQuery.set('no match');
    state.selectedProofIds.set([otherProof.id]);

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/admin');
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    desk.querySelector<HTMLButtonElement>('button[aria-label="View proofs for Alex"]')!.click();
    scopedHistory.next([otherProof]);
    await fixture.whenStable();

    const queue = desk.querySelector<HTMLElement>('.queue-screen')!;
    const historyUser = queue.querySelector<HTMLButtonElement>('#history-user-trigger')!;
    expect(historyUser.textContent).toContain('Alex');
    expect(queue.querySelector<HTMLInputElement>('[aria-label="Filter queue by user"]')?.placeholder).toBe('Alex (Proofreader)');
    expect(queue.textContent).toContain('alex.pdf');
    expect(queue.textContent).not.toContain('sam.pdf');
    expect(queue.textContent).toContain('Recent proof');
    expect(queue.textContent).toContain('Older proof');
    expect(queue.textContent).not.toContain('Other proof');
    expect(state.selectedProofIds()).toEqual([]);
    expect(state.queueFilterStatus()).toBe('all');
    expect(state.hideOtherUsersProofs()).toBe(true);

    state.historyPageSize.set(1);
    await fixture.whenStable();
    expect(queue.textContent).toContain('Recent proof');
    expect(queue.textContent).not.toContain('Older proof');

    historyUser.click();
    await fixture.whenStable();
    queue.querySelector<HTMLButtonElement>('#history-user-option-0')!.click();
    await fixture.whenStable();
    expect(queue.textContent).toContain('Other proof');
  });

  it('groups days in the configured time zone and opens or retries items needing attention', async () => {
    const firstProof: ProofSummary = {
      id: '10',
      jobNumber: '101',
      clientName: 'Client',
      projectName: 'Open menu',
      createdByUser: 'Alex',
      createdAtUtc: '2026-12-02T16:00:00Z',
      timeElapsedMs: 10_000,
      status: 'In Progress',
      totalCount: 2,
      fixedCount: 1,
      inputTokens: 30_000,
      outputTokens: 0,
      issueCategories: { Accents: 2 },
    };
    const secondProof: ProofSummary = {
      ...firstProof, id: '11', projectName: 'Proof after UTC midnight',
      createdAtUtc: '2026-12-03T01:00:00Z', timeElapsedMs: 18_000, fixedCount: 2,
    };
    const olderProof: ProofSummary = {
      ...firstProof, id: '12', projectName: 'Older escalation', status: 'Done',
      createdAtUtc: '2026-11-01T12:00:00Z', fixedCount: 2, clientEscalationCount: 1,
    };
    const result: ProofFormat = {
      job: '101', client: 'Client', project: 'Older escalation', proof: '1',
      mustFix: [], consistency: [], clientReview: [], coverPage: [], checked: '',
    };
    const failedJob: QueueJobItem = {
      id: 'db-q-25', fileName: 'failed.pdf', mode: 'standard', status: 'failed',
      stageLabel: 'Failed', progressPct: 15, submittedBy: 'Alex', createdAtUtc: firstProof.createdAtUtc,
    };
    const runningJob: QueueJobItem = {
      ...failedJob, id: 'db-q-26', fileName: 'running.pdf', status: 'analyzing', stageLabel: 'Running',
      startedAtUtc: new Date(Date.now() - 7 * 60_000).toISOString(),
      retryAtUtc: new Date(Date.now() + 8 * 60_000).toISOString(),
    };
    const expiredJob = {
      ...runningJob, id: 'db-q-27', fileName: 'expired.pdf',
      startedAtUtc: new Date(Date.now() - 16 * 60_000).toISOString(),
      retryAtUtc: new Date(Date.now() - 60_000).toISOString(),
    };
    let jobs = [failedJob, runningJob, expiredJob];
    const retryQueueJob = vi.fn((_endpoint: string, id: number) => {
      jobs = jobs.filter((job) => job.id !== `db-q-${id}`);
      return of(undefined);
    });
    const getProofById = vi.fn(() => of({ id: olderProof.id, createdAtUtc: olderProof.createdAtUtc, result }));
    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        { provide: ProofApiService, useValue: {
          getProofs: () => of([firstProof, secondProof, olderProof]),
          getQueue: () => of(jobs),
          getProofById,
          retryQueueJob,
        } },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.stalledThresholdMinutes.set(5);
    state.modelPricingTier.set('sonnet-4.6');
    state.timezoneId.set('America/Los_Angeles');
    state.dateFrom.set('2026-12-02');
    state.dateTo.set('2026-12-02');

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/admin');
    state.loadHistory();
    state.fetchBackendQueue();
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    expect(desk.querySelectorAll('.bar-col')).toHaveLength(1);
    expect(desk.querySelector('.bar-col')?.textContent).toMatch(/2\s*Dec 2/);
    expect(desk.querySelector('.processing-summary')?.textContent).toContain('14s / proof');
    expect(desk.querySelector('.processing-summary')?.textContent).toContain('$0.09 / proof');
    expect(desk.querySelector('.issue-breakdown')?.textContent).toMatch(/Accents\s*4/);
    expect(desk.querySelector('#attention-heading')?.closest('section')?.textContent).toContain('1/2 done');
    expect(desk.querySelector('button[aria-label="Retry running.pdf"]')).toBeNull();

    desk.querySelector<HTMLButtonElement>('button[aria-label="Retry failed.pdf"]')!.click();
    await fixture.whenStable();
    expect(retryQueueJob).toHaveBeenCalledWith(state.apiEndpoint(), 25);
    expect(desk.querySelector('button[aria-label="Retry failed.pdf"]')).toBeNull();
    desk.querySelector<HTMLButtonElement>('button[aria-label="Retry expired.pdf"]')!.click();
    await fixture.whenStable();
    expect(retryQueueJob).toHaveBeenLastCalledWith(state.apiEndpoint(), 27);
    expect(state.activeView()).toBe('dashboard');

    const escalation = [...desk.querySelectorAll<HTMLButtonElement>('.attention-proof')]
      .find((row) => row.textContent?.includes('Older escalation'));
    escalation!.click();
    await fixture.whenStable();
    expect(state.activeView()).toBe('workspace');
    expect(router.url).toBe(`/proof-desk/${olderProof.id}`);
    expect(getProofById).toHaveBeenCalledWith(state.apiEndpoint(), olderProof.id);
  });
});

describe('UserDashboardComponent & Focused ProofDeskWorkspaceComponent', () => {
  it('shows personal stats, token comparison, SVG chart, and only current user proofs on /', async () => {
    const alex: AppUser = {
      id: 'alex', name: 'Alex', role: 'Proofreader', active: true,
      createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 2, inputTokens: 5000, outputTokens: 1000, itemsChecked: 3,
    };
    const sam: AppUser = { ...alex, id: 'sam', name: 'Sam', role: 'Admin' };
    const alexOpen: ProofSummary = {
      id: '21', jobNumber: '201', clientName: 'Bistro', projectName: 'Alex Open Menu', mode: 'prepress',
      submittingUserId: 'alex', createdByUser: 'Alex', createdAtUtc: '2026-12-05T12:00:00Z',
      timeElapsedMs: 12000, status: 'In Progress', fixedCount: 1, totalCount: 4,
      mustFixCount: 3, consistencyCount: 1, clientEscalationCount: 1,
      inputTokens: 4000, outputTokens: 1000,
    };
    const alexDone: ProofSummary = {
      id: '22', jobNumber: '202', clientName: 'Cafe', projectName: 'Alex Done Menu', mode: 'initial',
      submittingUserId: 'alex', createdByUser: 'Alex', createdAtUtc: '2026-12-06T12:00:00Z',
      timeElapsedMs: 10000, status: 'Done', fixedCount: 2, totalCount: 2,
      mustFixCount: 2, consistencyCount: 0, clientEscalationCount: 0,
      inputTokens: 2000, outputTokens: 500,
    };
    const samProof: ProofSummary = {
      id: '23', jobNumber: '203', clientName: 'Grill', projectName: 'Sam Secret Menu',
      submittingUserId: 'sam', createdByUser: 'Sam', createdAtUtc: '2026-12-06T14:00:00Z',
      timeElapsedMs: 10000, status: 'In Progress', fixedCount: 0, totalCount: 5,
      inputTokens: 10000, outputTokens: 2500,
    };
    const detailResult: ProofFormat = {
      job: '201', client: 'Bistro', project: 'Alex Open Menu', proof: '1',
      mustFix: [], consistency: [], clientReview: [], coverPage: [], checked: '',
    };
    const getProofById = vi.fn(() => of({ id: alexOpen.id, createdAtUtc: alexOpen.createdAtUtc, result: detailResult }));

    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        {
          provide: ProofApiService,
          useValue: {
            getProofs: () => of([alexOpen, alexDone, samProof]),
            getProofById,
          },
        },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.users.set([alex, sam]);
    state.selectedUserId.set(alex.id);
    state.userTelemetryRange.set('all');
    state.proofHistory.set([alexOpen, alexDone, samProof]);

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/');
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    const dashboard = desk.querySelector('app-user-dashboard')!;
    expect(dashboard).not.toBeNull();
    expect(dashboard.querySelector('app-proof-upload-launcher')).not.toBeNull();
    // 7,500 user tokens out of 20,000 company tokens = 37.5%
    expect(dashboard.textContent).toContain('37.5%');
    expect(dashboard.textContent).toContain('7,500');
    expect(dashboard.textContent).toContain('20,000');
    // Fix completion: 3 / 6 = 50%
    expect(dashboard.textContent).toContain('50%');
    expect(dashboard.querySelectorAll('.svg-activity-bar')).toHaveLength(2);
    // Only Alex's proofs appear in My Proofs table, with mode badges
    const myProofsText = dashboard.querySelector('.my-proofs-table')?.textContent ?? '';
    expect(myProofsText).toContain('Alex Open Menu');
    expect(myProofsText).toContain('Pre-press');
    expect(myProofsText).toContain('Alex Done Menu');
    expect(myProofsText).toContain('Initial proofread');
    expect(myProofsText).not.toContain('Sam Secret Menu');

    // Filter to Needs fixes and verify status badges do not wrap across lines
    const statusBadge = dashboard.querySelector('.my-proofs-table .status-badge')!;
    expect(getComputedStyle(statusBadge).whiteSpace).toBe('nowrap');
    const needsFixesBtn = [...dashboard.querySelectorAll('.my-proofs-controls button')]
      .find((b) => b.textContent?.includes('Needs fixes')) as HTMLButtonElement;
    needsFixesBtn.click();
    await fixture.whenStable();
    expect(dashboard.querySelector('.my-proofs-table')?.textContent).toContain('Alex Open Menu');
    expect(dashboard.querySelector('.my-proofs-table')?.textContent).not.toContain('Alex Done Menu');

    // Open in Proof Desk navigates to /proof-desk/:id
    const openBtn = dashboard.querySelector<HTMLButtonElement>('.my-proofs-table .toolbar-btn.primary')!;
    openBtn.click();
    await fixture.whenStable();
    expect(router.url).toBe(`/proof-desk/${alexOpen.id}`);
    expect(getProofById).toHaveBeenCalledWith(state.apiEndpoint(), alexOpen.id);
    // Focused Workbench displays proof mode badge, has no inline dropzone/history sidebar, and opens + Upload Proof modal
    const workspace = desk.querySelector('app-proof-desk-workspace')!;
    expect(workspace.querySelector('.results-meta .mode-status-tag')?.textContent?.trim()).toBe('Pre-press');
    expect(workspace.querySelector('aside.sidebar')).toBeNull();
    workspace.querySelector<HTMLButtonElement>('.desk-upload-trigger')!.click();
    await fixture.whenStable();
    expect(workspace.querySelector('.desk-upload-modal app-proof-upload-launcher')).not.toBeNull();
  });

  it('enables Pre-press and Initial proofread mode buttons while keeping Compare menus disabled', async () => {
    const enqueueProof = vi.fn().mockReturnValue(of({ id: 'db-q-55', queueId: 55, status: 'queued', stageLabel: 'Waiting', mode: 'initial' }));
    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        {
          provide: ProofApiService,
          useValue: {
            getProofs: () => of([]),
            getQueue: () => of([]),
            enqueueProof,
          },
        },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/');
    await fixture.whenStable();

    const launcher = (fixture.nativeElement as HTMLElement).querySelector('app-proof-upload-launcher')!;
    const modeButtons = [...launcher.querySelectorAll<HTMLButtonElement>('.mode-tab')];
    const findModeBtn = (label: string) => modeButtons.find((b) => b.textContent?.includes(label))!;

    expect(findModeBtn('Standard proof').disabled).toBe(false);
    expect(findModeBtn('Pre-press (client files)').disabled).toBe(false);
    expect(findModeBtn('Initial proofread').disabled).toBe(false);
    expect(findModeBtn('Compare menus').disabled).toBe(true);

    findModeBtn('Pre-press (client files)').click();
    await fixture.whenStable();
    expect(state.selectedMode()).toBe('prepress');
    expect(findModeBtn('Pre-press (client files)').classList).toContain('active');

    findModeBtn('Initial proofread').click();
    await fixture.whenStable();
    expect(state.selectedMode()).toBe('initial');
    expect(findModeBtn('Initial proofread').classList).toContain('active');

    const file = new File(['%PDF-1.4'], 'initial-menu.pdf', { type: 'application/pdf' });
    state.selectedFiles.set([file]);
    await fixture.whenStable();
    launcher.querySelector<HTMLButtonElement>('.run-proof-btn')!.click();
    await fixture.whenStable();

    expect(enqueueProof).toHaveBeenCalledWith(
      state.apiEndpoint(),
      expect.objectContaining({ file, mode: 'initial' })
    );
  });
});

describe('ProofDeskComponent output and checklist controls', () => {
  const proof: ProofSummary = {
    id: '12', jobNumber: '101', clientName: 'Client', projectName: 'Dinner Menu',
    createdAtUtc: '2026-12-02T12:00:00Z', timeElapsedMs: 1000, status: 'In Progress',
  };
  const row = {
    id: 42, where: 'p2 — Drinks', problem: 'Café*', correction: 'Café au lait', why: 'Use full name',
    confirm: false, check1: true, check2: false, check3: false,
  };
  const result: ProofFormat = {
    job: proof.jobNumber, client: proof.clientName, project: proof.projectName, proof: '1',
    mustFix: [row, { ...row, id: 43, where: 'pp. 3–4', check1: false, check2: true }],
    consistency: [], clientReview: ['Review prices.'], coverPage: [], checked: '',
  };

  async function createDesk(apiMocks = {}, initialUrl = '/proof-desk') {
    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        { provide: ProofApiService, useValue: apiMocks },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl(initialUrl);
    return { fixture, state, router, desk: fixture.nativeElement as HTMLElement };
  }

  it('defaults to Platinum Feel and saves Platinum Dark only for the selected profile', async () => {
    const settings: UserSettingsPayload = {
      theme: 'Dark', notificationsEnabled: true, soundEnabled: true, hideOtherUsersProofs: false,
      timezoneId: 'UTC', defaultProofMode: 'standard',
    };
    const alex: AppUser = {
      id: 'alex', name: 'Alex', role: 'Admin', active: true, createdAtUtc: proof.createdAtUtc,
      proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
    };
    const sam = { ...alex, id: 'sam', name: 'Sam' };
    const lateResponse = new Subject<UserSettingsPayload>();
    const getUserSettings = vi.fn((_endpoint: string, id: string) =>
      of({ ...settings, theme: id === alex.id ? settings.theme : 'legacy value' }),
    );
    const saveUserSettings = vi.fn((_endpoint: string, _id: string, payload: UserSettingsPayload) => {
      settings.theme = payload.theme;
      return of(undefined);
    });
    const { fixture, state, desk } = await createDesk({ getUserSettings, saveUserSettings, getUsers: () => of([alex, sam]) });
    const savedProfile = localStorage.getItem('pd_active_user_id');
    state.selectedUserId.set(alex.id);
    state.loadUsersFromBackend();
    await fixture.whenStable();
    expect(getUserSettings).toHaveBeenCalledWith(state.apiEndpoint(), alex.id);

    const clickButton = async (label: string) => {
      [...desk.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!.click();
      await fixture.whenStable();
    };
    const previewTheme = async (theme: string) => {
      const dropdown = desk.querySelector<HTMLSelectElement>('#pref-theme')!;
      expect(Array.from(dropdown.options, (option) => option.label)).toEqual([
        'Platinum Feel (default)', 'Platinum Dark', 'Claude-Spired',
      ]);
      dropdown.value = theme;
      dropdown.dispatchEvent(new Event('change', { bubbles: true }));
      await fixture.whenStable();
      expect(desk.getAttribute('data-theme')).toBe(theme);
    };

    try {
      expect(desk.getAttribute('data-theme')).toBe('platinum-feel');
      await clickButton('User Settings');
      await previewTheme('claude-spired');
      await clickButton('Cancel');
      expect(desk.getAttribute('data-theme')).toBe('platinum-feel');
      expect(saveUserSettings).not.toHaveBeenCalled();

      await clickButton('User Settings');
      await previewTheme('platinum-dark');
      await clickButton('Save Settings');
      expect(saveUserSettings).toHaveBeenCalledWith(state.apiEndpoint(), alex.id,
        expect.objectContaining({ theme: 'platinum-dark' }));
      expect(desk.querySelector('#pref-theme')).toBeNull();

      getUserSettings.mockReturnValueOnce(lateResponse);
      state.loadUserSettings();
      state.selectUser(sam.id);
      lateResponse.next({ ...settings, theme: 'platinum-dark' });
      await fixture.whenStable();
      expect(desk.getAttribute('data-theme')).toBe('platinum-feel');
      state.selectUser(alex.id);
      await fixture.whenStable();
      expect(desk.getAttribute('data-theme')).toBe('platinum-dark');
    } finally {
      if (savedProfile === null) localStorage.removeItem('pd_active_user_id');
      else localStorage.setItem('pd_active_user_id', savedProfile);
    }
  });

  it('applies the browser-only motion toggle immediately and honors reduced motion', async () => {
    const key = 'pd_animations_enabled';
    const previous = localStorage.getItem(key);
    localStorage.removeItem(key);
    try {
      const { fixture, state, desk } = await createDesk();
      await fixture.whenStable();
      fixture.componentInstance.openUserSettingsModal();
      await fixture.whenStable();
      const motion = desk.querySelector<HTMLInputElement>('#pref-animations')!;
      expect(motion.checked).toBe(true);
      motion.click();
      await fixture.whenStable();
      expect(desk.classList.contains('motion-off')).toBe(true);
      expect(localStorage.getItem(key)).toBe('false');

      motion.click();
      await fixture.whenStable();
      expect(desk.classList.contains('motion-off')).toBe(false);
      state.prefersReducedMotion.set(true);
      await fixture.whenStable();
      expect(motion.disabled).toBe(true);
      expect(desk.classList.contains('motion-off')).toBe(true);
      expect(localStorage.getItem(key)).toBe('true');
    } finally {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  it('searches the history filters and sorts completion on the Queue/History route', async () => {
    const { fixture, state, desk } = await createDesk({}, '/proof-queue');
    const users: AppUser[] = [{
      id: 'alex', name: 'Alex', role: 'Admin', active: true, createdAtUtc: proof.createdAtUtc,
      proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
    }];
    state.users.set(users);
    state.selectedUserId.set(users[0].id);
    const dinner = { ...proof, createdByUser: 'Alex', mode: 'standard', fixedCount: 0, totalCount: 3 };
    const lunch = {
      ...proof, id: '13', projectName: 'Lunch Menu', clientName: 'Café', createdByUser: 'Sam',
      proofMode: 'compare', fixedCount: 3, totalCount: 3,
    };
    state.proofHistory.set([dinner, lunch]);
    await fixture.whenStable();

    const header = desk.querySelector('.queue-history-header')!;
    const toolbar = header.querySelector('.history-controls-row')!;
    expect(getComputedStyle(header).display).toBe('grid');
    expect(header.firstElementChild?.textContent).toContain('History (2)');
    expect(header.firstElementChild?.nextElementSibling).toBe(toolbar);
    const myJobs = [...toolbar.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'My Jobs')!;
    myJobs.click();
    await fixture.whenStable();
    expect(state.selectedProofIds()).toEqual([dinner.id]);
    expect(toolbar.textContent).toContain('Delete Selected (1)');
    expect(desk.querySelector('.history-row-actions')?.textContent).toContain('Settings');
    const clear = [...toolbar.querySelectorAll('button')].find((button) => button.textContent?.includes('Clear (1)'))!;
    clear.click();
    await fixture.whenStable();
    expect(header.firstElementChild?.nextElementSibling).toBe(toolbar);
    expect(state.selectedProofIds()).toEqual([]);

    const select = async (id: string, query: string) => {
      const trigger = desk.querySelector<HTMLButtonElement>(`#${id}-trigger`)!;
      trigger.click();
      await fixture.whenStable();
      const search = desk.querySelector<HTMLInputElement>(`#${id}-search`)!;
      expect(document.activeElement).toBe(search);
      search.value = query;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      expect(desk.querySelectorAll(`#${id}-options [role="option"]`)).toHaveLength(1);
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await fixture.whenStable();
      expect(document.activeElement).toBe(trigger);
      return trigger.textContent;
    };

    expect(await select('history-user', 'sam')).toContain('Sam');
    expect(state.queueHistoryFilterUser()).toBe('Sam');
    expect(desk.querySelector('.queue-screen .history-list')?.textContent).not.toContain('Dinner Menu');
    await select('history-user', 'all users');
    expect(await select('history-type', 'comp')).toContain('compare');
    expect(desk.querySelector('.queue-screen .history-list')?.textContent).not.toContain('Dinner Menu');
    await select('history-type', 'all job types');
    expect(await select('history-client', 'caf')).toContain('Café');
    expect(desk.querySelector('.queue-screen .history-list')?.textContent).not.toContain('Dinner Menu');
    expect(await select('history-size', '50')).toContain('Show: 50');
    expect(state.historyPageSize()).toBe(50);
    expect(await select('history-size', 'all')).toContain('Show: All');
    expect(state.historyPageSize()).toBe(0);
    await select('history-client', 'all clients');
    expect(await select('history-sort', 'high to low')).toContain('Completion: high to low');
    expect(desk.querySelector('.queue-screen .history-list .status-badge')?.classList).toContain('done');
    expect(await select('history-sort', 'low to high')).toContain('Completion: low to high');
    expect(desk.querySelector('.queue-screen .history-list .status-badge')?.classList).toContain('completion-low');
  });

  it('runs all four corrections-sheet exports from a single menu', async () => {
    const { fixture, state, desk } = await createDesk();
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    const exporter = TestBed.inject(ExportService);
    const print = vi.spyOn(exporter, 'openPrintablePdfReport').mockImplementation(() => {});
    const indesign = vi.spyOn(exporter, 'downloadInDesignJsxScript').mockReturnValue({ count: 2 });
    const csv = vi.spyOn(exporter, 'downloadProofCsv').mockImplementation(() => {});
    await fixture.whenStable();

    const trigger = desk.querySelector<HTMLButtonElement>('#sheet-export-trigger')!;
    const labels = ['Client report (PDF)', 'Download PDF', 'Export InDesign (.jsx)', 'Download CSV'];
    for (const label of labels) {
      trigger.click();
      await fixture.whenStable();
      const choices = [...desk.querySelectorAll<HTMLButtonElement>('#sheet-export-options [role="option"]')];
      expect(choices.map((option) => option.querySelector('span')?.textContent)).toEqual(labels);
      choices.find((option) => option.querySelector('span')?.textContent === label)!.click();
      await fixture.whenStable();
    }
    expect(print).toHaveBeenNthCalledWith(1, result, expect.objectContaining({ clientOnly: true }));
    expect(print).toHaveBeenNthCalledWith(2, result, expect.objectContaining({ clientOnly: false }));
    expect(indesign).toHaveBeenCalledExactlyOnceWith(result);
    expect(csv).toHaveBeenCalledExactlyOnceWith(result);
    expect(desk.querySelector('.sheet-export-feedback')?.textContent).toContain('Downloaded .jsx (2 rules)');

    const clearSheet = [...desk.querySelectorAll('.sheet-toolbar button')]
      .find((button) => button.textContent?.trim() === 'Clear Sheet') as HTMLButtonElement;
    clearSheet.click();
    await fixture.whenStable();
    expect(desk.querySelector('.instructions')?.textContent).toContain('How it works');
    expect(desk.querySelector('#sheet-export-trigger')).toBeNull();
    expect(document.activeElement).toBe(desk.querySelector('.instructions h2'));
  });

  it('searches queue exports by keyboard and waits for the requested PDF proof', async () => {
    const other = { ...proof, id: '11', projectName: 'Other Menu' };
    const detail = new Subject<{ id: string; result: ProofFormat; createdAtUtc: string }>();
    const getProofById = vi.fn(() => detail);
    const { fixture, state, desk } = await createDesk({ getProofById }, '/proof-queue');
    state.proofHistory.set([other, proof]);
    state.selectedProofIds.set([proof.id]);
    state.activeProofId.set(other.id);
    state.proofResult.set({ ...result, project: other.projectName });
    const printTab = { document: { body: {} }, close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(printTab);
    const print = vi.spyOn(TestBed.inject(ExportService), 'openPrintablePdfReport').mockImplementation(() => {});
    try {
      await fixture.whenStable();
      const trigger = desk.querySelector<HTMLButtonElement>('#history-export-trigger')!;
      trigger.click();
      await fixture.whenStable();
      const search = desk.querySelector<HTMLInputElement>('#history-export-search')!;
      expect(document.activeElement).toBe(search);
      expect(desk.querySelector('#history-export-options')?.textContent).toContain('1 row');
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      await fixture.whenStable();
      expect(search.getAttribute('aria-activedescendant')).toBe('history-export-option-1');
      search.value = 'pdf';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await fixture.whenStable();
      expect(desk.querySelectorAll('#history-export-options [role="option"]')).toHaveLength(1);
      expect(desk.querySelector('#history-export-options')?.textContent).toContain('Dinner Menu');
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(getProofById).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), proof.id);
      expect(print).not.toHaveBeenCalled();

      detail.next({ id: proof.id, result, createdAtUtc: proof.createdAtUtc });
      await fixture.whenStable();
      expect(print).toHaveBeenCalledExactlyOnceWith(result, expect.objectContaining({
        clientOnly: false, fixedIssuesCount: 1, totalIssuesCount: 2,
      }), printTab);
      expect(state.activeProofId()).toBe(other.id);
      expect(document.activeElement).toBe(trigger);
      trigger.click();
      await fixture.whenStable();
      desk.querySelector<HTMLInputElement>('#history-export-search')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await fixture.whenStable();
      expect(desk.querySelector('#history-export-popup')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      state.selectedProofIds.set(['not-visible']);
      await fixture.whenStable();
      expect(trigger.disabled).toBe(true);
    } finally {
      print.mockRestore();
      open.mockRestore();
    }
  });

  it('hides only Done rows, preserves row numbers and progress, and copies the whole sheet in each format', async () => {
    const { fixture, state, desk } = await createDesk();
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const findButton = (label: string) => [...desk.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === label)!;
    try {
      await fixture.whenStable();
      findButton('Hide resolved items').click();
      await fixture.whenStable();
      expect(desk.querySelectorAll('.corrections-table tbody tr')).toHaveLength(1);
      expect(desk.querySelector('.corrections-table tbody .col-num')?.textContent).toBe('2');
      expect(desk.querySelector('.fixed-counter-text')?.textContent).toContain('1 / 2 fixed');

      desk.querySelector<HTMLButtonElement>('[aria-label="Copy Must Fix row 2"]')!.click();
      await fixture.whenStable();
      expect(writeText.mock.lastCall?.[0]).toContain('Pages: 3–4');
      expect(writeText.mock.lastCall?.[0]).not.toContain('p2');
      expect(desk.querySelector('.copy-row-btn')?.textContent).toContain('Copied!');

      for (const [option, prefix] of [
        ['Plain Text', '#1'], ['Markdown checklist', '- [x]'], ['Slack', '• #1'], ['Teams', '• #1'],
      ]) {
        desk.querySelector<HTMLButtonElement>('#copy-sheet-trigger')!.click();
        await fixture.whenStable();
        const entry = [...desk.querySelectorAll<HTMLButtonElement>('#copy-sheet-options button')]
          .find((button) => button.querySelector('span')?.textContent === option);
        entry!.click();
        await fixture.whenStable();
        const copied = writeText.mock.lastCall?.[0];
        expect(copied).toContain(prefix);
        expect(copied).toContain('Dinner Menu');
        expect(copied).toContain('Pages: 2, 3–4');
        expect(copied).toContain('Drinks');
      }

      writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
      desk.querySelector<HTMLButtonElement>('[aria-label="Copy Must Fix row 2"]')!.click();
      await fixture.whenStable();
      expect(desk.querySelector('[role="alert"]')?.textContent).toContain('Could not copy to the clipboard');
      expect(desk.querySelector('.copy-row-btn')?.textContent).not.toContain('Copied!');

      findButton('1 done').click();
      await fixture.whenStable();
      expect(state.hideResolved()).toBe(false);
      expect(desk.querySelector('.corrections-table tbody .col-num')?.textContent).toBe('1');
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('toggles the highlighted checkbox with Space after arrow navigation from outside the sheet', async () => {
    const patchProofItem = vi.fn(() => of(undefined));
    const { fixture, state, desk } = await createDesk({ patchProofItem, getProofs: () => of([]) });
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    await fixture.whenStable();

    const press = (key: string, repeat = false) => {
      const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event;
    };

    [...desk.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Clear Sheet')!.focus();
    press('ArrowDown');
    press('ArrowRight');
    expect(document.activeElement).toBe(desk.querySelector('.shortcut-active-cell'));
    expect(press(' ').defaultPrevented).toBe(true);
    press(' ', true);
    expect(patchProofItem).toHaveBeenCalledExactlyOnceWith(
      state.apiEndpoint(), proof.id, expect.objectContaining({ itemId: 42, check2: true }),
    );
    await fixture.whenStable();

    (document.activeElement as HTMLElement).blur();
    press('ArrowDown');
    expect(press(' ').defaultPrevented).toBe(true);
    expect(patchProofItem).toHaveBeenLastCalledWith(
      state.apiEndpoint(), proof.id, expect.objectContaining({ itemId: 43, check2: false }),
    );
  });

  it('asks before resetting the saved proof', async () => {
    const { fixture, state, desk } = await createDesk();
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const reset = vi.spyOn(state, 'resetCheckboxes').mockResolvedValue();
    try {
      await fixture.whenStable();
      const trigger = [...desk.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Reset all checkboxes'))!;
      trigger.click();
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Dinner Menu (Job #101)'));
      expect(reset).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      trigger.click();
      expect(reset).toHaveBeenCalledOnce();
    } finally {
      confirm.mockRestore();
    }
  });

  it('shows tooltips only after 500 ms and cancels quick passes and pending tooltips', async () => {
    const { fixture, state, desk } = await createDesk();
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    await fixture.whenStable();
    const exportButton = desk.querySelector<HTMLButtonElement>('#sheet-export-trigger')!;
    const copyButton = desk.querySelector<HTMLButtonElement>('#copy-sheet-trigger')!;
    const tooltip = () => desk.querySelector('[role="tooltip"]')?.textContent;
    vi.useFakeTimers();
    try {
      exportButton.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      vi.advanceTimersByTime(499);
      fixture.detectChanges();
      expect(tooltip()).toBeUndefined();
      exportButton.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: copyButton }));
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(tooltip()).toBeUndefined();

      copyButton.focus();
      vi.advanceTimersByTime(500);
      fixture.detectChanges();
      expect(tooltip()).toContain('Copy the whole sheet');
      copyButton.blur();
      fixture.detectChanges();
      expect(tooltip()).toBeUndefined();

      exportButton.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      window.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(500);
      fixture.detectChanges();
      expect(tooltip()).toBeUndefined();

      exportButton.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
      exportButton.click();
      vi.advanceTimersByTime(500);
      fixture.detectChanges();
      expect(desk.querySelector('#sheet-export-popup')).not.toBeNull();
      expect(tooltip()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders AI Configuration tab in Admin and wires Refresh Key, Save Prompt, and Schema Presets', async () => {
    const adminUser: AppUser = {
      id: 'sam', name: 'Sam', role: 'Admin', active: true,
      createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
    };
    const aiConfigPayload = {
      activeConnectionId: 'default',
      provider: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-sonnet-5-5',
      hasApiKey: true,
      apiKeyMask: 'sk-a...9999',
      requiresApiKey: true,
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 3,
      outputCostPerMillion: 15,
      lastVerifiedAtUtc: null,
      lastVerifyStatus: 'valid' as const,
      lastVerifyMessage: 'Connected to Anthropic API',
      availableModels: [
        'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-opus-4-6',
        'claude-opus-4-7', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101',
        'claude-sonnet-4-5', 'claude-sonnet-4-6', 'claude-sonnet-5-5',
      ],
      connections: [
        {
          id: 'default', name: 'Primary Connection', provider: 'anthropic' as const,
          baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-5-5', authType: 'api-key',
          hasApiKey: true, apiKeyMask: 'sk-a...9999', requiresApiKey: true, maxOutputTokens: 16384,
          temperature: null, inputCostPerMillion: 3, outputCostPerMillion: 15, lastVerifiedAtUtc: null,
          lastVerifyStatus: 'valid' as const, lastVerifyMessage: 'Connected', availableModels: ['claude-sonnet-5-5'],
          isActive: true,
        },
        {
          id: 'openai-test', name: 'OpenAI Test', provider: 'openai' as const,
          baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4.1', authType: 'api-key',
          hasApiKey: true, apiKeyMask: 'sk-o...1234', requiresApiKey: true, maxOutputTokens: 16384,
          temperature: null, inputCostPerMillion: 2, outputCostPerMillion: 8, lastVerifiedAtUtc: null,
          lastVerifyStatus: 'valid' as const, lastVerifyMessage: 'Connected', availableModels: ['gpt-4.1'],
          isActive: false,
        },
      ],
      activeSchemaPresetId: 'standard-proof',
      activeSchemaJson: '{\n  "type": "object"\n}',
      prompts: [
        { mode: 'standard', label: 'Standard Proof', effectivePrompt: 'Standard rules text', defaultPrompt: 'Standard rules text', isCustomized: false },
      ],
      schemaPresets: [
        { id: 'standard-proof', name: 'Standard Menu Proof', description: 'Full schema', isBuiltIn: true, schemaJson: '{\n  "type": "object"\n}' },
        { id: 'compact-local', name: 'Compact / Local Models', description: 'Relaxed schema', isBuiltIn: true, schemaJson: '{\n  "type": "object",\n  "additionalProperties": true\n}' },
      ],
    };
    const getAiConfig = vi.fn().mockReturnValue(of(aiConfigPayload));
    const testAiConnection = vi.fn().mockReturnValue(of({
      valid: true, status: 'valid' as const, message: 'Verified live',
      checkedAtUtc: '2026-12-11T12:00:00Z', latencyMs: 42, models: ['claude-sonnet-5-5'],
    }));
    const saveAiPrompt = vi.fn().mockReturnValue(of([
      { ...aiConfigPayload.prompts[0], effectivePrompt: 'Edited rules', isCustomized: true },
    ]));
    const saveAiConfig = vi.fn().mockReturnValue(of({
      ...aiConfigPayload, activeSchemaPresetId: 'compact-local',
    }));
    const activateAiConnection = vi.fn().mockReturnValue(of(aiConfigPayload));
    const resetAiConfig = vi.fn().mockReturnValue(of(aiConfigPayload));

    TestBed.configureTestingModule({
      imports: [ProofDeskComponent],
      providers: [
        provideRouter(routes),
        {
          provide: ProofApiService,
          useValue: {
            getProofs: () => of([]),
            getQueue: () => of([]),
            getUsers: () => of([adminUser]),
            getAiConfig,
            testAiConnection,
            saveAiPrompt,
            saveAiConfig,
            activateAiConnection,
            resetAiConfig,
            saveSettings: () => of(undefined),
          },
        },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });

    const state = TestBed.inject(ProofStateService);
    const router = TestBed.inject(Router);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.users.set([adminUser]);
    state.selectedUserId.set(adminUser.id);

    const fixture = TestBed.createComponent(ProofDeskComponent);
    await router.navigateByUrl('/admin');
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    const aiTabBtn = [...desk.querySelectorAll<HTMLButtonElement>('.subnav-tab')].find((b) =>
      b.textContent?.includes('AI Configuration'))!;
    aiTabBtn.click();
    await fixture.whenStable();

    expect(getAiConfig).toHaveBeenCalled();
    expect(desk.textContent).toContain('Model Provider & API Connection');
    expect(desk.textContent).toContain('Model System Prompts');
    expect(desk.textContent).toContain('Output Schema & Presets');
    // Verify Show/Hide button was removed and all models (beyond 10) including claude-sonnet-5-5 render.
    expect([...desk.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Show')).toBe(false);
    expect(desk.querySelector<HTMLInputElement>('#ai-api-key')?.type).toBe('password');
    expect(desk.textContent).toContain('claude-sonnet-5-5');
    expect(desk.textContent).toContain('Link OpenRouter (OAuth)');

    const openAiProfileBtn = [...desk.querySelectorAll<HTMLButtonElement>('.ai-connection-select-btn')].find((b) =>
      b.textContent?.includes('OpenAI Test'))!;
    openAiProfileBtn.click();
    await fixture.whenStable();
    expect(activateAiConnection).toHaveBeenCalledWith(state.apiEndpoint(), 'openai-test');

    const refreshBtn = [...desk.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Refresh Key'))!;
    refreshBtn.click();
    await fixture.whenStable();
    expect(testAiConnection).toHaveBeenCalled();

    const savePromptBtn = [...desk.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Save Prompt on Server'))!;
    savePromptBtn.click();
    await fixture.whenStable();
    expect(saveAiPrompt).toHaveBeenCalledWith(state.apiEndpoint(), 'standard', {
      promptText: 'Standard rules text',
      resetToDefault: false,
    });

    const loadPresetBtn = [...desk.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.trim() === 'Load Preset')!;
    loadPresetBtn.click();
    await fixture.whenStable();
    expect(saveAiConfig).toHaveBeenCalledWith(
      state.apiEndpoint(),
      expect.objectContaining({ activeSchemaPresetId: 'compact-local' })
    );

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const resetBtn = [...desk.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('Reset Configuration'))!;
      resetBtn.click();
      await fixture.whenStable();
      expect(confirmSpy).toHaveBeenCalled();
      expect(resetAiConfig).toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }
  });
});
