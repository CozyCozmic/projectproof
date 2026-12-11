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
  { value: 'prepress', label: 'Pre-press (client files)', tag: 'Disabled', disabled: true },
  { value: 'compare', label: 'Compare menus', tag: 'Disabled', disabled: true },
  { value: 'initial', label: 'Initial proofread', tag: 'Disabled', disabled: true },
];
