// PURPOSE: Exercises live dashboard counts and changelog state in ProofStateService.
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangelogItem, ProofFormat, ProofSummary } from '../models/api-contracts';
import { ProofApiService } from './proof-api.service';
import { ProofStateService } from './proof-state.service';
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
