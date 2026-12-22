import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Lab } from '../../hooks/useLab';
import { browserStore, ConflictError, ruleFromFile, ruleToFile, serverHasRules, serverStore, slugify, type RuleStore, type RuleSummary, type Where } from '../../hooks/ruleStore';
import styles from './RulesDialog.module.css';

export interface RulesDialogProps {
  lab: Lab;
  /** Apertura dal pulsante «Salva» di una regola mai salvata: il riquadro di salvataggio in primo piano. */
  saveFirst?: boolean;
  onClose(): void;
  onNotice(text: string): void;
}

const WHERE_LABEL: Record<Where, string> = { browser: 'Nel browser', server: 'Sul server' };

const when = (iso: string) => new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

/** Regole salvate nel browser e sul server: salva, apri, duplica, esporta, elimina. */
export function RulesDialog({ lab, saveFirst, onClose, onNotice }: RulesDialogProps) {
  const [serverOk, setServerOk] = useState<boolean | null>(null);
  const [tab, setTab] = useState<Where>(lab.current?.where ?? 'browser');
  const [lists, setLists] = useState<Record<Where, RuleSummary[] | null>>({ browser: null, server: null });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [name, setName] = useState(lab.current?.name ?? lab.parsed.spec?.key ?? 'nuova regola');
  const [dest, setDest] = useState<Where>(lab.current?.where ?? 'browser');

  const stores = useMemo<Record<Where, RuleStore>>(() => ({ browser: browserStore, server: serverStore(lab.apiUrl) }), [lab.apiUrl]);

  const refresh = useCallback(
    async (where: Where) => {
      try {
        const list = await stores[where].list();
        setLists((l) => ({ ...l, [where]: list }));
      } catch (e) {
        setLists((l) => ({ ...l, [where]: [] }));
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [stores],
  );

  useEffect(() => {
    void refresh('browser');
    void serverHasRules(lab.apiUrl).then((ok) => {
      setServerOk(ok);
      if (ok) void refresh('server');
    });
  }, [lab.apiUrl, refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const id = slugify(name);
  const exists = lists[dest]?.some((r) => r.id === id) ?? false;
  const isCurrent = lab.current?.where === dest && lab.current.id === id;

  const save = () =>
    run(async () => {
      if (exists && !isCurrent && !confirm(`Esiste già una regola "${id}" ${WHERE_LABEL[dest].toLowerCase()}. Sovrascriverla?`)) return;
      try {
        await lab.saveRule(stores[dest], id, name.trim() || id, exists && !isCurrent);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        const c = e.current;
        if (!confirm(`${e.message}${c ? ` il ${when(c.savedAt)}` : ''}.\n\nSovrascrivere con la tua versione? (Annulla per tenere quella salvata: potrai aprirla dall'elenco)`)) return;
        await lab.saveRule(stores[dest], id, name.trim() || id, true);
      }
      await refresh(dest);
      setTab(dest);
      onNotice(`Regola «${name.trim() || id}» salvata ${WHERE_LABEL[dest].toLowerCase()}`);
      onClose();
    });

  const open = (where: Where, r: RuleSummary) =>
    run(async () => {
      if (lab.dirty && !confirm('Le modifiche alla regola aperta non sono salvate e andranno perse. Continuare?')) return;
      await lab.openRule(stores[where], r.id);
      onNotice(`Aperta «${r.name}» (${WHERE_LABEL[where].toLowerCase()})`);
      onClose();
    });

  const exportRule = (where: Where, r: RuleSummary) =>
    run(async () => {
      const doc = await stores[where].get(r.id);
      download(ruleToFile(doc), `${r.id}.mapping-lab.json`);
    });

  const duplicate = (where: Where, r: RuleSummary) =>
    run(async () => {
      const target = where;
      const newName = prompt('Nome della copia', `${r.name} (copia)`);
      if (!newName) return;
      const doc = await stores[where].get(r.id);
      const copyId = slugify(newName);
      if (lists[target]?.some((x) => x.id === copyId)) throw new Error(`esiste già una regola "${copyId}"`);
      await stores[target].put({ ...doc, id: copyId, name: newName }, 0);
      await refresh(target);
    });

  const remove = (where: Where, r: RuleSummary) =>
    run(async () => {
      if (!confirm(`Eliminare «${r.name}» ${WHERE_LABEL[where].toLowerCase()}?${where === 'server' ? ' (sul server ne resta una copia nella storia)' : ''}`)) return;
      await stores[where].remove(r.id);
      if (lab.current?.where === where && lab.current.id === r.id) lab.forgetCurrent();
      await refresh(where);
    });

  const importFile = () => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return;
      void run(async () => {
        const rule = ruleFromFile(await f.text());
        if (lab.dirty && !confirm('Le modifiche alla regola aperta non sono salvate e andranno perse. Continuare?')) return;
        lab.openRuleDoc(rule);
        setName(rule.name);
        onNotice(`Regola «${rule.name}» importata da ${f.name}: salvala per tenerla nell'elenco`);
        onClose();
      });
    };
    input.click();
  };

  const exportCurrent = () =>
    download(
      ruleToFile({ id, name: name.trim() || id, key: lab.parsed.spec?.key, specVersion: lab.parsed.spec?.version, yaml: lab.yaml, copybooks: lab.usedCopybooks(), scenarios: lab.scenarios }),
      `${id}.mapping-lab.json`,
    );

  const list = lists[tab];
  const q = filter.trim().toLowerCase();
  const shown = (list ?? []).filter((r) => !q || `${r.name} ${r.id} ${r.key ?? ''}`.toLowerCase().includes(q));

  return (
    <div className={styles.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label="Regole salvate">
        <header className={styles.header}>
          <h2>Regole</h2>
          <span className={styles.hint}>YAML, copybook usati, scenari e dataset di prova</span>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Chiudi">
            ×
          </button>
        </header>

        <section className={`${styles.save} ${saveFirst ? styles.saveFirst : ''}`} aria-label="Salva la regola aperta">
          <label className={styles.field}>
            <span>Nome</span>
            <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} autoFocus={saveFirst} spellCheck={false} />
          </label>
          <div className={styles.seg} role="radiogroup" aria-label="Dove salvare">
            {(['browser', 'server'] as Where[]).map((w) => (
              <button
                key={w}
                type="button"
                role="radio"
                aria-checked={dest === w}
                className={dest === w ? styles.segActive : styles.segBtn}
                disabled={w === 'server' && !serverOk}
                title={w === 'server' && !serverOk ? 'Archivio sul server non disponibile: serve il microservizio con DATA_DIR (vedi README)' : undefined}
                onClick={() => setDest(w)}
              >
                {WHERE_LABEL[w]}
              </button>
            ))}
          </div>
          <button type="button" className={styles.primary} disabled={busy || !name.trim()} onClick={() => void save()}>
            {isCurrent ? 'Salva' : exists ? 'Sovrascrivi' : 'Salva'}
          </button>
          <span className={styles.saveInfo}>
            id <code>{id}</code> · {lab.scenarios.length} scenari · {Object.keys(lab.usedCopybooks()).length} copybook
            {exists && !isCurrent && <strong className={styles.warn}> · esiste già</strong>}
          </span>
        </section>

        <div className={styles.tabsRow}>
          <div className={styles.tabs} role="tablist">
            {(['browser', 'server'] as Where[]).map((w) => (
              <button key={w} type="button" role="tab" aria-selected={tab === w} className={tab === w ? styles.tabActive : styles.tab} onClick={() => setTab(w)}>
                {WHERE_LABEL[w]} {lists[w] ? `(${lists[w]!.length})` : ''}
              </button>
            ))}
          </div>
          <input className={styles.filter} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Cerca…" aria-label="Cerca tra le regole" />
          <button type="button" className={styles.btn} onClick={importFile} title="Apre un file .mapping-lab.json esportato (regola, scenari, dataset)">
            Apri da file…
          </button>
          <button type="button" className={styles.btn} onClick={exportCurrent} title="Scarica la regola aperta con scenari e dataset in un file .mapping-lab.json">
            Esporta su file
          </button>
        </div>

        {error && <p className={styles.error}>{error}</p>}

        <div className={styles.listWrap}>
          {tab === 'server' && serverOk === false ? (
            <div className={styles.empty}>
              <p>
                <strong>Archivio sul server non disponibile.</strong> Serve il microservizio (modalità «Microservizio» o l'app aperta dal server) con la cartella dei dati
                attiva: variabile <code>DATA_DIR</code>. Con <code>npm run deploy:server</code> è già impostata.
              </p>
              <p>Nel frattempo puoi salvare nel browser oppure esportare su file.</p>
            </div>
          ) : list === null ? (
            <p className={styles.empty}>Caricamento…</p>
          ) : !shown.length ? (
            <p className={styles.empty}>{list.length ? 'Nessuna regola corrisponde alla ricerca.' : `Nessuna regola salvata ${WHERE_LABEL[tab].toLowerCase()}.`}</p>
          ) : (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>regola</th>
                  <th>key · versione</th>
                  <th className={styles.num}>scenari</th>
                  <th className={styles.num}>dimensione</th>
                  <th>salvata</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const mine = lab.current?.where === tab && lab.current.id === r.id;
                  return (
                    <tr key={r.id} data-current={mine || undefined}>
                      <td>
                        <button type="button" className={styles.link} onClick={() => void open(tab, r)} disabled={busy}>
                          {r.name}
                        </button>
                        {mine && <span className={styles.badge}>aperta{lab.dirty ? ' · modificata' : ''}</span>}
                        <div className={styles.sub}>{r.id}</div>
                      </td>
                      <td>
                        {r.key ?? '—'} <span className={styles.sub}>{r.specVersion}</span>
                      </td>
                      <td className={styles.num}>{r.scenarios}</td>
                      <td className={styles.num}>{kb(r.size)}</td>
                      <td>
                        {when(r.savedAt)} <span className={styles.sub}>rev. {r.revision}</span>
                      </td>
                      <td>
                        <div className={styles.actions}>
                        <button type="button" className={styles.btn} onClick={() => void open(tab, r)} disabled={busy}>
                          Apri
                        </button>
                        <button type="button" className={styles.btn} onClick={() => void duplicate(tab, r)} disabled={busy}>
                          Duplica
                        </button>
                        <button type="button" className={styles.btn} onClick={() => void exportRule(tab, r)} disabled={busy}>
                          Esporta
                        </button>
                        <button type="button" className={styles.btnDanger} onClick={() => void remove(tab, r)} disabled={busy}>
                          Elimina
                        </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <footer className={styles.footer}>
          Nel browser: solo su questo computer e questo browser. Sul server: condivise con chi usa la stessa installazione; a ogni salvataggio resta la versione precedente
          (ultime 10).
        </footer>
      </div>
    </div>
  );
}
