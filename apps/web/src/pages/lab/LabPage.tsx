import { useEffect, useMemo, useRef, useState } from 'react';
import { convertLegacy, isInlineCopybook, setYamlKey, type PathTarget } from '@mapping-lab/spec-model';
import { CodegenDialog } from './components/codegen-dialog/CodegenDialog';
import { CopybookLibrary } from './components/copybooks/CopybookLibrary';
import { ExportDialog } from './components/export-dialog/ExportDialog';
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
import { SqlView } from './components/sql-view/SqlView';
import { CollapsedBar, IconSidebar, PaneControls } from './components/layout/PaneControls';
import { Splitter } from './components/layout/Splitter';
import { DEFAULT_LAYOUT, useLayout, type Pane } from './hooks/useLayout';
import { useLab } from './hooks/useLab';
import { appendToSection, insertField, insertText, insertValidation, type InsertResult } from './yaml/insert';
import styles from './LabPage.module.css';

/** Il laboratorio: regola YAML a sinistra, dati di prova e risultati con evidenza a destra. */
export function LabPage() {
  const lab = useLab();
  const editor = useRef<YamlEditorHandle>(null);
  const [help, setHelp] = useState(false);
  const [codegen, setCodegen] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** Percorso ufficiale di una sorgente o di un target: si scrive nello YAML (path). */
  const setOfficialPath = (where: PathTarget, path: string): string | null => {
    const r = setYamlKey(lab.yaml, where, 'path', path);
    if ('error' in r) return r.error;
    if (r.yaml !== lab.yaml) lab.setYaml(r.yaml);
    return null;
  };
  const [library, setLibrary] = useState(false);
  const [rules, setRules] = useState<null | 'list' | 'save'>(null);
  /** Formato precedente → pipeline: stessa regola, stessi risultati; lo YAML resta annullabile con Ctrl+Z. */
  const convertToPipeline = () => {
    const r = convertLegacy(lab.yaml, { copybooks: lab.copybooks, columns: lab.csvColumns });
    if (r.error || !r.yaml) return setNotice(r.error ?? 'conversione non riuscita');
    lab.setYaml(r.yaml);
    setNotice(r.warnings.length ? `Convertita nel formato pipeline · da ricontrollare: ${r.warnings.join(' · ')}` : 'Convertita nel formato pipeline: stessi passi, stessi risultati');
  };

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
  const layout = useLayout();
  // Vista della regola: lo YAML (modificabile) o lo Spark SQL generato da esso (sola lettura)
  const [view, setView] = useState<'yaml' | 'sql'>(() => {
    try {
      return localStorage.getItem('mapping-lab:editor-view') === 'sql' ? 'sql' : 'yaml';
    } catch {
      return 'yaml';
    }
  });
  const [sqlIndex, setSqlIndex] = useState(true);
  useEffect(() => {
    try {
      localStorage.setItem('mapping-lab:editor-view', view);
    } catch {
      // nessuna persistenza
    }
  }, [view]);
  const L = layout.layout;
  const palette = L.palette;
  const [notice, setNotice] = useState<string | null>(null);
  // Testo aggiornato anche fra inserimenti consecutivi nello stesso evento («mappa tutte le colonne»).
  const yamlRef = useRef(lab.yaml);
  yamlRef.current = lab.yaml;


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
      // Alt + 1/2/3: regola, dati, risultati a tutto schermo (di nuovo per tornare); Esc ripristina.
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[0-3]$/.test(e.code)) {
        e.preventDefault();
        const pane = ({ Digit1: 'editor', Digit2: 'inputs', Digit3: 'results' } as Record<string, Pane>)[e.code];
        if (pane) layout.toggleFocus(pane);
        else layout.exitFocus();
      }
      if (e.key === 'Escape' && L.focus && !e.defaultPrevented && !rules && !codegen && !exporting && !library && !help) layout.exitFocus();
      // Ctrl/Cmd + S salva la regola con scenari e dataset.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !rules) {
        e.preventDefault();
        quickSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors, lab, rules, codegen, exporting, library, help, L.focus, layout]);

  const f = L.focus;
  const rightCollapsed = L.collapsed.inputs && L.collapsed.results;
  const show = {
    editor: f ? f === 'editor' : !L.collapsed.editor,
    right: f ? f !== 'editor' : !rightCollapsed,
    inputs: f ? f === 'inputs' : !L.collapsed.inputs,
    results: f ? f === 'results' : !L.collapsed.results,
  };
  const columns = f
    ? '1fr'
    : [
        L.collapsed.editor ? '36px' : rightCollapsed ? 'minmax(0, 1fr)' : `minmax(0, ${L.editorWidth}%)`,
        ...(show.editor && show.right ? ['1px'] : []),
        rightCollapsed ? '36px' : 'minmax(0, 1fr)',
      ].join(' ');
  const rows = f ? '1fr' : L.collapsed.inputs ? 'auto minmax(0, 1fr)' : L.collapsed.results ? 'minmax(0, 1fr) auto' : `minmax(0, ${L.inputsHeight}%) 1px minmax(0, 1fr)`;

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
        onExport={() => setExporting(true)}
        onCodegen={() => setCodegen(true)}
        ruleName={lab.current?.name}
        ruleWhere={lab.current?.where}
        dirty={lab.dirty}
        onRules={() => setRules('list')}
        onSave={quickSave}
        onResetLayout={layout.reset}
        layoutChanged={JSON.stringify({ ...L, palette: 0, steps: 0 }) !== JSON.stringify({ ...DEFAULT_LAYOUT, palette: 0, steps: 0 })}
      />
      <main className={styles.workspace} style={{ gridTemplateColumns: columns }} data-focus={f ?? undefined}>
        {!f && L.collapsed.editor && <CollapsedBar pane="editor" layout={layout} vertical />}
        <section className={styles.editorPane} aria-label="Regola" hidden={!show.editor}>
          <div className={styles.paneHeader}>
            <div className={styles.viewSwitch} role="tablist" aria-label="Vista della regola">
              <button type="button" role="tab" aria-selected={view === 'yaml'} className={styles.viewTab} onClick={() => setView('yaml')} title="Regola YAML (modificabile)">
                YAML
              </button>
              <button type="button" role="tab" aria-selected={view === 'sql'} className={styles.viewTab} onClick={() => setView('sql')} title="Spark SQL generato dalla regola, aggiornato a ogni modifica (sola lettura)">
                Spark SQL
              </button>
            </div>
            <span className={styles.badges}>
              {errors > 0 && <span className={styles.badgeError}>{errors} errori</span>}
              {warnings > 0 && <span className={styles.badgeWarning}>{warnings} avvisi</span>}
              {!diagnostics.length && <span className={styles.badgeOk}>valida</span>}
            </span>
            {view === 'yaml' ? (
              <button type="button" className={styles.linkish} onClick={layout.togglePalette} aria-pressed={palette} title={palette ? 'Nascondi la palette' : "Mostra la palette: blocchi, campi e funzioni da trascinare nell'editor"}>
                <IconSidebar /> Palette
              </button>
            ) : (
              <button type="button" className={styles.linkish} onClick={() => setSqlIndex((v) => !v)} aria-pressed={sqlIndex} title={sqlIndex ? 'Nascondi l’indice delle viste' : 'Mostra l’indice delle viste dello script'}>
                <IconSidebar /> Indice
              </button>
            )}
            <button type="button" className={styles.linkish} onClick={() => setLibrary(true)} title="Libreria dei copybook COBOL">
              Copybook{referenced.some((r) => !Object.keys(lab.copybooks).some((k) => k.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '') === r.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, ''))) ? ' ⚠' : ''}
            </button>
            {view === 'yaml' && (
              <button type="button" className={styles.linkish} onClick={() => editor.current?.find(true)} title="Cerca e sostituisci nello YAML (⌘F / Ctrl+F cerca, ⌘⌥F / Ctrl+H sostituisce)">
                Cerca
              </button>
            )}
            {view === 'yaml' && (
              <button type="button" className={styles.linkish} onClick={() => setHelp((h) => !h)} aria-expanded={help}>
                Funzioni
              </button>
            )}
            <PaneControls pane="editor" layout={layout} />
          </div>
          {help && view === 'yaml' && <FunctionHelp onClose={() => setHelp(false)} />}
          {lab.parsed.spec?.format === 'legacy' && view === 'yaml' && (
            <div className={styles.legacyBar} role="note">
              <span>
                Regola nel <strong>formato precedente</strong> (sources, mapping, reduce…): il formato attuale è <code>pipeline</code>, con passi che hanno un nome.
              </span>
              <button type="button" className={styles.legacyBtn} onClick={convertToPipeline}>
                Converti al formato pipeline
              </button>
            </div>
          )}
          <div className={styles.editorRow} hidden={view !== 'yaml'}>
            {palette && <Palette sources={lab.fileSources} copybooks={lab.copybooks} csvColumns={lab.csvColumns} onInsert={(i) => insertItem(i)} />}
            <YamlEditor ref={editor} value={lab.yaml} onChange={lab.setYaml} diagnostics={diagnostics} dropMime={DRAG_MIME} onDropData={onDropData} />
          </div>
          {view === 'sql' && <SqlView spec={errors ? null : (lab.parsed.spec ?? null)} copybooks={lab.copybooks} inputs={lab.inputs} showIndex={sqlIndex} errors={errors} yaml={lab.yaml} onYamlChange={lab.setYaml} />}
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
        {show.editor && show.right && <Splitter orientation="vertical" value={L.editorWidth} initial={DEFAULT_LAYOUT.editorWidth} label="Larghezza della regola" onChange={layout.setEditorWidth} />}
        {!f && rightCollapsed && (
          <div className={styles.rightStrip}>
            <CollapsedBar pane="inputs" layout={layout} vertical />
            <CollapsedBar pane="results" layout={layout} vertical />
          </div>
        )}
        <section className={styles.rightPane} hidden={!show.right} style={{ gridTemplateRows: rows }}>
          {!f && L.collapsed.inputs && <CollapsedBar pane="inputs" layout={layout} />}
          <div className={styles.inputsPane} aria-label="Dati di prova" hidden={!show.inputs}>
            <div className={styles.paneHeaderSlim}>
              <h2>Dati di prova</h2>
              <PaneControls pane="inputs" layout={layout} />
            </div>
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
            <InputsPanel scenarioId={lab.active.id} sources={lab.fileSources} inputs={lab.inputs} copybooks={lab.copybooks} onChange={lab.setInput} onSetPath={(n, p) => setOfficialPath({ kind: 'source', name: n }, p)} />
          </div>
          {show.inputs && show.results && <Splitter orientation="horizontal" value={L.inputsHeight} initial={DEFAULT_LAYOUT.inputsHeight} label="Altezza dei dati di prova" onChange={layout.setInputsHeight} />}
          <div className={styles.resultsPane} aria-label="Risultati" hidden={!show.results}>
            <div className={styles.paneHeaderSlim}>
              <h2>Risultati</h2>
              <button type="button" className={styles.linkish} onClick={layout.toggleSteps} aria-pressed={L.steps} title={L.steps ? 'Nascondi l’elenco dei passi della pipeline' : 'Mostra l’elenco dei passi della pipeline'}>
                <IconSidebar /> Passi
              </button>
              <PaneControls pane="results" layout={layout} />
            </div>
            <Results
              reportName={lab.parsed.spec?.report?.name}
              result={lab.result}
              running={lab.running}
              stale={lab.stale}
              error={lab.runError}
              showSteps={L.steps}
              official={{ targets: lab.parsed.spec?.targets ?? [], copybooks: lab.copybooks, onSetPath: (t, p) => setOfficialPath({ kind: 'target', name: t }, p) }}
            />
          </div>
          {!f && L.collapsed.results && <CollapsedBar pane="results" layout={layout} />}
        </section>
      </main>
      {codegen && (
        <CodegenDialog yaml={lab.yaml} specKey={lab.parsed.spec?.key ?? 'regola'} sources={lab.fileSources} scenarios={lab.scenarios} copybooks={lab.copybooks} onClose={() => setCodegen(false)} />
      )}
      {exporting && <ExportDialog yaml={lab.yaml} spec={lab.parsed.spec} copybooks={lab.copybooks} inputs={lab.inputs} onClose={() => setExporting(false)} />}
      {rules && <RulesDialog lab={lab} saveFirst={rules === 'save'} onClose={() => setRules(null)} onNotice={setNotice} />}
      {library && <CopybookLibrary copybooks={lab.copybooks} referenced={referenced} onSave={lab.saveCopybook} onDelete={lab.deleteCopybook} onClose={() => setLibrary(false)} />}
    </div>
  );
}
