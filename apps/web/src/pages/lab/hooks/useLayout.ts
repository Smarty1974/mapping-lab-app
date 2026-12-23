import { useCallback, useEffect, useState } from 'react';

/** Le tre sezioni del laboratorio. */
export type Pane = 'editor' | 'inputs' | 'results';

export const PANE_LABEL: Record<Pane, string> = {
  editor: 'Regola YAML',
  inputs: 'Dati di prova',
  results: 'Risultati',
};

export interface Layout {
  /** Larghezza della colonna della regola, in % della finestra. */
  editorWidth: number;
  /** Altezza dei dati di prova, in % della colonna di destra. */
  inputsHeight: number;
  /** Sezioni ridotte a una barra. */
  collapsed: Record<Pane, boolean>;
  /** Sezione a tutto schermo (le altre nascoste). */
  focus: Pane | null;
  /** Barre laterali: palette dell'editor, elenco dei passi nei risultati. */
  palette: boolean;
  steps: boolean;
}

const KEY = 'mapping-lab:layout';
export const DEFAULT_LAYOUT: Layout = {
  editorWidth: 46,
  inputsHeight: 44,
  collapsed: { editor: false, inputs: false, results: false },
  focus: null,
  palette: true,
  steps: true,
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function load(): Layout {
  try {
    const raw = localStorage.getItem(KEY);
    const old = localStorage.getItem('mapping-lab:palette');
    const saved = raw ? (JSON.parse(raw) as Partial<Layout>) : {};
    return {
      ...DEFAULT_LAYOUT,
      ...saved,
      collapsed: { ...DEFAULT_LAYOUT.collapsed, ...saved.collapsed },
      ...(raw ? {} : old === 'off' ? { palette: false } : {}),
    };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Disposizione del laboratorio: dimensioni, sezioni ridotte o a tutto schermo, barre laterali. Resta tra le visite. */
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(load);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      // nessuna persistenza: pazienza
    }
  }, [layout]);

  const visible = (l: Layout, p: Pane) => (l.focus ? l.focus === p : !l.collapsed[p]);

  const toggleCollapse = useCallback((p: Pane) => {
    setLayout((l) => {
      const collapsed = { ...l.collapsed, [p]: !l.collapsed[p] };
      // almeno una sezione resta aperta
      if (Object.values(collapsed).every(Boolean)) return l;
      return { ...l, focus: null, collapsed };
    });
  }, []);

  const toggleFocus = useCallback((p: Pane) => {
    setLayout((l) => (l.focus === p ? { ...l, focus: null } : { ...l, focus: p, collapsed: { ...l.collapsed, [p]: false } }));
  }, []);

  const exitFocus = useCallback(() => setLayout((l) => (l.focus ? { ...l, focus: null } : l)), []);

  const reset = useCallback(() => setLayout((l) => ({ ...DEFAULT_LAYOUT, palette: l.palette, steps: l.steps })), []);

  const setEditorWidth = useCallback((v: number) => setLayout((l) => ({ ...l, editorWidth: clamp(v, 18, 82) })), []);
  const setInputsHeight = useCallback((v: number) => setLayout((l) => ({ ...l, inputsHeight: clamp(v, 12, 88) })), []);
  const togglePalette = useCallback(() => setLayout((l) => ({ ...l, palette: !l.palette })), []);
  const toggleSteps = useCallback(() => setLayout((l) => ({ ...l, steps: !l.steps })), []);

  return {
    layout,
    isVisible: (p: Pane) => visible(layout, p),
    /** Quante sezioni sono aperte: l'ultima non si può ridurre. */
    openCount: (['editor', 'inputs', 'results'] as Pane[]).filter((p) => !layout.collapsed[p]).length,
    toggleCollapse,
    toggleFocus,
    exitFocus,
    reset,
    setEditorWidth,
    setInputsHeight,
    togglePalette,
    toggleSteps,
  };
}

export type LayoutApi = ReturnType<typeof useLayout>;
