// PURPOSE: Shared UI constants and option types reused across Proof Desk shell and routed views.
import { ProofMode } from '../models/api-contracts';
import { HistorySort } from '../services/proof-state.service';

export interface MenuOption {
  id: string;
  label: string;
  description?: string;
  selected?: boolean;
  run: () => void;
}

export const HISTORY_SORT_LABELS: Record<HistorySort, string> = {
  newest: 'Newest first',
  'completion-asc': 'Completion: low to high',
  'completion-desc': 'Completion: high to low',
  'remaining-desc': 'Most fixes remaining',
  'remaining-asc': 'Least fixes remaining',
};

export const PROOF_MODE_OPTIONS: { value: ProofMode; label: string; tag: string; disabled: boolean }[] = [
  { value: 'standard', label: 'Standard proof', tag: 'Active', disabled: false },
  { value: 'prepress', label: 'Pre-press (client files)', tag: 'Active', disabled: false },
  { value: 'compare', label: 'Compare menus', tag: 'Disabled', disabled: true },
  { value: 'initial', label: 'Initial proofread', tag: 'Active', disabled: false },
];

export function normalizeProofModeKey(mode?: string | null): ProofMode {
  const key = (mode ?? '').trim().toLowerCase();
  if (key === 'prepress' || key === 'initial' || key === 'compare') return key;
  return 'standard';
}

export function formatProofModeLabel(mode?: string | null): string {
  switch (normalizeProofModeKey(mode)) {
    case 'prepress':
      return 'Pre-press';
    case 'initial':
      return 'Initial proofread';
    case 'compare':
      return 'Compare';
    default:
      return 'Standard';
  }
}
