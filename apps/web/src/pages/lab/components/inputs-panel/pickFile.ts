/**
 * Scelta dei file dei dati di prova, con la possibilità di ricaricarli.
 *
 * Dove il browser lo permette (Chrome, Edge) si usa la File System Access API: il laboratorio tiene il
 * riferimento al file e «Ricarica» ne legge la versione attuale dal disco, anche se nel frattempo è
 * cambiato. Altrove (Safari, Firefox) si usa il normale selettore di file e «Ricarica» rilegge la copia
 * scelta; se il file è cambiato sul disco il browser non la può più leggere e si sceglie di nuovo.
 */

export interface PickedFile {
  name: string;
  bytes: Uint8Array;
  /** Quando è stato letto. */
  at: Date;
}

interface Remembered {
  name: string;
  at: Date;
  handle?: { getFile(): Promise<File> };
  file?: File;
}

// In memoria per la sessione: i riferimenti ai file non si possono salvare nel localStorage.
const remembered = new Map<string, Remembered>();

type PickerWindow = Window & {
  showOpenFilePicker?: (o: { multiple?: boolean; excludeAcceptAllOption?: boolean; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<{ getFile(): Promise<File> }[]>;
};

async function read(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Sceglie un file; null se l'utente annulla. */
export async function pickFile(key: string, accept: string[]): Promise<PickedFile | null> {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker && window.self === window.top) {
    try {
      const [handle] = await w.showOpenFilePicker({ multiple: false, types: [{ description: 'Dati di prova', accept: { 'application/octet-stream': accept } }] });
      if (!handle) return null;
      const file = await handle.getFile();
      const at = new Date();
      remembered.set(key, { name: file.name, at, handle });
      return { name: file.name, bytes: await read(file), at };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
      // Selettore non permesso in questo contesto (iframe, permessi): si passa a quello classico.
    }
  }
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept.join(',');
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
  if (!file) return null;
  return remember(key, file);
}

/** Un file arrivato per trascinamento: si ricorda per «Ricarica». */
export async function remember(key: string, file: File): Promise<PickedFile> {
  const at = new Date();
  remembered.set(key, { name: file.name, at, file });
  return { name: file.name, bytes: await read(file), at };
}

/** Rilegge l'ultimo file scelto per questa chiave; null se non ce n'è uno. Lancia un errore se non è più leggibile. */
export async function reloadFile(key: string): Promise<PickedFile | null> {
  const r = remembered.get(key);
  if (!r) return null;
  try {
    const file = r.handle ? await r.handle.getFile() : r.file!;
    const bytes = await read(file);
    r.at = new Date();
    return { name: file.name, bytes, at: r.at };
  } catch {
    throw new Error(`${r.name} non si può rileggere (spostato, modificato o permesso negato): sceglilo di nuovo con «Carica file…»`);
  }
}

export function loadedFrom(key: string): { name: string; at: Date; live: boolean } | undefined {
  const r = remembered.get(key);
  return r && { name: r.name, at: r.at, live: !!r.handle };
}

export function forget(key: string): void {
  remembered.delete(key);
}
