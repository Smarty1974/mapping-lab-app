import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import styles from './Layout.module.css';

/**
 * Separatore trascinabile fra due sezioni. `value` è la dimensione della prima sezione in % del contenitore
 * (il genitore del separatore). Frecce per spostarlo da tastiera, doppio clic per tornare a `initial`.
 */
export function Splitter({
  orientation,
  value,
  initial,
  label,
  onChange,
}: {
  /** vertical: separa due colonne (si trascina in orizzontale); horizontal: separa due righe. */
  orientation: 'vertical' | 'horizontal';
  value: number;
  initial: number;
  label: string;
  onChange(v: number): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const vertical = orientation === 'vertical';

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const parent = ref.current?.parentElement;
    if (!parent || e.button !== 0) return;
    e.preventDefault();
    const box = parent.getBoundingClientRect();
    const move = (ev: globalThis.PointerEvent) => {
      const v = vertical ? ((ev.clientX - box.left) / box.width) * 100 : ((ev.clientY - box.top) / box.height) * 100;
      onChange(Math.round(v * 10) / 10);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove(styles.resizing!, vertical ? styles.resizingCol! : styles.resizingRow!);
    };
    document.body.classList.add(styles.resizing!, vertical ? styles.resizingCol! : styles.resizingRow!);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    const less = vertical ? 'ArrowLeft' : 'ArrowUp';
    const more = vertical ? 'ArrowRight' : 'ArrowDown';
    if (e.key === less) onChange(value - step);
    else if (e.key === more) onChange(value + step);
    else if (e.key === 'Home') onChange(0);
    else if (e.key === 'End') onChange(100);
    else if (e.key === 'Enter') onChange(initial);
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={ref}
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      title={`${label}: trascina per ridimensionare, doppio clic per ripristinare`}
      className={vertical ? styles.splitterCol : styles.splitterRow}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onChange(initial)}
      onKeyDown={onKeyDown}
    />
  );
}
