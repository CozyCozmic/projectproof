// PURPOSE: Exercises queue progress, persisted checkboxes, dashboard counts, and changelog state.
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangelogItem, ProofDetailResponse, ProofFormat, ProofSession, ProofSummary, QueueJobItem } from '../models/api-contracts';
import { ProofApiService } from './proof-api.service';
import { completionBadge, ProofStateService } from './proof-state.service';
import { ProofSyncService } from './proof-sync.service';

describe('ProofStateService changelog', () => {
  const activeUserKey = 'pd_active_user_id';
  const seenKey = 'pd_seen_changelog_test-user';

  afterEach(() => {
    localStorage.removeItem(activeUserKey);
    localStorage.removeItem(seenKey);
  });

  it('clears the unread indicator on dismissal and restores it for a newer publication', () => {
    localStorage.setItem(activeUserKey, 'test-user');
    const entry: ChangelogItem = {
      id: 10,
      versionTag: 'v1.0.1',
      title: 'Release notes',
      category: 'Feature',
      summaryNotes: 'A new feature',
      createdBy: 'Admin',
      createdAtUtc: '2026-12-02T12:00:00Z',
    };
    const getChangelog = vi.fn().mockReturnValue(of([entry]));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: { getChangelog } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });

    const state = TestBed.inject(ProofStateService);
    state.loadChangelog();
    expect(state.hasUnreadChangelog()).toBe(true);

    state.closeChangelogModal();
    expect(state.isChangelogModalOpen()).toBe(false);
    expect(state.hasUnreadChangelog()).toBe(false);
    expect(localStorage.getItem(seenKey)).toBe('10');

    const reloaded = TestBed.runInInjectionContext(() => new ProofStateService());
    reloaded.loadChangelog();
    expect(reloaded.hasUnreadChangelog()).toBe(false);
    expect(reloaded.isChangelogModalOpen()).toBe(false);

    getChangelog.mockReturnValue(of([{ ...entry, id: 11, versionTag: 'v1.0.2' }, entry]));
    reloaded.loadChangelog();
    expect(reloaded.hasUnreadChangelog()).toBe(true);
    expect(reloaded.isChangelogModalOpen()).toBe(true);
  });
});

describe('ProofStateService checkbox telemetry', () => {
  it('uses date-scoped correction counts, refreshes from saved state, and rolls back failing edits', () => {
    const proof: ProofSummary = {
      id: '12', jobNumber: '101', clientName: 'Client', projectName: 'Menu',
      createdAtUtc: '2026-12-02T12:00:00Z', createdByUser: 'Alex', timeElapsedMs: 14000,
      status: 'In Progress', totalCount: 1, fixedCount: 0,
    };
    const result: ProofFormat = {
      job: '101', client: 'Client', project: 'Menu', proof: '1',
      mustFix: [
        { id: 42, where: 'p1', problem: '?', correction: 'Price', why: 'Missing price',
          confirm: false, check1: false, check2: false, check3: false },
      ],
      consistency: [], clientReview: [], coverPage: [], checked: '',
    };
    let savedProof = proof;
    const save = new Subject<void>();
    const failedSave = new Subject<void>();
    const patchProofItem = vi.fn()
      .mockReturnValueOnce(save)
      .mockReturnValueOnce(failedSave);
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {
          getProofs: () => of([savedProof, { ...proof, id: '9', createdAtUtc: '2026-11-01T12:00:00Z', fixedCount: 1 }]),
          patchProofItem,
        } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.users.set([{
      id: 'alex', name: 'Alex', role: 'Proofreader', active: true, createdAtUtc: proof.createdAtUtc,
      proofsRun: 20, inputTokens: 1_000, outputTokens: 1_000, itemsChecked: 99,
    }]);
    state.dateFrom.set('2026-12-02');
    state.timezoneId.set('UTC');
    state.activeProofId.set(proof.id);
    state.proofResult.set(result);
    state.loadHistory();

    expect(state.dashboardStats().totalFixed).toBe(0);
    expect(state.personLeaderboard()[0].fixed).toBe(0);

    state.toggleCheckbox('mustFix', 0, 'check1');
    expect(state.dashboardStats().tickedPct).toBe(100);
    expect(state.personLeaderboard()[0].fixed).toBe(1);
    expect(state.dashboardAttention().openProofs.map((item) => item.id)).not.toContain(proof.id);
    expect(patchProofItem.mock.calls[0][2]).toMatchObject({ itemId: 42, check1: true });
    expect(patchProofItem.mock.calls[0][2]).not.toHaveProperty('check3');

    // An analytics refresh in the middle of the write must not erase the optimistic tick.
    state.loadHistory();
    expect(state.dashboardStats().totalFixed).toBe(1);
    savedProof = { ...proof, fixedCount: 1, status: 'Done' };
    save.complete();
    state.loadHistory();
    expect(state.dashboardStats().totalFixed).toBe(1);

    state.toggleCheckbox('mustFix', 0, 'check1');
    expect(state.dashboardStats().totalFixed).toBe(0);
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      failedSave.error(new Error('Write failed'));
      expect(state.proofResult()?.mustFix[0].check1).toBe(true);
      expect(state.dashboardStats().totalFixed).toBe(1);
      expect(state.personLeaderboard()[0].fixed).toBe(1);
      expect(state.actionError()).toContain('Could not save');
    } finally {
      logError.mockRestore();
    }

    state.applyRemoteItemPatch({ proofId: proof.id, section: 'mustFix', index: 0, itemId: 42, check3: true });
    expect(state.dashboardAttention().escalatedProofs.map((item) => item.id)).toContain(proof.id);
    expect(state.dashboardStats().totalFixed).toBe(1);
  });
});

describe('ProofStateService workspace queue', () => {
  it('follows SignalR and poll stages for the submitted job, then opens its saved proof', () => {
    const createdAtUtc = '2026-12-02T12:00:00Z';
    const job: QueueJobItem = {
      id: 'db-q-1', fileName: 'menu.pdf', mode: 'standard', submittedBy: 'Team',
      status: 'queued', stageLabel: 'Waiting', progressPct: 15, createdAtUtc,
    };
    const unrelated = { ...job, id: 'db-q-2', status: 'failed' as const, errorMessage: 'Unrelated failure' };
    const result: ProofFormat = {
      job: '101', client: 'Client', project: 'Menu', proof: '1', mustFix: [], consistency: [],
      clientReview: [], coverPage: [], checked: '',
    };
    let jobs: QueueJobItem[] = [unrelated];
    const upload = new Subject<{ id: string; stageLabel: string }>();
    const realtimeQueue = new Subject<Partial<QueueJobItem>>();
    const getProofById = vi.fn(() => of({ id: '10', createdAtUtc, result }));
    const stalePoll = new Subject<QueueJobItem[]>();
    const getQueue = vi.fn(() => of(jobs));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {
          getQueue, getProofById, enqueueProof: () => upload,
          getProofs: () => of([]), getSettings: () => of(null), getUsers: () => of([]), getChangelog: () => of([]),
          getSession: () => of(null),
        } },
        { provide: ProofSyncService, useValue: {
          connect: vi.fn(), disconnect: vi.fn(), queueUpdated$: realtimeQueue,
          connected$: new BehaviorSubject(false),
          itemPatched$: new Subject(), proofCompleted$: new Subject(),
          proofDeleted$: new Subject(), analyticsUpdated$: new Subject(),
        } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.init();
    state.soundEnabled.set(false);
    state.notificationsEnabled.set(false);
    try {
      state.selectedFiles.set([new File([], job.fileName)]);
      state.enqueueSelectedFiles();
      expect(state.loadingStageIndex()).toBe(0);

      jobs = [job, unrelated];
      upload.next({ id: job.id, stageLabel: 'Waiting' });
      upload.complete();
      expect(state.loadingStageIndex()).toBe(1);
      expect(state.statusMessage()).toBe('Waiting — menu.pdf');
      expect(state.actionError()).toBe('');

      getQueue.mockReturnValueOnce(stalePoll);
      state.setView('queue');
      const splitting = { ...job, status: 'splitting' as const, stageLabel: 'Splitting Pages' };
      jobs = [splitting, unrelated];
      realtimeQueue.next(splitting);
      stalePoll.next([job, unrelated]);
      expect(state.loadingStageIndex()).toBe(2);
      expect(state.statusMessage()).toContain(state.activeQueueJobs()[0].stageLabel);

      jobs = [{ ...job, status: 'analyzing', stageLabel: 'Running' }, unrelated];
      state.fetchBackendQueue();
      state.setView('workspace');
      expect(state.loadingStageIndex()).toBe(3);
      expect(state.statusMessage()).toBe('Running — menu.pdf');

      const completed = { ...job, status: 'completed' as const, proofId: '10', stageLabel: 'Completed' };
      jobs = [completed, unrelated];
      realtimeQueue.next(completed);
      expect(state.isLoading()).toBe(false);
      expect(state.proofResult()?.project).toBe('Menu');
      expect(getProofById).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), '10');
    } finally {
      state.destroy();
    }
  });

  it('continues watching a batch after a failed job and clears the spinner when the last job fails', () => {
    const job: QueueJobItem = {
      id: 'db-q-1', fileName: 'menu.pdf', mode: 'standard', submittedBy: 'Team',
      status: 'queued', stageLabel: 'Waiting', progressPct: 15, createdAtUtc: '2026-12-02T12:00:00Z',
    };
    const second = { ...job, id: 'db-q-2', fileName: 'dessert.pdf' };
    let jobs = [job, second];
    const enqueueProof = vi.fn()
      .mockReturnValueOnce(of({ id: job.id }))
      .mockReturnValueOnce(of({ id: second.id }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: { getQueue: () => of(jobs), enqueueProof } },
        { provide: ProofSyncService, useValue: { disconnect: vi.fn() } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    try {
      state.selectedFiles.set([new File([], job.fileName), new File([], second.fileName)]);
      state.enqueueSelectedFiles();
      jobs = [{ ...job, status: 'failed', errorMessage: 'First proof failed' }, second];
      state.fetchBackendQueue();
      expect(state.actionError()).toBe('First proof failed');
      expect(state.statusMessage()).toContain(second.fileName);
      expect(state.isLoading()).toBe(true);

      jobs = [jobs[0], { ...second, status: 'failed', errorMessage: 'Worker timed out' }];
      state.fetchBackendQueue();
      expect(state.actionError()).toBe('Worker timed out');
      expect(state.isLoading()).toBe(false);
    } finally {
      state.destroy();
    }
  });
});

describe('ProofStateService checklist reset', () => {
  it('writes explicit false values for hidden and visible rows, and refreshes after a partial failure', async () => {
    const row = {
      id: 42, where: 'p1', problem: '?', correction: 'Price', why: '',
      confirm: true, check1: true, check2: true, check3: true,
    };
    const result: ProofFormat = {
      job: '101', client: 'Client', project: 'Menu', proof: '1',
      mustFix: [row], consistency: [{ ...row, id: undefined, check1: false }],
      clientReview: [], coverPage: [], checked: '',
    };
    const saved = {
      ...result,
      mustFix: [{ ...row, confirm: false, check1: false, check2: false, check3: false }],
    };
    const patchProofItem = vi.fn()
      .mockReturnValueOnce(of(undefined))
      .mockReturnValueOnce(throwError(() => new Error('Write failed')));
    const getProofById = vi.fn(() => of({ id: '12', result: saved }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: { patchProofItem, getProofById, getProofs: () => of([]) } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.activeProofId.set('12');
    state.proofResult.set(result);
    state.toggleHideResolved();
    expect(state.matchesRowFilter(row)).toBe(false);

    await state.resetCheckboxes();

    expect(patchProofItem.mock.calls.map((call) => call[2])).toEqual([
      expect.objectContaining({ section: 'mustFix', index: 0, itemId: 42, check1: false, check2: false, check3: false }),
      expect.objectContaining({ section: 'consistency', index: 0, check1: false, check2: false, check3: false }),
    ]);
    expect(getProofById).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), '12');
    expect(state.actionError()).toContain('Could not reset 1 of 2');
    expect(state.fixedIssuesCount()).toBe(0);
    expect(state.proofResult()?.consistency[0].check3).toBe(true);
    expect(state.isResettingCheckboxes()).toBe(false);
  });
});

describe('ProofStateService history and sheet removal', () => {
  const proof: ProofSummary = {
    id: '10', jobNumber: '101', clientName: 'Client', projectName: 'Menu',
    createdAtUtc: '2026-12-02T12:00:00Z', timeElapsedMs: 100, status: 'In Progress',
    fixedCount: 2, totalCount: 3,
  };
  const second = { ...proof, id: '11', projectName: 'Second menu', fixedCount: 1 };
  const details: ProofDetailResponse = {
    id: proof.id, createdAtUtc: proof.createdAtUtc, timeElapsedMs: 100, inputTokens: 0, outputTokens: 0,
    result: {
      job: '101', client: 'Client', project: 'Menu', proof: '1',
      mustFix: [], consistency: [], clientReview: [], coverPage: [], checked: '',
    },
  };

  it('uses consistent color bands and ranks the full filtered history before its display limit', () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {} },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const done = { ...proof, id: '12', createdAtUtc: '2026-12-01T12:00:00Z', fixedCount: 3 };
    state.proofHistory.set([proof, second, done]);
    state.historyPageSize.set(1);

    state.historySort.set('completion-desc');
    expect(state.filteredHistory().map(({ id }) => id)).toEqual(['12']);
    expect(state.filteredHistoryEntries().map(({ id }) => id)).toEqual(['12', '10', '11']);
    state.historySort.set('completion-asc');
    expect(state.filteredHistory().map(({ id }) => id)).toEqual(['11']);
    expect(state.filteredHistoryEntries().map(({ id }) => id)).toEqual(['11', '10', '12']);

    const counts = [0, 33, 34, 66, 67, 99, 100];
    expect(counts.map((fixedCount) => completionBadge({ ...proof, fixedCount, totalCount: 100 })))
      .toEqual(['completion-low', 'completion-low', 'completion-mid', 'completion-mid', 'completion-high', 'completion-high', 'done']);
    expect(completionBadge({ ...proof, fixedCount: 0, totalCount: 0 })).toBe('completion-low');
    expect(completionBadge({ ...proof, fixedCount: 999, totalCount: 1000 })).toBe('completion-high');
  });

  it('requires verified admin access and clears only the deleted or manually dismissed sheet', () => {
    const proofDeleted$ = new Subject<string>();
    const session$ = new BehaviorSubject<ProofSession>({
      microsoftSignInAvailable: true, signedIn: true, isAdmin: false, requestToken: 'token',
    });
    const pending = new Subject<ProofDetailResponse>();
    const deletion = new Subject<void>();
    let saved = [proof, second];
    const getProofById = vi.fn((_: string, id: string) => of({ ...details, id }));
    const deleteProof = vi.fn(() => deletion);
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {
          getProofById, deleteProof, getSession: () => session$, getProofs: () => of(saved),
          getSettings: () => of(null), getUsers: () => of([]), getQueue: () => of([]), getChangelog: () => of([]),
        } },
        { provide: ProofSyncService, useValue: {
          connect: vi.fn(), disconnect: vi.fn(), connected$: new BehaviorSubject(false), proofDeleted$,
          queueUpdated$: new Subject(), itemPatched$: new Subject(), proofCompleted$: new Subject(), analyticsUpdated$: new Subject(),
        } },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.init();
    try {
      state.selectHistoryItem(proof);
      state.selectedProofIds.set([proof.id]);
      state.deleteSelectedProofs();
      expect(deleteProof).not.toHaveBeenCalled();
      expect(state.activeProofId()).toBe(proof.id);

      session$.next({ ...session$.value, isAdmin: true });
      state.deleteSelectedProofs();
      expect(deleteProof).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), proof.id, 'token');
      expect(state.proofResult()).not.toBeNull();
      saved = [second];
      deletion.next();
      deletion.complete();
      expect(state.proofResult()).toBeNull();
      expect(state.rawJsonDump()).toBeNull();
      expect(state.activeProofTimestamp()).toBe('');
      expect(state.selectedProofIds()).toEqual([]);

      state.selectHistoryItem(second);
      proofDeleted$.next(proof.id);
      expect(state.activeProofId()).toBe(second.id);
      getProofById.mockReturnValueOnce(pending);
      state.selectHistoryItem(second);
      state.showRawOutput.set(true);
      state.clearSheet();
      pending.next({ ...details, id: second.id });
      expect(state.proofResult()).toBeNull();
      expect(state.showRawOutput()).toBe(false);
      expect(state.isLoading()).toBe(false);
      expect(state.proofHistory().map(({ id }) => id)).toEqual([second.id]);

      state.selectHistoryItem(second);
      saved = [];
      proofDeleted$.next(second.id);
      expect(state.proofResult()).toBeNull();
      expect(state.proofHistory()).toEqual([]);
    } finally {
      state.destroy();
    }
  });
});
