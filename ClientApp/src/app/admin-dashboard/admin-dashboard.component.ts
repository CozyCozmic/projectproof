// PURPOSE: Admin route (/admin) hosting Analytics & Telemetry, Users & Access, AI Configuration, Dev Settings, and Changelog.
import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  AiConnectionProfile,
  AiProvider,
  ChangelogCategory,
  SchemaPresetRecord,
  UserRole,
} from '../models/api-contracts';
import { renderChangelogMarkdown } from '../proof-desk/proof-desk-changelog.helpers';
import { ReorderMotionDirective } from '../proof-desk/reorder-motion.directive';
import { ExportService } from '../services/export.service';
import { ProofStateService } from '../services/proof-state.service';

interface ProviderDefaults {
  id: AiProvider;
  label: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  inputCost: number;
  outputCost: number;
}

const OPENROUTER_PKCE_STORAGE_KEY = 'pd_openrouter_pkce';

const PROVIDER_DEFAULTS: Record<AiProvider, ProviderDefaults> = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-6',
    suggestedModels: ['claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
    inputCost: 3.0,
    outputCost: 15.0,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    suggestedModels: ['gpt-4.1', 'gpt-4o', 'gpt-4.1-mini', 'o3'],
    inputCost: 2.0,
    outputCost: 8.0,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    inputCost: 0.3,
    outputCost: 2.5,
  },
  'openai-compatible': {
    id: 'openai-compatible',
    label: 'OpenAI-Compatible / Custom',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2-vision',
    suggestedModels: ['llama3.2-vision', 'qwen2.5vl:7b', 'gemma3:12b'],
    inputCost: 0,
    outputCost: 0,
  },
};

@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, ReorderMotionDirective],
  templateUrl: './admin-dashboard.component.html',
  styleUrl: './admin-dashboard.component.css',
})
export class AdminDashboardComponent implements OnInit, OnDestroy {
  readonly state = inject(ProofStateService);
  private exporter = inject(ExportService);
  readonly Math = Math;

  readonly availableRoles: UserRole[] = ['Admin', 'Executive', 'Proofreader', 'Designer', 'Viewer'];
  readonly changelogCategories: ChangelogCategory[] = ['Feature', 'Improvement', 'Bug Fix', 'Infrastructure'];
  readonly providerOptions: ProviderDefaults[] = Object.values(PROVIDER_DEFAULTS);

  readonly compatiblePresets = [
    { label: 'Ollama (Local)', baseUrl: 'http://localhost:11434/v1', modelId: 'llama3.2-vision', inCost: 0, outCost: 0 },
    { label: 'LM Studio (Local)', baseUrl: 'http://localhost:1234/v1', modelId: 'local-model', inCost: 0, outCost: 0 },
    { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', modelId: 'openai/gpt-4.1', inCost: 2.0, outCost: 8.0 },
    { label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', modelId: 'meta-llama/llama-4-scout-17b-16e-instruct', inCost: 0.11, outCost: 0.34 },
  ];

  readonly pricingQuickPresets = [
    { label: 'Claude Sonnet ($3 / $15)', inCost: 3.0, outCost: 15.0 },
    { label: 'Claude Haiku ($0.80 / $4)', inCost: 0.8, outCost: 4.0 },
    { label: 'Claude Opus ($15 / $75)', inCost: 15.0, outCost: 75.0 },
    { label: 'GPT-4.1 ($2 / $8)', inCost: 2.0, outCost: 8.0 },
    { label: 'GPT-4o ($2.50 / $10)', inCost: 2.5, outCost: 10.0 },
    { label: 'Gemini 2.5 Flash ($0.30 / $2.50)', inCost: 0.3, outCost: 2.5 },
    { label: 'Gemini 2.5 Pro ($1.25 / $10)', inCost: 1.25, outCost: 10.0 },
    { label: 'Local / Free ($0 / $0)', inCost: 0, outCost: 0 },
  ];

  // ==========================================================================
  // AI CONFIGURATION FORM SIGNALS
  // ==========================================================================
  aiProvider = signal<AiProvider>('anthropic');
  aiBaseUrl = signal<string>('https://api.anthropic.com');
  aiModelId = signal<string>('claude-sonnet-4-6');
  aiApiKeyInput = signal<string>('');
  aiMaxOutputTokens = signal<number>(16384);
  aiTemperature = signal<string>('');
  aiInputCostPerMillion = signal<number>(3.0);
  aiOutputCostPerMillion = signal<number>(15.0);
  modelFilterQuery = signal<string>('');

  showNewConnectionForm = signal<boolean>(false);
  newConnectionName = signal<string>('');

  selectedPromptMode = signal<string>('standard');
  promptDraft = signal<string>('');
  activeSchemaPresetId = signal<string>('standard-proof');
  schemaDraft = signal<string>('');
  showNewPresetForm = signal<boolean>(false);
  newPresetName = signal<string>('');
  newPresetDescription = signal<string>('');

  readonly selectedPromptInfo = computed(() => {
    const prompts = this.state.aiConfig()?.prompts ?? [];
    return prompts.find((p) => p.mode === this.selectedPromptMode()) ?? null;
  });

  readonly allAvailableModels = computed(() => {
    const live = this.state.aiConfig()?.availableModels ?? [];
    const defaults = PROVIDER_DEFAULTS[this.aiProvider()]?.suggestedModels ?? [];
    // Keep live API models first (newest releases first) so newly released models are never buried.
    const merged = new Set<string>([...live, ...defaults]);
    return [...merged];
  });

  readonly filteredModels = computed(() => {
    const all = this.allAvailableModels();
    const q = this.modelFilterQuery().trim().toLowerCase();
    if (!q) return all;
    return all.filter((m) => m.toLowerCase().includes(q));
  });

  readonly schemaValidationError = computed(() => {
    const raw = this.schemaDraft().trim();
    if (!raw) return 'JSON schema cannot be empty.';
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'Schema must be a JSON object.';
      }
      return '';
    } catch (err: any) {
      return err?.message || 'Invalid JSON syntax.';
    }
  });

  readonly dashboardMaxDailyProofs = computed(() =>
    this.state.dashboardDailyProofs().reduce((max, bar) => Math.max(max, bar.count), 1)
  );

  private analyticsRefreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      const cfg = this.state.aiConfig();
      if (!cfg) return;
      this.aiProvider.set(cfg.provider);
      this.aiBaseUrl.set(cfg.baseUrl);
      this.aiModelId.set(cfg.modelId);
      this.aiMaxOutputTokens.set(cfg.maxOutputTokens);
      this.aiTemperature.set(cfg.temperature === null || cfg.temperature === undefined ? '' : String(cfg.temperature));
      this.aiInputCostPerMillion.set(cfg.inputCostPerMillion);
      this.aiOutputCostPerMillion.set(cfg.outputCostPerMillion);
      this.activeSchemaPresetId.set(cfg.activeSchemaPresetId);
      this.schemaDraft.set(cfg.activeSchemaJson);

      const promptInfo = cfg.prompts.find((p) => p.mode === this.selectedPromptMode()) ?? cfg.prompts[0];
      if (promptInfo) {
        this.selectedPromptMode.set(promptInfo.mode);
        this.promptDraft.set(promptInfo.effectivePrompt);
      }
    });
  }

  ngOnInit(): void {
    this.startAnalyticsRefreshInterval();
    if (this.state.isAdmin()) {
      this.handleOpenRouterOAuthCallback();
      if (!this.state.aiConfig()) {
        this.state.loadAiConfig();
      }
    }
  }

  ngOnDestroy(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
      this.analyticsRefreshTimer = null;
    }
  }

  // ==========================================================================
  // AI CONFIGURATION ACTIONS
  // ==========================================================================
  selectAiProvider(provider: AiProvider): void {
    const prevDefaults = PROVIDER_DEFAULTS[this.aiProvider()];
    const nextDefaults = PROVIDER_DEFAULTS[provider];
    this.aiProvider.set(provider);
    if (!this.aiBaseUrl().trim() || this.aiBaseUrl() === prevDefaults.baseUrl) {
      this.aiBaseUrl.set(nextDefaults.baseUrl);
    }
    if (!this.aiModelId().trim() || this.aiModelId() === prevDefaults.defaultModel || prevDefaults.suggestedModels.includes(this.aiModelId())) {
      this.aiModelId.set(nextDefaults.defaultModel);
    }
    if (this.aiInputCostPerMillion() === prevDefaults.inputCost && this.aiOutputCostPerMillion() === prevDefaults.outputCost) {
      this.aiInputCostPerMillion.set(nextDefaults.inputCost);
      this.aiOutputCostPerMillion.set(nextDefaults.outputCost);
    }
  }

  applyCompatiblePreset(preset: { baseUrl: string; modelId: string; inCost: number; outCost: number }): void {
    this.aiProvider.set('openai-compatible');
    this.aiBaseUrl.set(preset.baseUrl);
    this.aiModelId.set(preset.modelId);
    this.aiInputCostPerMillion.set(preset.inCost);
    this.aiOutputCostPerMillion.set(preset.outCost);
  }

  applyPricingPreset(inCost: number, outCost: number): void {
    this.aiInputCostPerMillion.set(inCost);
    this.aiOutputCostPerMillion.set(outCost);
  }

  saveAiConnection(verifyAfterSave = true): void {
    const parsedTemp = this.aiTemperature().trim() === '' ? null : Number(this.aiTemperature());
    const newKey = this.aiApiKeyInput().trim();

    this.state.saveAiConfig(
      {
        provider: this.aiProvider(),
        baseUrl: this.aiBaseUrl().trim(),
        modelId: this.aiModelId().trim(),
        apiKey: newKey || undefined,
        clearApiKey: false,
        maxOutputTokens: Math.max(256, Math.floor(Number(this.aiMaxOutputTokens()) || 16384)),
        temperature: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
        inputCostPerMillion: Math.max(0, Number(this.aiInputCostPerMillion()) || 0),
        outputCostPerMillion: Math.max(0, Number(this.aiOutputCostPerMillion()) || 0),
        activeSchemaPresetId: this.activeSchemaPresetId(),
        activeSchemaJson: this.schemaValidationError() ? undefined : this.schemaDraft(),
        connectionId: this.state.aiConfig()?.activeConnectionId,
      },
      verifyAfterSave
    );

    if (newKey) {
      this.aiApiKeyInput.set('');
    }
  }

  createNewConnectionProfile(): void {
    const name = this.newConnectionName().trim();
    if (!name) return;
    const parsedTemp = this.aiTemperature().trim() === '' ? null : Number(this.aiTemperature());
    const key = this.aiApiKeyInput().trim();

    this.state.upsertAiConnection({
      name,
      provider: this.aiProvider(),
      baseUrl: this.aiBaseUrl().trim(),
      modelId: this.aiModelId().trim(),
      apiKey: key || undefined,
      maxOutputTokens: Math.max(256, Math.floor(Number(this.aiMaxOutputTokens()) || 16384)),
      temperature: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
      inputCostPerMillion: Math.max(0, Number(this.aiInputCostPerMillion()) || 0),
      outputCostPerMillion: Math.max(0, Number(this.aiOutputCostPerMillion()) || 0),
      activate: true,
    });

    this.newConnectionName.set('');
    this.showNewConnectionForm.set(false);
    if (key) {
      this.aiApiKeyInput.set('');
    }
  }

  activateConnectionProfile(conn: AiConnectionProfile): void {
    if (conn.isActive) return;
    this.aiApiKeyInput.set('');
    this.state.activateAiConnection(conn.id);
  }

  deleteConnectionProfile(conn: AiConnectionProfile): void {
    this.state.deleteAiConnection(conn.id);
  }

  clearSavedApiKey(): void {
    const parsedTemp = this.aiTemperature().trim() === '' ? null : Number(this.aiTemperature());
    this.aiApiKeyInput.set('');
    this.state.saveAiConfig(
      {
        provider: this.aiProvider(),
        baseUrl: this.aiBaseUrl().trim(),
        modelId: this.aiModelId().trim(),
        clearApiKey: true,
        maxOutputTokens: Math.max(256, Math.floor(Number(this.aiMaxOutputTokens()) || 16384)),
        temperature: parsedTemp !== null && Number.isFinite(parsedTemp) ? parsedTemp : null,
        inputCostPerMillion: Math.max(0, Number(this.aiInputCostPerMillion()) || 0),
        outputCostPerMillion: Math.max(0, Number(this.aiOutputCostPerMillion()) || 0),
        activeSchemaPresetId: this.activeSchemaPresetId(),
        connectionId: this.state.aiConfig()?.activeConnectionId,
      },
      false
    );
  }

  refreshAiKeyValidity(): void {
    const typedKey = this.aiApiKeyInput().trim();
    this.state.testAiConnection({
      provider: this.aiProvider(),
      baseUrl: this.aiBaseUrl().trim(),
      modelId: this.aiModelId().trim(),
      apiKey: typedKey || undefined,
      useSavedKey: !typedKey,
    });
  }

  async startOpenRouterOAuth(): Promise<void> {
    const verifier = this.generateRandomVerifier(48);
    let method: 'S256' | 'plain' = 'plain';
    let challenge = verifier;

    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const data = new TextEncoder().encode(verifier);
      const digest = await window.crypto.subtle.digest('SHA-256', data);
      challenge = this.toBase64Url(new Uint8Array(digest));
      method = 'S256';
    }

    sessionStorage.setItem(
      OPENROUTER_PKCE_STORAGE_KEY,
      JSON.stringify({ verifier, method })
    );

    const callbackUrl = `${window.location.origin}/admin`;
    const authUrl =
      `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}` +
      `&code_challenge=${encodeURIComponent(challenge)}` +
      `&code_challenge_method=${method}`;
    window.location.assign(authUrl);
  }

  private handleOpenRouterOAuthCallback(): void {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code')?.trim();
    const rawPkce = sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY);
    if (!code || !rawPkce) return;

    sessionStorage.removeItem(OPENROUTER_PKCE_STORAGE_KEY);
    params.delete('code');
    const cleanQuery = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', cleanUrl);

    try {
      const parsed = JSON.parse(rawPkce) as { verifier?: string; method?: string };
      if (!parsed.verifier) return;
      this.state.dashboardTab.set('ai');
      this.state.exchangeOpenRouterOAuth({
        code,
        codeVerifier: parsed.verifier,
        codeChallengeMethod: parsed.method || 'S256',
      });
    } catch {
      this.state.aiStatusBanner.set({
        kind: 'error',
        message: 'Could not read OpenRouter OAuth verifier from session.',
      });
    }
  }

  resetAllAiSettings(): void {
    const ok = window.confirm(
      'Reset the active connection (and clear its API key), custom prompts, token/pipeline limits, and active schema back to defaults? Other saved connection profiles and custom schema presets will be kept.'
    );
    if (!ok) return;
    this.aiApiKeyInput.set('');
    this.modelFilterQuery.set('');
    this.state.resetAiConfiguration();
  }

  selectPromptMode(mode: string): void {
    this.selectedPromptMode.set(mode);
    const info = (this.state.aiConfig()?.prompts ?? []).find((p) => p.mode === mode);
    this.promptDraft.set(info?.effectivePrompt ?? '');
  }

  saveSelectedPrompt(): void {
    this.state.saveAiPrompt(this.selectedPromptMode(), this.promptDraft(), false);
  }

  resetSelectedPrompt(): void {
    this.state.saveAiPrompt(this.selectedPromptMode(), '', true);
  }

  loadSchemaPreset(preset: SchemaPresetRecord): void {
    this.activeSchemaPresetId.set(preset.id);
    this.schemaDraft.set(preset.schemaJson);
    this.saveAiConnection(false);
  }

  applyActiveSchema(): void {
    if (this.schemaValidationError()) return;
    this.saveAiConnection(false);
  }

  saveAsNewPreset(): void {
    const name = this.newPresetName().trim();
    if (!name || this.schemaValidationError()) return;
    this.state.upsertSchemaPreset({
      name,
      description: this.newPresetDescription().trim(),
      schemaJson: this.schemaDraft(),
    });
    this.newPresetName.set('');
    this.newPresetDescription.set('');
    this.showNewPresetForm.set(false);
  }

  deleteCustomPreset(preset: SchemaPresetRecord): void {
    if (preset.isBuiltIn) return;
    this.state.deleteSchemaPreset(preset.id);
  }

  aiVerifyBadgeLabel(): string {
    const status = this.state.aiConfig()?.lastVerifyStatus ?? 'no-key';
    switch (status) {
      case 'valid':
        return 'Connected & Valid';
      case 'invalid':
        return 'Connection Invalid';
      case 'unverified':
        return 'Saved (Not Verified)';
      default:
        return 'No API Key';
    }
  }

  private generateRandomVerifier(length: number): string {
    const bytes = new Uint8Array(length);
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    return this.toBase64Url(bytes);
  }

  private toBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const b of bytes) {
      binary += String.fromCharCode(b);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // ==========================================================================
  // ANALYTICS, USERS & CHANGELOG ACTIONS
  // ==========================================================================
  private startAnalyticsRefreshInterval(): void {
    if (this.analyticsRefreshTimer) {
      clearInterval(this.analyticsRefreshTimer);
    }
    const minutes = Math.max(1, this.state.analyticsAutoRefreshMinutes() || 5);
    this.analyticsRefreshTimer = setInterval(() => {
      if (this.state.dashboardTab() === 'analytics') {
        this.refreshAnalyticsNow();
      }
    }, minutes * 60_000);
  }

  toggleAnalyticsLiveSync(): void {
    this.state.analyticsLiveSync.update((v) => !v);
  }

  refreshAnalyticsNow(): void {
    this.state.loadHistory();
    this.state.fetchBackendQueue();
  }

  toggleDropdown(id: string): void {
    this.state.openDropdownId.set(this.state.openDropdownId() === id ? null : id);
  }

  pickNewUserRole(role: UserRole): void {
    this.state.newUserRole.set(role);
    this.state.openDropdownId.set(null);
  }

  pickExistingUserRole(userId: string, role: UserRole): void {
    this.state.updateUserRole(userId, role);
    this.state.openDropdownId.set(null);
  }

  /** Opens the selected user's queue and full history in Queue/History without carrying over unrelated filters. */
  openUserProofs(user: string): void {
    this.state.queueFilterUser.set(user);
    this.state.queueFilterStatus.set('all');
    this.state.searchQuery.set('');
    this.state.queueHistoryFilterUser.set(user);
    this.state.historyNeedsFixes.set(false);
    this.state.historyPageSize.set(0);
    this.state.selectedProofIds.set([]);
    this.state.setView('queue');
    this.state.loadHistory();
  }

  downloadDashboardCsv(): void {
    this.exporter.downloadDashboardAnalyticsCsv(
      this.state.dashboardFilteredProofs(),
      this.state.toLocalDateString(new Date()),
      (_inTok, _outTok, proof) =>
        proof ? this.state.estimateProofCostUsd(proof) : this.state.estimateTokensCostUsd(_inTok, _outTok)
    );
  }

  renderChangelogMarkdown = (mdText: string | null | undefined): string => renderChangelogMarkdown(mdText);

  appendRichGitCommit(c: any): void {
    if (!c) return;
    const bt = String.fromCharCode(96);
    const sep = ' · ';
    const hash = String(c.hash ?? '').trim();
    const subject = String(c.subject ?? '').trim();
    const author = String(c.author ?? '').trim();
    const date = String(c.date ?? '').trim();
    const stat = String(c.shortStat ?? '').trim();
    const bodyLines = String(c.body ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l: string) => l.replace(/^[-*+]\s*/, '').trim())
      .filter((l: string) => l.length > 0);

    const metaBits = [hash ? bt + hash + bt : '', author, date].filter(Boolean).join(sep);
    const linesOut: string[] = [];
    if (subject) {
      linesOut.push('- ' + subject + (metaBits ? ' (' + metaBits + ')' : ''));
    }
    for (const b of bodyLines) {
      linesOut.push('  - ' + b);
    }
    if (stat) {
      linesOut.push('  - Diff stats: ' + stat);
    }

    const cur = String(this.state.changelogNotesInput() ?? '');
    const prefix = cur.trim().length > 0 && !cur.endsWith('\n') ? '\n' : '';
    this.state.changelogNotesInput.set(cur + prefix + linesOut.join('\n'));
  }
}
