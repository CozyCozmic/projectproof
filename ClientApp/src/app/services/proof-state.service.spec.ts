// PURPOSE: Exercises queue progress, persisted checkboxes, dashboard counts, and changelog state.
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangelogItem, ProofDetailResponse, ProofFormat, ProofSummary, QueueJobItem } from '../models/api-contracts';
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
      expect(state.statusMessage()).toBe('Waiting: menu.pdf');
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
      expect(state.statusMessage()).toBe('Running: menu.pdf');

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

    const mostlyFixed = { ...proof, id: '13', fixedCount: 94, totalCount: 100 };
    state.proofHistory.set([proof, second, done, mostlyFixed]);
    state.historySort.set('remaining-desc');
    state.historyNeedsFixes.set(true);
    expect(state.filteredHistory().map(({ id }) => id)).toEqual(['13']);
    expect(state.filteredHistoryEntries().map(({ id }) => id)).toEqual(['13', '11', '10']);
    state.historySort.set('remaining-asc');
    expect(state.filteredHistory().map(({ id }) => id)).toEqual(['10']);
    expect(state.filteredHistoryEntries().map(({ id }) => id)).toEqual(['10', '11', '13']);
    state.searchQuery.set('Second');
    expect(state.filteredHistory().map(({ id }) => id)).toEqual(['11']);

    const counts = [0, 33, 34, 66, 67, 99, 100];
    expect(counts.map((fixedCount) => completionBadge({ ...proof, fixedCount, totalCount: 100 })))
      .toEqual(['completion-low', 'completion-low', 'completion-mid', 'completion-mid', 'completion-high', 'completion-high', 'done']);
    expect(completionBadge({ ...proof, fixedCount: 0, totalCount: 0 })).toBe('completion-low');
    expect(completionBadge({ ...proof, fixedCount: 999, totalCount: 1000 })).toBe('completion-high');
  });

  it('counts daily tokens by uploader ID even when two users have the same display name', () => {
    const today = new Date(2026, 11, 4, 12);
    const yesterday = new Date(2026, 11, 3, 12);
    const createdAtUtc = today.toISOString();
    const row = { ...proof, createdAtUtc, createdByUser: 'Shared name' };
    const getProofs = () => of([
      { ...row, id: '1', submittingUserId: 1, inputTokens: 11_000 },
      { ...row, id: '2', submittingUserId: '2', outputTokens: 500 },
      { ...row, id: '3', inputTokens: 12_000 },
      { ...row, id: '4', submittingUserId: '2', inputTokens: 13_000, createdAtUtc: yesterday.toISOString() },
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: { getProofs } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const submitter = {
      id: '1', name: 'Shared name', role: 'Proofreader' as const, active: true, createdAtUtc,
      proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
    };
    state.users.set([submitter, { ...submitter, id: '2' }, { ...submitter, id: '3', name: 'Admin', role: 'Admin' }]);
    state.queueNow.set(today.getTime());
    state.maxTokensPerUser.set(10_000);
    state.loadHistory();
    state.selectedUserId.set('2');
    expect(state.currentUserTokensUsed()).toBe(500);
    expect(state.isCurrentUserOverTokenLimit()).toBe(false);
    state.selectedUserId.set('1');
    expect(state.currentUserTokensUsed()).toBe(11_000);
    expect(state.isCurrentUserOverTokenLimit()).toBe(true);
  });

  it('remembers five distinct successful opens per user and prunes an unavailable proof', () => {
    const endpoint = 'https://recent-proofs.test';
    const key = `pd_recent_proofs:${encodeURIComponent(endpoint)}:alex`;
    const getProofById = vi.fn((_: string, id: string) => of({ ...details, id }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: { getProofById, getProofs: () => of([]) } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    const alex = {
      id: 'alex', name: 'Alex', role: 'Designer' as const, active: true,
      createdAtUtc: proof.createdAtUtc, proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
    };
    const sam = { ...alex, id: 'sam', name: 'Sam' };

    try {
      state.apiEndpoint.set(endpoint);
      state.users.set([alex, sam]);
      state.selectedUserId.set(alex.id);
      for (const id of ['1', '2', '3', '4', '5']) {
        state.selectHistoryItem({ ...proof, id });
      }
      state.openRecentProof(state.recentProofs()[4]);
      expect(state.recentProofs().map(({ id }) => id)).toEqual(['5', '4', '3', '2', '1']);
      state.selectHistoryItem({ ...proof, id: '6' });
      expect(state.recentProofs().map(({ id }) => id)).toEqual(['6', '5', '4', '3', '1']);

      state.selectedUserId.set(sam.id);
      expect(state.recentProofs()).toEqual([]);
      state.selectedUserId.set(alex.id);
      expect(state.recentProofs()[4]).toEqual({ id: '1', title: 'Menu', detail: 'Job #101 · Proof 1', views: 2 });

      const reloaded = TestBed.runInInjectionContext(() => new ProofStateService());
      reloaded.apiEndpoint.set(endpoint);
      reloaded.users.set([alex, sam]);
      reloaded.selectedUserId.set(alex.id);
      expect(reloaded.recentProofs().map(({ id }) => id)).toEqual(['6', '5', '4', '3', '1']);

      getProofById.mockReturnValueOnce(throwError(() => ({ status: 404 })));
      reloaded.openRecentProof(reloaded.recentProofs()[0]);
      expect(reloaded.recentProofs().map(({ id }) => id)).toEqual(['5', '4', '3', '1']);
      expect(reloaded.activeProofId()).toBeNull();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('uses the selected local role for admin actions and clears only the deleted or dismissed sheet', () => {
    const proofDeleted$ = new Subject<string>();
    const pending = new Subject<ProofDetailResponse>();
    const deletion = new Subject<void>();
    let saved = [proof, second];
    const getProofById = vi.fn((_: string, id: string) => of({ ...details, id }));
    const deleteProof = vi.fn(() => deletion);
    const deleteQueueJob = vi.fn(() => of(undefined));
    const updateUser = vi.fn(() => of(undefined));
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {
          getProofById, deleteProof, deleteQueueJob, updateUser, getProofs: () => of(saved),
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
      const localAdmin = {
        id: 'local-admin', name: 'Admin', role: 'Admin' as const, active: true, createdAtUtc: proof.createdAtUtc,
        proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0,
      };
      const reader = { ...localAdmin, id: 'reader', name: 'Reader', role: 'Proofreader' as const };
      state.users.set([localAdmin, reader]);
      state.selectedUserId.set(reader.id);
      state.selectHistoryItem(proof);
      state.selectedProofIds.set([proof.id]);
      state.deleteSelectedProofs();
      state.updateUserRole(reader.id, 'Viewer');
      expect(deleteProof).not.toHaveBeenCalled();
      expect(updateUser).not.toHaveBeenCalled();
      expect(state.activeProofId()).toBe(proof.id);

      const failedJob: QueueJobItem = {
        id: 'db-q-47', fileName: 'benchmark.pdf', mode: 'standard', status: 'failed',
        stageLabel: 'Failed', progressPct: 15, submittedBy: 'Admin', createdAtUtc: proof.createdAtUtc,
      };
      state.queueJobs.set([failedJob]);
      state.openJobSettingsModal(failedJob);
      expect(state.editingQueueJob()).toBeNull();
      state.selectedUserId.set(localAdmin.id);
      state.updateUserRole(reader.id, 'Viewer');
      expect(updateUser).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), reader.id, { role: 'Viewer' });
      expect(state.users().find((user) => user.id === reader.id)?.role).toBe('Viewer');
      state.openJobSettingsModal(failedJob);
      expect(state.editingQueueJob()).toBe(failedJob);
      state.deleteEditingQueueJob();
      expect(deleteQueueJob).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), 47);
      expect(state.queueJobs()).toEqual([]);

      state.deleteSelectedProofs();
      expect(deleteProof).toHaveBeenCalledExactlyOnceWith(state.apiEndpoint(), proof.id);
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

describe('ProofStateService personal dashboard telemetry', () => {
  it('computes personal stats and refreshes user telemetry on user switch and SignalR events', () => {
    const alexProof: ProofSummary = {
      id: '31', jobNumber: '301', clientName: 'Client A', projectName: 'Alex Menu',
      submittingUserId: 'alex', createdByUser: 'Alex', createdAtUtc: '2026-12-08T12:00:00Z',
      timeElapsedMs: 1000, status: 'In Progress', fixedCount: 2, totalCount: 4,
      mustFixCount: 3, consistencyCount: 1, clientEscalationCount: 1,
      inputTokens: 3000, outputTokens: 1000,
    };
    const samProof: ProofSummary = {
      id: '32', jobNumber: '302', clientName: 'Client B', projectName: 'Sam Menu',
      submittingUserId: 'sam', createdByUser: 'Sam', createdAtUtc: '2026-12-08T14:00:00Z',
      timeElapsedMs: 1000, status: 'Done', fixedCount: 2, totalCount: 2,
      mustFixCount: 2, consistencyCount: 0, clientEscalationCount: 0,
      inputTokens: 12000, outputTokens: 4000,
    };
    let proofs = [alexProof, samProof];
    const proofCompleted$ = new Subject<any>();
    const proofDeleted$ = new Subject<string>();
    const analyticsUpdated$ = new Subject<any>();
    const getUserTelemetry = vi.fn((_ep: string, userId: string) => of({
      userId,
      userProofsCount: userId === 'alex' ? 1 : 1,
      companyProofsCount: proofs.length,
      userTotalItems: userId === 'alex' ? 4 : 2,
      userFixedItems: userId === 'alex' ? 2 : 2,
      userFixCompletionPct: userId === 'alex' ? 50 : 100,
      userInputTokens: userId === 'alex' ? 3000 : 12000,
      userOutputTokens: userId === 'alex' ? 1000 : 4000,
      userTotalTokens: userId === 'alex' ? 4000 : 16000,
      companyInputTokens: 15000,
      companyOutputTokens: 5000,
      companyTotalTokens: 20000,
      userTokenSharePct: userId === 'alex' ? 20 : 80,
      mustFixCount: userId === 'alex' ? 3 : 2,
      consistencyCount: userId === 'alex' ? 1 : 0,
      sendToClientCount: userId === 'alex' ? 1 : 0,
      hallucinatedCount: 0,
      dailyActivity: [],
    }));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProofApiService,
          useValue: {
            getSettings: () => of(null),
            getUsers: () => of([
              { id: 'admin', name: 'Admin', role: 'Admin', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0 },
              { id: 'alex', name: 'Alex', role: 'Proofreader', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 1, inputTokens: 3000, outputTokens: 1000, itemsChecked: 2 },
              { id: 'sam', name: 'Sam', role: 'Executive', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 1, inputTokens: 12000, outputTokens: 4000, itemsChecked: 2 },
            ]),
            getUserSettings: () => of({ notificationsEnabled: true, soundEnabled: true, theme: 'platinum-feel', hideOtherUsersProofs: false, timezoneId: 'UTC', defaultProofMode: 'standard' }),
            getUserTelemetry,
            getProofs: () => of(proofs),
            getQueue: () => of([]),
            getChangelog: () => of([]),
          },
        },
        {
          provide: ProofSyncService,
          useValue: {
            connect: vi.fn().mockResolvedValue(undefined),
            disconnect: vi.fn().mockResolvedValue(undefined),
            connected$: new BehaviorSubject(true),
            itemPatched$: new Subject(),
            queueUpdated$: new Subject(),
            proofCompleted$,
            proofDeleted$,
            analyticsUpdated$,
          },
        },
      ],
    });

    const state = TestBed.inject(ProofStateService);
    try {
      state.selectedUserId.set('alex');
      state.userTelemetryRange.set('all');
      state.init();
      expect(state.canViewDashboard()).toBe(false);
      expect(state.myProofs().map((p) => p.id)).toEqual(['31']);
      expect(state.myDashboardStats()).toMatchObject({
        proofsCount: 1,
        fixedItems: 2,
        totalItems: 4,
        fixCompletionPct: 50,
        userTokens: 4000,
        companyTokens: 20000,
        tokenSharePct: 20,
        mustFixCount: 3,
        consistencyCount: 1,
        sendToClientCount: 1,
      });

      const callsBefore = getUserTelemetry.mock.calls.length;
      proofCompleted$.next({ proofId: '33', projectName: 'New Menu' });
      expect(getUserTelemetry.mock.calls.length).toBeGreaterThan(callsBefore);

      state.selectUser('sam');
      expect(state.canViewDashboard()).toBe(true);
      expect(state.myProofs().map((p) => p.id)).toEqual(['32']);
      expect(state.myDashboardStats().tokenSharePct).toBe(80);
    } finally {
      state.destroy();
    }
  });

  it('enables prepress and initial proof modes, keeps compare disabled, and sends mode to enqueueProof', () => {
    const enqueueProof = vi.fn().mockReturnValue(of({ id: 'db-q-91', queueId: 91, status: 'queued', stageLabel: 'Waiting', mode: 'prepress' }));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProofApiService,
          useValue: {
            enqueueProof,
            getQueue: () => of([]),
            getProofs: () => of([]),
            getUserSettings: () => of({
              notificationsEnabled: true,
              soundEnabled: true,
              theme: 'platinum-feel',
              hideOtherUsersProofs: false,
              timezoneId: 'UTC',
              defaultProofMode: 'initial',
            }),
          },
        },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.users.set([
      { id: 'alex', name: 'Alex', role: 'Admin', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0 },
    ]);
    state.selectedUserId.set('alex');
    state.loadUserSettings();
    expect(state.defaultProofMode()).toBe('initial');
    expect(state.selectedMode()).toBe('initial');

    state.setMode('compare');
    expect(state.selectedMode()).toBe('initial');

    state.setMode('prepress');
    expect(state.selectedMode()).toBe('prepress');

    const file = new File(['%PDF-1.4'], 'client-menu.pdf', { type: 'application/pdf' });
    state.selectedFiles.set([file]);
    state.enqueueSelectedFiles();

    expect(enqueueProof).toHaveBeenCalledWith(
      state.apiEndpoint(),
      expect.objectContaining({ file, mode: 'prepress' })
    );
  });

  it('loads AI config, tracks readiness without a key, tests connection, saves prompts, and manages schema presets', () => {
    const baseCfg = {
      provider: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-sonnet-4-6',
      hasApiKey: false,
      apiKeyMask: '',
      requiresApiKey: true,
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 3,
      outputCostPerMillion: 15,
      lastVerifiedAtUtc: null,
      lastVerifyStatus: 'no-key' as const,
      lastVerifyMessage: 'No API key configured yet.',
      availableModels: [],
      activeSchemaPresetId: 'standard-proof',
      activeSchemaJson: '{"type":"object"}',
      prompts: [
        { mode: 'standard', label: 'Standard Proof', effectivePrompt: 'Default rules', defaultPrompt: 'Default rules', isCustomized: false },
      ],
      schemaPresets: [
        { id: 'standard-proof', name: 'Standard Menu Proof', description: 'Default', isBuiltIn: true, schemaJson: '{"type":"object"}' },
      ],
    };

    const getAiConfig = vi.fn().mockReturnValue(of(baseCfg));
    const saveAiConfig = vi.fn().mockReturnValue(of({
      ...baseCfg,
      provider: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      hasApiKey: true,
      apiKeyMask: 'sk-t...1234',
      inputCostPerMillion: 2,
      outputCostPerMillion: 8,
      lastVerifyStatus: 'unverified' as const,
    }));
    const testAiConnection = vi.fn().mockReturnValue(of({
      valid: true,
      status: 'valid' as const,
      message: 'Connected · 5 model(s) discovered.',
      checkedAtUtc: '2026-12-11T12:00:00Z',
      latencyMs: 120,
      models: ['gpt-4.1', 'gpt-4o'],
    }));
    const saveAiPrompt = vi.fn().mockReturnValue(of([
      { mode: 'standard', label: 'Standard Proof', effectivePrompt: 'Custom prompt', defaultPrompt: 'Default rules', isCustomized: true },
    ]));
    const upsertSchemaPreset = vi.fn().mockReturnValue(of({
      ...baseCfg,
      activeSchemaPresetId: 'custom-compact',
      schemaPresets: [
        ...baseCfg.schemaPresets,
        { id: 'custom-compact', name: 'Custom Compact', description: 'Compact', isBuiltIn: false, schemaJson: '{"type":"object"}' },
      ],
    }));
    const deleteSchemaPreset = vi.fn().mockReturnValue(of(baseCfg));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProofApiService,
          useValue: { getAiConfig, saveAiConfig, testAiConnection, saveAiPrompt, upsertSchemaPreset, deleteSchemaPreset },
        },
        { provide: ProofSyncService, useValue: {} },
      ],
    });

    const state = TestBed.inject(ProofStateService);
    state.users.set([
      { id: 'sam', name: 'Sam', role: 'Admin', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0 },
    ]);
    state.selectedUserId.set('sam');

    state.loadAiConfig();
    expect(state.isAiReady()).toBe(false);

    state.saveAiConfig({
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      apiKey: 'sk-test-1234',
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 2,
      outputCostPerMillion: 8,
    }, true);

    expect(saveAiConfig).toHaveBeenCalled();
    expect(testAiConnection).toHaveBeenCalled();
    expect(state.isAiReady()).toBe(true);
    expect(state.activePricingRates().label).toContain('gpt-4.1');
    expect(state.activePricingRates().inputPerM).toBe(2);

    state.saveAiPrompt('standard', 'Custom prompt', false);
    expect(saveAiPrompt).toHaveBeenCalledWith(state.apiEndpoint(), 'standard', { promptText: 'Custom prompt', resetToDefault: false });
    expect(state.aiConfig()?.prompts[0].isCustomized).toBe(true);

    state.upsertSchemaPreset({ name: 'Custom Compact', description: 'Compact', schemaJson: '{"type":"object"}' });
    expect(upsertSchemaPreset).toHaveBeenCalled();
    expect(state.aiConfig()?.activeSchemaPresetId).toBe('custom-compact');

    state.deleteSchemaPreset('custom-compact');
    expect(deleteSchemaPreset).toHaveBeenCalledWith(state.apiEndpoint(), 'custom-compact');
  });

  it('switches connection profiles, exchanges OpenRouter OAuth code, and resets active AI settings without wiping other profiles', () => {
    const primaryConn = {
      id: 'default',
      name: 'Primary Connection',
      provider: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-sonnet-5-5',
      authType: 'api-key',
      hasApiKey: true,
      apiKeyMask: 'sk-a...1111',
      requiresApiKey: true,
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 3,
      outputCostPerMillion: 15,
      lastVerifiedAtUtc: null,
      lastVerifyStatus: 'valid' as const,
      lastVerifyMessage: 'Connected',
      availableModels: ['claude-sonnet-5-5'],
      isActive: true,
    };
    const openAiConn = {
      ...primaryConn,
      id: 'openai-test',
      name: 'OpenAI Test',
      provider: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      apiKeyMask: 'sk-o...2222',
      isActive: false,
    };
    const baseCfg = {
      activeConnectionId: 'default',
      provider: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com',
      modelId: 'claude-sonnet-5-5',
      hasApiKey: true,
      apiKeyMask: 'sk-a...1111',
      requiresApiKey: true,
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 3,
      outputCostPerMillion: 15,
      lastVerifiedAtUtc: null,
      lastVerifyStatus: 'valid' as const,
      lastVerifyMessage: 'Connected',
      availableModels: ['claude-sonnet-5-5'],
      connections: [primaryConn],
      activeSchemaPresetId: 'standard-proof',
      activeSchemaJson: '{"type":"object"}',
      prompts: [],
      schemaPresets: [],
    };

    const upsertAiConnection = vi.fn().mockReturnValue(of({
      ...baseCfg,
      activeConnectionId: 'openai-test',
      provider: 'openai' as const,
      modelId: 'gpt-4.1',
      connections: [{ ...primaryConn, isActive: false }, { ...openAiConn, isActive: true }],
    }));
    const activateAiConnection = vi.fn().mockReturnValue(of(baseCfg));
    const deleteAiConnection = vi.fn().mockReturnValue(of(baseCfg));
    const exchangeOpenRouterOAuthCode = vi.fn().mockReturnValue(of({
      ...baseCfg,
      activeConnectionId: 'openrouter-oauth',
      provider: 'openai-compatible' as const,
      baseUrl: 'https://openrouter.ai/api/v1',
      modelId: 'openai/gpt-4.1',
      connections: [
        { ...primaryConn, isActive: false },
        { ...primaryConn, id: 'openrouter-oauth', name: 'OpenRouter (OAuth)', authType: 'oauth-pkce', isActive: true },
      ],
    }));
    const resetAiConfig = vi.fn().mockReturnValue(of({
      ...baseCfg,
      hasApiKey: false,
      apiKeyMask: '',
      lastVerifyStatus: 'no-key' as const,
      connections: [{ ...primaryConn, hasApiKey: false, apiKeyMask: '' }, openAiConn],
    }));
    const saveSettings = vi.fn().mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        {
          provide: ProofApiService,
          useValue: {
            upsertAiConnection,
            activateAiConnection,
            deleteAiConnection,
            exchangeOpenRouterOAuthCode,
            resetAiConfig,
            testAiConnection: () => of({ valid: true, status: 'valid', message: 'OK', checkedAtUtc: '2026-12-11T12:00:00Z', latencyMs: 10, models: [] }),
            saveSettings,
          },
        },
        { provide: ProofSyncService, useValue: {} },
      ],
    });

    const state = TestBed.inject(ProofStateService);
    state.users.set([
      { id: 'sam', name: 'Sam', role: 'Admin', active: true, createdAtUtc: '2026-12-01T00:00:00Z', proofsRun: 0, inputTokens: 0, outputTokens: 0, itemsChecked: 0 },
    ]);
    state.selectedUserId.set('sam');
    state.pipelinePhase.set(2);
    state.maxTokensPerUser.set(50000);

    state.upsertAiConnection({
      name: 'OpenAI Test',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      apiKey: 'sk-openai-2222',
      maxOutputTokens: 16384,
      temperature: null,
      inputCostPerMillion: 2,
      outputCostPerMillion: 8,
    });
    expect(state.aiConfig()?.activeConnectionId).toBe('openai-test');

    state.activateAiConnection('default');
    expect(activateAiConnection).toHaveBeenCalledWith(state.apiEndpoint(), 'default');

    state.exchangeOpenRouterOAuth({ code: 'auth-code', codeVerifier: 'verifier', codeChallengeMethod: 'S256' });
    expect(state.aiConfig()?.activeConnectionId).toBe('openrouter-oauth');

    state.deleteAiConnection('openai-test');
    expect(deleteAiConnection).toHaveBeenCalledWith(state.apiEndpoint(), 'openai-test');

    state.resetAiConfiguration();
    expect(resetAiConfig).toHaveBeenCalled();
    expect(state.pipelinePhase()).toBe(1);
    expect(state.maxTokensPerUser()).toBe(250000);
    expect(state.aiConfig()?.connections?.length).toBe(2);
  });

  it('aggregates estimated cost across multiple models used and updates the dashboard cost label', () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ProofApiService, useValue: {} },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    state.dateFrom.set('2026-12-01');
    state.dateTo.set('2026-12-31');
    state.timezoneId.set('UTC');
    state.proofHistory.set([
      {
        id: '1', jobNumber: '100', clientName: 'A', projectName: 'Menu 1',
        createdAtUtc: '2026-12-10T10:00:00Z', createdByUser: 'Sam', timeElapsedMs: 1000, status: 'Done',
        inputTokens: 1_000_000, outputTokens: 0, modelId: 'claude-sonnet-4-6',
        inputCostPerMillion: 3, outputCostPerMillion: 15,
      },
      {
        id: '2', jobNumber: '101', clientName: 'B', projectName: 'Menu 2',
        createdAtUtc: '2026-12-11T10:00:00Z', createdByUser: 'Sam', timeElapsedMs: 1000, status: 'Done',
        inputTokens: 1_000_000, outputTokens: 1_000_000, modelId: 'gpt-4.1',
        inputCostPerMillion: 2, outputCostPerMillion: 8,
      },
    ]);

    // $3.00 (Sonnet 1M in) + $2.00 + $8.00 (GPT-4.1 1M in + 1M out) = $13.00
    expect(state.dashboardStats().estimatedCostUsd).toBeCloseTo(13.0, 4);
    expect(state.dashboardStats().averageCostUsd).toBeCloseTo(6.5, 4);
    expect(state.personLeaderboard()[0].estimatedCostUsd).toBeCloseTo(13.0, 4);
    expect(state.dashboardCostSummary().isMultiModel).toBe(true);
    expect(state.dashboardCostSummary().label).toBe('Factoring tokens & models used');
  });
});
