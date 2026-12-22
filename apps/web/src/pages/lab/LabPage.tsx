import { useEffect, useMemo, useRef, useState } from 'react';
import { isInlineCopybook } from '@mapping-lab/spec-model';
import { CodegenDialog } from './components/codegen-dialog/CodegenDialog';
import { CopybookLibrary } from './components/copybooks/CopybookLibrary';
import { FunctionHelp } from './components/function-help/FunctionHelp';
import { InputsPanel } from './components/inputs-panel/InputsPanel';
import { Palette } from './components/palette/Palette';
import { DRAG_MIME, type PaletteItem } from './components/palette/snippets';
import { Results } from './components/results/Results';
import { RulesDialog } from './components/rules/RulesDialog';
import { ScenarioBar } from './components/scenarios/ScenarioBar';
import { browserStore, serverStore } from './hooks/ruleStore';
import { Toolbar } from './components/toolbar/Toolbar';
import { YamlEditor, type DropPoint, type YamlEditorHandle } from './components/yaml-editor/YamlEditor';
import { useLab } from './hooks/useLab';
import { appendToSection, insertField, insertText, insertValidation, type InsertResult } from './yaml/insert';
import styles from './LabPage.module.css';

/** Il laboratorio: regola YAML a sinistra, dati di prova e risultati con evidenza a destra. */
export function LabPage() {
  const lab = useLab();
  const editor = useRef<YamlEditorHandle>(null);
  const [help, setHelp] = useState(false);
  const [codegen, setCodegen] = useState(false);
  const [library, setLibrary] = useState(false);
  const [rules, setRules] = useState<null | 'list' | 'save'>(null);

  /** Salva sulla regola aperta; se non è mai stata salvata, chiede nome e posto. */
  const quickSave = () => {
    const c = lab.current;
    if (!c) return setRules('save');
    const store = c.where === 'server' ? serverStore(lab.apiUrl) : browserStore;
    lab
      .saveRule(store, c.id, c.name)
      .then(() => setNotice(`Salvata «${c.name}»`))
      .catch((e: unknown) => {
        setNotice(e instanceof Error ? e.message : String(e));
        setRules('save');
      });
  };
  const [palette, setPalette] = useState(() => {
    try {
      return localStorage.getItem('mapping-lab:palette') !== 'off';
    } catch {
      return true;
    }
  });
  const [notice, setNotice] = useState<string | null>(null);
  // Testo aggiornato anche fra inserimenti consecutivi nello stesso evento («mappa tutte le colonne»).
  const yamlRef = useRef(lab.yaml);
  yamlRef.current = lab.yaml;

  useEffect(() => {
    try {
      localStorage.setItem('mapping-lab:palette', palette ? 'on' : 'off');
    } catch {
      // nessuna persistenza: pazienza
    }
  }, [palette]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  /** Copybook citati dalla regola per nome (non quelli scritti nel YAML). */
  const referenced = useMemo(() => {
    const spec = lab.parsed.spec;
    if (!spec) return [];
    const refs = [
      ...lab.fileSources.map((s) => s.copybook),
      ...spec.targets.map((t) => t.output?.copybook),
    ].filter((r): r is string => !!r && !isInlineCopybook(r));
    return [...new Set(refs)];
  }, [lab.parsed.spec, lab.fileSources]);

  /** Inserisce un pezzo della palette: i blocchi nella loro sezione, il resto dove lo si lascia o al cursore. */
  const insertItem = (item: PaletteItem, at?: DropPoint) => {
    const yaml = yamlRef.current;
    let r: InsertResult;
    switch (item.kind) {
      case 'block':
        r = appendToSection(yaml, item.section, item.snippet);
        break;
      case 'field':
        r = insertField(yaml, item.snippet, at?.line);
        break;
      case 'check':
        r = insertValidation(yaml, item.snippet);
        break;
      default:
        r = insertText(yaml, at?.offset ?? editor.current?.cursor().offset ?? yaml.length, item.snippet);
    }
    if (r.message) {
      setNotice(r.message);
      return;
    }
    yamlRef.current = r.text;
    lab.setYaml(r.text);
    editor.current?.setCursor(r.cursor);
    if (item.kind !== 'expr') setNotice(`Inserito «${item.label}» alla riga ${r.line}`);
  };

  const onDropData = (data: string, at: DropPoint) => {
    try {
      insertItem(JSON.parse(data) as PaletteItem, at);
    } catch {
      // trascinamento non riconosciuto
    }
  };
  const { diagnostics } = lab.parsed;
  const errors = diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = diagnostics.length - errors;

  // Ctrl/Cmd + Invio esegue la regola da qualunque punto.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!errors) void lab.run();
      }
      // Ctrl/Cmd + S salva la regola con scenari e dataset.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !rules) {
        e.preventDefault();
        quickSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors, lab, rules]);

  const exportYaml = () => {
    const url = URL.createObjectURL(new Blob([lab.yaml], { type: 'text/yaml;charset=utf-8' }));
    const name = `${lab.parsed.spec?.key || 'regola'}.yaml`;
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={styles.page}>
      <Toolbar
        specKey={lab.parsed.spec?.key ?? ''}
        specVersion={lab.parsed.spec?.version ?? ''}
        engine={lab.engine}
        onEngine={lab.setEngine}
        apiUrl={lab.apiUrl}
        onApiUrl={lab.setApiUrl}
        canRun={errors === 0}
        running={lab.running}
        onRun={() => void lab.run()}
        onExample={lab.loadExample}
        onNew={lab.reset}
        onImport={lab.setYaml}
        onExport={exportYaml}
        onCodegen={() => setCodegen(true)}
        ruleName={lab.current?.name}
        ruleWhere={lab.current?.where}
        dirty={lab.dirty}
        onRules={() => setRules('list')}
        onSave={quickSave}
      />
      <main className={styles.workspace}>
        <section className={styles.editorPane} aria-label="Regola">
          <div className={styles.paneHeader}>
            <h2>Regola YAML</h2>
            <span className={styles.badges}>
              {errors > 0 && <span className={styles.badgeError}>{errors} errori</span>}
              {warnings > 0 && <span className={styles.badgeWarning}>{warnings} avvisi</span>}
              {!diagnostics.length && <span className={styles.badgeOk}>valida</span>}
            </span>
            <button type="button" className={styles.linkish} onClick={() => setPalette((v) => !v)} aria-pressed={palette} title="Blocchi, campi e funzioni da trascinare nell'editor">
              Palette
            </button>
            <button type="button" className={styles.linkish} onClick={() => setLibrary(true)} title="Libreria dei copybook COBOL">
              Copybook{referenced.some((r) => !Object.keys(lab.copybooks).some((k) => k.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '') === r.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, ''))) ? ' ⚠' : ''}
            </button>
            <button type="button" className={styles.linkish} onClick={() => setHelp((h) => !h)} aria-expanded={help}>
              Funzioni
            </button>
          </div>
          {help && <FunctionHelp onClose={() => setHelp(false)} />}
          <div className={styles.editorRow}>
            {palette && <Palette sources={lab.fileSources} copybooks={lab.copybooks} csvColumns={lab.csvColumns} onInsert={(i) => insertItem(i)} />}
            <YamlEditor ref={editor} value={lab.yaml} onChange={lab.setYaml} diagnostics={diagnostics} dropMime={DRAG_MIME} onDropData={onDropData} />
          </div>
          {lab.datasetNotice ? (
            <p className={styles.notice} role="status">
              {lab.datasetNotice.text}
              {lab.datasetNotice.undoYaml !== undefined && (
                <button type="button" className={styles.noticeAction} onClick={lab.undoSourceRemoval}>
                  Annulla
                </button>
              )}
              <button type="button" className={styles.noticeClose} onClick={lab.dismissDatasetNotice} aria-label="Chiudi">
                ×
              </button>
            </p>
          ) : (
            notice && (
              <p className={styles.notice} role="status">
                {notice}
              </p>
            )
          )}
          {diagnostics.length > 0 && (
            <ul className={styles.diagnostics} aria-label="Segnalazioni">
              {diagnostics.map((d, i) => (
                <li key={i}>
                  <button type="button" data-severity={d.severity} onClick={() => d.line && editor.current?.revealLine(d.line, d.column)}>
                    <span className={styles.sev}>{d.severity === 'error' ? 'errore' : d.severity === 'warning' ? 'avviso' : 'info'}</span>
                    {d.line && <span className={styles.pos}>riga {d.line}</span>}
                    <span className={styles.msg}>{d.message}</span>
                    {d.path && <code className={styles.path}>{d.path}</code>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={styles.rightPane}>
          <div className={styles.inputsPane} aria-label="Dati di prova">
            <ScenarioBar
              scenarios={lab.scenarios}
              active={lab.active}
              runAll={lab.runAll}
              running={lab.running}
              canRun={errors === 0}
              onSelect={lab.selectScenario}
              onAdd={(from) => lab.addScenario(from)}
              onRename={lab.renameScenario}
              onDelete={lab.deleteScenario}
              onImport={lab.importScenarios}
              onRunAll={() => void lab.runAllScenarios()}
              onCloseRunAll={() => lab.setRunAll(null)}
            />
            <InputsPanel scenarioId={lab.active.id} sources={lab.fileSources} inputs={lab.inputs} copybooks={lab.copybooks} onChange={lab.setInput} />
          </div>
          <div className={styles.resultsPane} aria-label="Risultati">
            <Results result={lab.result} running={lab.running} stale={lab.stale} error={lab.runError} />
          </div>
        </section>
      </main>
      {codegen && (
        <CodegenDialog yaml={lab.yaml} specKey={lab.parsed.spec?.key ?? 'regola'} sources={lab.fileSources} scenarios={lab.scenarios} copybooks={lab.copybooks} onClose={() => setCodegen(false)} />
      )}
      {rules && <RulesDialog lab={lab} saveFirst={rules === 'save'} onClose={() => setRules(null)} onNotice={setNotice} />}
      {library && <CopybookLibrary copybooks={lab.copybooks} referenced={referenced} onSave={lab.saveCopybook} onDelete={lab.deleteCopybook} onClose={() => setLibrary(false)} />}
    </div>
  );
}
