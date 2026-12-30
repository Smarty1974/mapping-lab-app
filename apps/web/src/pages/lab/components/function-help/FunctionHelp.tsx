import { FUNCTIONS, type FunctionKind } from '@mapping-lab/spec-model';
import styles from './FunctionHelp.module.css';

const GROUPS: [FunctionKind, string][] = [
  ['scalar', 'Valori (riga per riga)'],
  ['predicate', 'Condizioni e validazioni'],
  ['aggregate', 'Aggregati (in window e reconcile)'],
  ['window', 'Finestre'],
  ['group', 'Raggruppamento'],
];

/** Riepilogo del linguaggio: funzioni, riferimenti e operatori. */
export function FunctionHelp({ onClose }: { onClose(): void }) {
  return (
    <div className={styles.popover} role="dialog" aria-label="Funzioni disponibili">
      <header>
        <strong>Linguaggio delle espressioni</strong>
        <button type="button" onClick={onClose} aria-label="Chiudi">
          ✕
        </button>
      </header>
      <section>
        <h4>Riferimenti</h4>
        <ul>
          <li><code>src.&lt;passo&gt;.&lt;colonna&gt;</code> colonna di un passo letto (anche attraverso una join)</li>
          <li><code>&lt;campo&gt;</code> campo già calcolato nello stesso mapping; altrimenti colonna del passo letto (se è uno solo)</li>
          <li><code>tgt.&lt;campo&gt;</code> campo del target (in reconcile)</li>
          <li><code>$rows</code> le righe del gruppo, es. <code>count($rows)</code>, <code>count(src.clienti.$rows)</code></li>
          <li><code>rej.&lt;campo&gt;</code> righe scartate (solo reconcile)</li>
          <li>Operatori: <code>= != &lt; &lt;= &gt; &gt;= + - * / and or not</code></li>
        </ul>
      </section>
      {GROUPS.map(([kind, title]) => (
        <section key={kind}>
          <h4>{title}</h4>
          <ul>
            {Object.entries(FUNCTIONS)
              .filter(([, f]) => f.kind === kind)
              .map(([name, f]) => (
                <li key={name}>
                  <code>{f.signature}</code> {f.doc}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
