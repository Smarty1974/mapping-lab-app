/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" nella build per GitHub Pages. */
  readonly VITE_PUBLIC_DEMO?: string;
}
