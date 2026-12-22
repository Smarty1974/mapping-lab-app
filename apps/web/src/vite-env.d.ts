/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" nella build per GitHub Pages. */
  readonly VITE_PUBLIC_DEMO?: string;
}

/** Versione dell'applicazione (package.json alla radice), inserita alla build. */
declare const __APP_VERSION__: string;
/** Commit e ora della build, inseriti alla build. */
declare const __APP_BUILD__: string;
