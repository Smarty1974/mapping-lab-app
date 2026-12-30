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
  /** Riporta sezioni e dimensioni alla disposizione iniziale. */
  onResetLayout?(): void;
  layoutChanged?: boolean;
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
        <button type="button" className={styles.button} onClick={p.onExport} title="Esporta YAML, Spark SQL, configurazione di input e uscite e copybook">
          Esporta…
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
        {p.onResetLayout && p.layoutChanged && (
          <button type="button" className={styles.iconButton} onClick={p.onResetLayout} title="Ripristina la disposizione delle sezioni" aria-label="Ripristina la disposizione delle sezioni">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
              <path d="M7 2.5v11M7 8h7.5" />
            </svg>
          </button>
        )}
        <FullscreenButton className={styles.iconButton} />
        <ThemeToggle value={theme} onChange={setTheme} />
      </div>
    </header>
  );
}

/** Schermo intero del browser (come F11), per avere più spazio per le sezioni. */
function FullscreenButton({ className }: { className?: string }) {
  const [on, setOn] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement);
  useEffect(() => {
    const sync = () => setOn(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  if (typeof document === 'undefined' || !document.fullscreenEnabled) return null;
  const toggle = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
  const label = on ? 'Esci dallo schermo intero' : 'Schermo intero';
  return (
    <button type="button" className={className} onClick={toggle} aria-pressed={on} title={label} aria-label={label}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {on ? <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" /> : <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />}
      </svg>
    </button>
  );
}
