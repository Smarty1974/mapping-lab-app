import { columnsOf, CopybookParseError, parseCopybook, type Layout } from '@mapping-lab/cobol';

/** Il valore di `copybook:` è il testo del copybook (blocco YAML su più righe) o un nome della libreria? */
export function isInlineCopybook(ref: string): boolean {
  return ref.includes('\n') || /^\s*\d{1,2}\s+[\w-]+/.test(ref);
}

export interface ResolvedCopybook {
  name: string;
  text: string | null;
  inline: boolean;
}

/** Trova il testo del copybook: scritto nel YAML o nella libreria (nome esatto, poi senza estensione e maiuscole). */
export function resolveCopybook(ref: string, library: Record<string, string> = {}): ResolvedCopybook {
  if (isInlineCopybook(ref)) return { name: 'copybook nel YAML', text: ref, inline: true };
  const norm = (s: string) => s.toUpperCase().replace(/\.(CPY|COB|CBL|TXT)$/, '');
  const hit = library[ref] ?? Object.entries(library).find(([k]) => norm(k) === norm(ref))?.[1];
  return { name: ref, text: hit ?? null, inline: false };
}

/** Tracciato del copybook, o l'errore. */
export function layoutOf(ref: string, library: Record<string, string> = {}): { layout?: Layout; error?: string; missing?: boolean; name: string } {
  const r = resolveCopybook(ref, library);
  if (r.text === null) return { missing: true, name: r.name };
  try {
    return { layout: parseCopybook(r.text), name: r.name };
  } catch (e) {
    return { error: e instanceof CopybookParseError ? e.message : String(e), name: r.name };
  }
}

export { columnsOf };
