// PURPOSE: Verifies dashboard analytics and navigation to proofs and queue jobs.
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AppUser, ProofFormat, ProofSummary, QueueJobItem } from '../models/api-contracts';
import { ProofApiService } from '../services/proof-api.service';
import { ProofStateService } from '../services/proof-state.service';
import { ProofSyncService } from '../services/proof-sync.service';
import { ProofDeskComponent } from './proof-desk.component';

describe('ProofDeskComponent user activity', () => {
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
        {
          provide: ProofApiService,
          useValue: {
            getQueue: () => of([alexJob, samJob]),
            getProofs: () => of([otherProof, recentProof, olderProof]),
            getProofsByUser: () => scopedHistory,
          },
        },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.users.set([sam, { ...sam, id: 'alex', name: 'Alex', role: 'Proofreader' }]);
    state.selectedUserId.set(sam.id);
    state.hideOtherUsersProofs.set(true);
    state.setView('dashboard');
    state.loadUserHistory();
    state.dateFrom.set('2026-11-01');
    state.proofHistory.set([otherProof, recentProof]);
    state.queueFilterStatus.set('failed');
    state.queueFilterUser.set('Sam');
    state.queueHistoryFilterUser.set('Sam');
    state.searchQuery.set('no match');
    state.selectedProofIds.set([otherProof.id]);

    const fixture = TestBed.createComponent(ProofDeskComponent);
    fixture.componentInstance.historyFilterClient = 'stale client';
    fixture.componentInstance.historyFilterMode = 'compare';
    await fixture.whenStable();

    const desk: HTMLElement = fixture.nativeElement;
    desk.querySelector<HTMLButtonElement>('button[aria-label="View proofs for Alex"]')!.click();
    scopedHistory.next([otherProof]);
    await fixture.whenStable();

    const queue = desk.querySelector<HTMLElement>('.queue-screen')!;
    const historyUser = queue.querySelector<HTMLSelectElement>('[aria-label="Filter history by user"]')!;
    expect(historyUser.value).toBe('Alex');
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

    historyUser.value = '';
    historyUser.dispatchEvent(new Event('change'));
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
        { provide: ProofApiService, useValue: {
          getProofs: () => of([firstProof, secondProof, olderProof]),
          getQueue: () => of(jobs),
          getProofById,
          retryQueueJob,
        } },
        { provide: ProofSyncService, useValue: {} },
      ],
    });
    const state = TestBed.inject(ProofStateService);
    vi.spyOn(state, 'init').mockImplementation(() => {});
    vi.spyOn(state, 'destroy').mockImplementation(() => {});
    state.stalledThresholdMinutes.set(5);
    state.modelPricingTier.set('sonnet-4.6');
    state.timezoneId.set('America/Los_Angeles');
    state.dateFrom.set('2026-12-02');
    state.dateTo.set('2026-12-02');
    state.setView('dashboard');

    const fixture = TestBed.createComponent(ProofDeskComponent);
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
    expect(getProofById).toHaveBeenCalledWith(state.apiEndpoint(), olderProof.id);
  });
});
