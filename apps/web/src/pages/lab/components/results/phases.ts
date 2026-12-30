import type { Phase } from '@mapping-lab/rule-engine';

export const PHASE_LABEL: Record<Phase, string> = {
  source: 'input',
  join: 'join',
  mapping: 'mapping',
  validate: 'validazione',
  expand: 'expand',
  timeline: 'timeline',
  reduce: 'reduce',
  add_rows: 'add_rows',
  order: 'ordinamento',
  reconcile: 'quadratura',
  encode: 'scrittura',
  policy: 'esito',
};
