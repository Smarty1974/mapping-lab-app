import { useEffect, useRef, useState } from 'react';
import { ThemeToggle } from '@/components/theme-toggle';
import { useTheme } from '@/theme';
import type { EngineMode } from '../../hooks/useLab';
import styles from './Toolbar.module.css';

export interface ToolbarProps {
  specKey: string;
  specVersion: string;
  engine: EngineMode;
  onEngine(mode: EngineMode): void;
  apiUrl: string;
  onApiUrl(url: string): void;
  canRun: boolean;
  running: boolean;
  onRun(): void;
  onExample(): void;
  onNew(): void;
  onImport(text: string): void;
  onExport(): void;
  onCodegen(): void;
  /** Regola salvata aperta (nome e dove) e modifiche non salvate. */
  ruleName?: string;
  ruleWhere?: 'browser' | 'server';
  dirty: boolean;
  onRules(): void;
  onSave(): void;
}

type ServiceState = 'checking' | 'up' | 'down';

/** Controlla ogni 15 secondi che il microservizio risponda su /health. */
function useServiceStatus(enabled: boolean, apiUrl: string): ServiceState {
  const [state, setState] = useState<ServiceState>('checking');
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const base = apiUrl.trim().replace(/\/+$/, '');
    const check = async () => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 3000);
        const r = await fetch(`${base}/health`, { signal: ctrl.signal });
        clearTimeout(t);
        if (alive) setState(r.ok ? 'up' : 'down');
      } catch {
        if (alive) setState('down');
      }
    };
    setState('checking');
    void check();
    const id = setInterval(check, 15000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [enabled, apiUrl]);
  return state;
}

const SERVICE_TEXT: Record<ServiceState, string> = {
  checking: 'verifica…',
  up: 'collegato',
  down: 'non raggiungibile',
};

/** Build per GitHub Pages (VITE_PUBLIC_DEMO=true): nessun microservizio sulla stessa origine. */
const PUBLIC_DEMO = import.meta.env?.VITE_PUBLIC_DEMO === 'true';

/** Versione dell'applicazione e build (inserite da Vite; assenti in build diverse). */
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';
const APP_BUILD = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : '';

export function Toolbar(p: ToolbarProps) {
  const service = useServiceStatus(p.engine === 'service', p.apiUrl);
  const { theme, setTheme } = useTheme();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <header className={styles.toolbar}>
      <div className={styles.group}>
        <span className={styles.brand}>
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="currentColor" />
            <path d="M8 9h6v4H8zM8 19h6v4H8zM18 14h6v4h-6z" fill="#fff" />
            <path d="M14 11h2v5h2M14 21h2v-5" stroke="#fff" strokeWidth="1.6" fill="none" />
          </svg>
          Mapping Lab
          {APP_VERSION && (
            <span className={styles.appVersion} title={`Versione dell'applicazione${APP_BUILD ? ` · build ${APP_BUILD}` : ''}`}>
              v{APP_VERSION}
            </span>
          )}
        </span>
        {PUBLIC_DEMO && (
          <span className={styles.demo} title="Versione pubblicata su GitHub Pages: regole, dati di prova e generazione del codice girano nel browser. Per il microservizio avvia l'immagine (docker run -p 8080:8080 ghcr.io/smarty1974/mapping-lab-app) e scrivi il suo indirizzo in «Microservizio».">
            demo
          </span>
        )}
        <span className={styles.separator}>/</span>
        <span className={styles.specName} title="Regola aperta: key e version scritte nel YAML (non è la versione dell'applicazione)">
          {p.specKey || 'regola senza key'} <span className={styles.version}>regola {p.specVersion}</span>
        </span>
        <span
          className={p.dirty ? styles.saveStateDirty : styles.saveState}
          title={p.ruleName ? `Salvata come «${p.ruleName}» ${p.ruleWhere === 'server' ? 'sul server' : 'nel browser'}${p.dirty ? ': ci sono modifiche non salvate' : ''}` : 'Non ancora salvata'}
        >
          {p.ruleName ? `${p.ruleWhere === 'server' ? '☁' : '◼'} ${p.ruleName}${p.dirty ? ' •' : ''}` : 'non salvata'}
        </span>
      </div>
      <div className={styles.group}>
        <button type="button" className={styles.button} onClick={p.onRules} title="Regole salvate: apri, salva con nome, duplica, esporta">
          Regole
        </button>
        <button type="button" className={p.dirty ? styles.buttonAccent : styles.button} onClick={p.onSave} title={`Salva regola, scenari e dataset (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'}S)`}>
          Salva{p.dirty ? ' •' : ''}
        </button>
        <button type="button" className={styles.button} onClick={p.onExample}>
          Esempio
        </button>
        <button type="button" className={styles.button} onClick={p.onNew}>
          Nuova
        </button>
        <button type="button" className={styles.button} onClick={() => fileRef.current?.click()}>
          Importa YAML
        </button>
        <button type="button" className={styles.button} onClick={p.onExport}>
          Esporta YAML
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".yaml,.yml,text/yaml"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) p.onImport(await f.text());
            e.target.value = '';
          }}
        />
      </div>
      <div className={styles.spacer} />
      <div className={styles.group}>
        <div className={styles.segmented} role="radiogroup" aria-label="Motore di esecuzione">
          {(
            [
              ['browser', 'Nel browser'],
              ['service', 'Microservizio'],
            ] as [EngineMode, string][]
          ).map(([mode, label]) => (
            <button key={mode} type="button" role="radio" aria-checked={p.engine === mode} className={p.engine === mode ? styles.segActive : styles.seg} onClick={() => p.onEngine(mode)}>
              {label}
            </button>
          ))}
        </div>
        {p.engine === 'service' && (
          <input
            className={`input ${styles.url}`}
            value={p.apiUrl}
            onChange={(e) => p.onApiUrl(e.target.value)}
            placeholder="vuoto = stessa origine"
            aria-label="Indirizzo del microservizio"
          />
        )}
        {p.engine === 'service' && (
          <span className={styles.service} data-state={service} title="Stato di /health del microservizio" role="status">
            <span className={styles.serviceDot} />
            {SERVICE_TEXT[service]}
          </span>
        )}
        <button type="button" className={styles.button} onClick={p.onCodegen} disabled={!p.canRun} title="Genera un progetto Quarkus o Spark dalla regola">
          Genera codice
        </button>
        <button type="button" className={`${styles.button} ${styles.primary}`} onClick={p.onRun} disabled={!p.canRun || p.running} title="Ctrl+Invio">
          {p.running ? 'Esecuzione…' : '▶ Esegui'}
        </button>
        <ThemeToggle value={theme} onChange={setTheme} />
      </div>
    </header>
  );
}
