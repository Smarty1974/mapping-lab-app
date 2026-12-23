import { PANE_LABEL, type LayoutApi, type Pane } from '../../hooks/useLayout';
import styles from './Layout.module.css';

const SHORTCUT: Record<Pane, string> = { editor: '1', inputs: '2', results: '3' };

/** Pulsanti di una sezione: riduci a una barra / riapri, tutto schermo / ripristina. */
export function PaneControls({ pane, layout }: { pane: Pane; layout: LayoutApi }) {
  const { focus, collapsed } = layout.layout;
  const focused = focus === pane;
  const label = PANE_LABEL[pane];
  const lastOpen = !collapsed[pane] && layout.openCount === 1;
  return (
    <span className={styles.controls}>
      {!focused && (
        <button
          type="button"
          className={styles.ctrl}
          onClick={() => layout.toggleCollapse(pane)}
          disabled={lastOpen}
          aria-pressed={collapsed[pane]}
          title={collapsed[pane] ? `Riapri ${label}` : lastOpen ? 'È l’ultima sezione aperta' : `Riduci ${label} a una barra`}
          aria-label={collapsed[pane] ? `Riapri ${label}` : `Riduci ${label}`}
        >
          {collapsed[pane] ? <IconExpand /> : <IconCollapse />}
        </button>
      )}
      <button
        type="button"
        className={styles.ctrl}
        onClick={() => layout.toggleFocus(pane)}
        aria-pressed={focused}
        title={focused ? `Ripristina la vista (Esc)` : `${label} a tutto schermo (Alt+${SHORTCUT[pane]})`}
        aria-label={focused ? 'Ripristina la vista' : `${label} a tutto schermo`}
      >
        {focused ? <IconRestore /> : <IconMaximize />}
      </button>
    </span>
  );
}

/** Barra di una sezione ridotta: un clic la riapre. */
export function CollapsedBar({ pane, layout, vertical }: { pane: Pane; layout: LayoutApi; vertical?: boolean }) {
  return (
    <button
      type="button"
      className={vertical ? styles.barVertical : styles.bar}
      onClick={() => layout.toggleCollapse(pane)}
      title={`Riapri ${PANE_LABEL[pane]}`}
    >
      <IconExpand />
      <span>{PANE_LABEL[pane]}</span>
    </button>
  );
}

const svg = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
const IconMaximize = () => (
  <svg {...svg}>
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
  </svg>
);
const IconRestore = () => (
  <svg {...svg}>
    <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4" />
  </svg>
);
const IconCollapse = () => (
  <svg {...svg}>
    <path d="M3 8h10" />
  </svg>
);
const IconExpand = () => (
  <svg {...svg}>
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
  </svg>
);
export const IconSidebar = ({ side = 'left' }: { side?: 'left' | 'right' }) => (
  <svg {...svg}>
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d={side === 'left' ? 'M6 2.5v11' : 'M10 2.5v11'} />
  </svg>
);
