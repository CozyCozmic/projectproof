// PURPOSE: Relays live proof, checkbox, and queue updates from the SignalR hub.
import { Injectable, OnDestroy } from '@angular/core';
import * as signalR from '@microsoft/signalr';
import { BehaviorSubject, Subject } from 'rxjs';
import { RemoteItemPatchEvent } from '../models/api-contracts';

export interface ItemPatchedEvent {
  proofId: string;
  section: string;
  index: number;
  itemId?: number;
  check1: boolean;
  check2: boolean;
  check3: boolean;
  changes?: Pick<RemoteItemPatchEvent, 'check1' | 'check2' | 'check3'>;
  updatedByUser?: string;
}

export interface ProofCompletedEvent {
  proofId: string;
  jobNumber?: string;
  clientName?: string;
  projectName?: string;
  fileSizeMb?: string | null;
}

export interface AnalyticsUpdatedEvent {
  reason?: string;
  proofId?: string;
}

@Injectable({ providedIn: 'root' })
export class ProofSyncService implements OnDestroy {
  private hubConnection: signalR.HubConnection | null = null;
  private currentHubUrl = '';

  readonly connected$ = new BehaviorSubject<boolean>(false);
  readonly itemPatched$ = new Subject<ItemPatchedEvent>();
  readonly queueUpdated$ = new Subject<unknown>();
  readonly proofCompleted$ = new Subject<ProofCompletedEvent>();
  readonly proofDeleted$ = new Subject<string>();
  readonly analyticsUpdated$ = new Subject<AnalyticsUpdatedEvent>();

  async connect(apiEndpoint: string): Promise<void> {
    const baseUrl = (apiEndpoint || 'http://localhost:5102').replace(/\/+$/, '');
    const hubUrl = `${baseUrl}/hubs/proofsync`;

    if (this.hubConnection && this.currentHubUrl === hubUrl) {
      if (this.hubConnection.state === signalR.HubConnectionState.Disconnected) {
        await this.startConnection(this.hubConnection);
      }
      return;
    }

    await this.disconnect();
    this.currentHubUrl = hubUrl;

    const connection = new signalR.HubConnectionBuilder()
      .withUrl(hubUrl)
      .withAutomaticReconnect([0, 2000, 5000, 10000])
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    connection.on('ItemPatched', (payload: ItemPatchedEvent) => {
      this.itemPatched$.next(payload);
    });

    connection.on('QueueUpdated', (payload: unknown) => {
      this.queueUpdated$.next(payload);
    });

    connection.on('ProofCompleted', (payload: ProofCompletedEvent) => {
      this.proofCompleted$.next(payload);
    });

    connection.on('ProofDeleted', (proofId: string) => {
      this.proofDeleted$.next(proofId);
    });

    connection.on('AnalyticsUpdated', (payload: AnalyticsUpdatedEvent) => {
      this.analyticsUpdated$.next(payload ?? {});
    });

    connection.onreconnecting(() => this.connected$.next(false));
    connection.onreconnected(() => this.connected$.next(true));
    connection.onclose(() => this.connected$.next(false));

    this.hubConnection = connection;
    await this.startConnection(connection);
  }

  private async startConnection(connection: signalR.HubConnection): Promise<void> {
    try {
      await connection.start();
      this.connected$.next(true);
    } catch {
      this.connected$.next(false);
    }
  }

  async disconnect(): Promise<void> {
    if (this.hubConnection) {
      try {
        await this.hubConnection.stop();
      } catch {
        // Ignore stop errors during teardown
      }
      this.hubConnection = null;
    }
    this.connected$.next(false);
  }

  ngOnDestroy(): void {
    void this.disconnect();
    this.itemPatched$.complete();
    this.queueUpdated$.complete();
    this.proofCompleted$.complete();
    this.proofDeleted$.complete();
    this.analyticsUpdated$.complete();
    this.connected$.complete();
  }
}
