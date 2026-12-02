/**
 * ============================================================================
 * FILE: src/app/proof-desk/shortcuts.config.ts
 * PURPOSE: Standalone Keyboard Shortcut Registry & Key-Matching Helpers
 *          - Defines typed shortcut action IDs, categories, labels, and default keys
 *          - Structured so future per-user custom keybinds from UserSetting can merge
 *            directly over DEFAULT_SHORTCUTS without altering component handlers
 * ============================================================================
 */

export type ShortcutActionId =
  | 'openShortcutsModal'
  | 'closeActiveModal'
  | 'focusQueueSearch'
  | 'nextCorrection'
  | 'prevCorrection'
  | 'prevCheckboxCol'
  | 'nextCheckboxCol'
  | 'toggleSelectedCheckbox';

export type ShortcutCategory = 'Navigation' | 'Queue & Search' | 'Corrections Sheet';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  description: string;
  category: ShortcutCategory;
  defaultKeys: string[];
}

export interface ActiveShortcut extends ShortcutDefinition {
  keys: string[];
}

export const DEFAULT_SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: 'openShortcutsModal',
    label: 'Keyboard shortcuts menu',
    description: 'Open or toggle the workspace keyboard shortcut legend.',
    category: 'Navigation',
    defaultKeys: ['?'],
  },
  {
    id: 'closeActiveModal',
    label: 'Close modal or dropdown',
    description: 'Close any open modal (Settings, Shortcuts, What\'s New, Job Settings) or dropdown.',
    category: 'Navigation',
    defaultKeys: ['Escape'],
  },
  {
    id: 'focusQueueSearch',
    label: 'Focus queue search bar',
    description: 'Jump cursor to the sidebar queue search input when not typing.',
    category: 'Queue & Search',
    defaultKeys: ['/'],
  },
  {
    id: 'nextCorrection',
    label: 'Next correction row',
    description: 'Step down to the next visible correction in the active proof.',
    category: 'Corrections Sheet',
    defaultKeys: ['j', 'ArrowDown'],
  },
  {
    id: 'prevCorrection',
    label: 'Previous correction row',
    description: 'Step up to the previous visible correction in the active proof.',
    category: 'Corrections Sheet',
    defaultKeys: ['k', 'ArrowUp'],
  },
  {
    id: 'prevCheckboxCol',
    label: 'Previous checkbox column',
    description: 'Move left across Done, Hallucinated, and Client checkboxes.',
    category: 'Corrections Sheet',
    defaultKeys: ['h', 'ArrowLeft'],
  },
  {
    id: 'nextCheckboxCol',
    label: 'Next checkbox column',
    description: 'Move right across Done, Hallucinated, and Client checkboxes.',
    category: 'Corrections Sheet',
    defaultKeys: ['l', 'ArrowRight'],
  },
  {
    id: 'toggleSelectedCheckbox',
    label: 'Toggle selected checkbox',
    description: 'Check or uncheck the highlighted Done, Hallucinated, or Client box.',
    category: 'Corrections Sheet',
    defaultKeys: [' ', 'Enter'],
  },
] as const;

/**
 * Merges optional per-user custom key overrides (from UserSetting JSON) over DEFAULT_SHORTCUTS.
 * Falls back to defaultKeys whenever no custom override exists for an action.
 */
export function resolveActiveShortcuts(
  customOverrides?: Partial<Record<ShortcutActionId, string[]>> | null
): ActiveShortcut[] {
  return DEFAULT_SHORTCUTS.map((def) => {
    const override = customOverrides?.[def.id];
    const keys = Array.isArray(override) && override.length > 0 ? override : [...def.defaultKeys];
    return { ...def, keys };
  });
}

/**
 * Checks whether the current DOM focus is inside a text-entry control
 * so single-character shortcuts (/, ?, j, k) do not hijack typing.
 */
export function isTypingInInput(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

/**
 * Formats an internal KeyboardEvent.key string into a clean badge label for the UI modal.
 */
export function formatShortcutKeyLabel(key: string): string {
  switch (key) {
    case 'ArrowDown':
      return '↓';
    case 'ArrowUp':
      return '↑';
    case 'ArrowLeft':
      return '←';
    case 'ArrowRight':
      return '→';
    case 'Escape':
      return 'Esc';
    case ' ':
      return 'Space';
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}
