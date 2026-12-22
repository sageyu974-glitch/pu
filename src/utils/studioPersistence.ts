import type { Character, SubtitleCue, VoxVaultClip, VoxVoiceCategoryId } from '../types/studio';

const STORAGE_KEY = 'khmerdub_studio_session_v1';
const IDB_NAME = 'khmerdub_studio_audio_db';
const IDB_STORE = 'audio_blobs';

const VAULT_STORAGE_KEY = 'khmerdub_vox_vault_v1';
const VAULT_IDB_NAME = 'khmerdub_vox_vault_db';
const VAULT_IDB_STORE = 'vault_blobs';
const VALID_VAULT_CATEGORIES = new Set<VoxVoiceCategoryId>([
  'male',
  'female',
  'child',
  'elder_male',
  'elder_female',
]);

export interface PersistedStudioState {
  characters: Character[];
  cues: SubtitleCue[];
  totalDuration: number;
  stageTitle: string;
  applySelectedCharToAll: boolean;
}

function openAudioDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveAudioBlob(key: string, blob: Blob): Promise<void> {
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadAudioBlob(key: string): Promise<Blob | null> {
  const db = await openAudioDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteAudioBlob(key: string): Promise<void> {
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearCueAudioBlobs(): Promise<void> {
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.startsWith('cue:')) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearAllAudioBlobs(): Promise<void> {
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

const EXPORT_DIR_KEY = 'meta:export_directory_handle';

export async function saveExportDirectoryHandle(handle: unknown): Promise<void> {
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(handle, EXPORT_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadExportDirectoryHandle(): Promise<unknown | null> {
  const db = await openAudioDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(EXPORT_DIR_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function clearExportDirectoryHandle(): Promise<void> {
  await deleteAudioBlob(EXPORT_DIR_KEY);
}

const SESSION_IDB_KEY = 'meta:studio_session_v1';

function serializeSessionPayload(state: PersistedStudioState): PersistedStudioState {
  const cleanCharacters = state.characters.map((c) => ({
    ...c,
    customSampleUrl: c.customSampleUrl ? '__idb__' : null,
  }));
  const cleanCues = state.cues.map((c) => ({
    ...c,
    audioUrl: null,
    dubStatus: c.dubStatus === 'generating' ? ('pending' as const) : c.dubStatus,
  }));
  return {
    characters: cleanCharacters,
    cues: cleanCues,
    totalDuration: Number.isFinite(state.totalDuration) ? Math.max(0, state.totalDuration) : 0,
    stageTitle: typeof state.stageTitle === 'string' ? state.stageTitle : '',
    applySelectedCharToAll: Boolean(state.applySelectedCharToAll),
  };
}

export function saveStudioSession(state: PersistedStudioState): void {
  if (typeof window === 'undefined') return;
  const payload = serializeSessionPayload(state);
  const serialized = JSON.stringify(payload);
  let savedToLocal = false;
  try {
    if (window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, serialized);
      savedToLocal = true;
    }
  } catch {
    savedToLocal = false;
  }
  // Always mirror large or primary sessions to IndexedDB so data never disappears on quota overflow
  if (!savedToLocal || serialized.length > 40_000) {
    void openAudioDb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(serialized, SESSION_IDB_KEY);
      } catch {
        // Ignore IDB mirror write failure
      }
    });
  }
}

const LEGACY_FOREIGN_VOICE_NAMES = new Set([
  'Charon',
  'Fenrir',
  'Puck',
  'Orus',
  'Aoede',
  'Kore',
  'Zephyr',
  'Leda',
]);

function parsePersistedSessionJson(raw: string): PersistedStudioState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedStudioState>;
    const characters = Array.isArray(parsed.characters)
      ? parsed.characters.map((c) => ({
          ...c,
          voiceName: LEGACY_FOREIGN_VOICE_NAMES.has(String(c.voiceName || '')) ? '' : c.voiceName || '',
          customSampleUrl: null,
        }))
      : [];

    const cues = Array.isArray(parsed.cues)
      ? parsed.cues
          .filter(
            (c): c is SubtitleCue =>
              Boolean(c) &&
              typeof c.id === 'string' &&
              typeof c.start === 'number' &&
              typeof c.end === 'number'
          )
          .map((c) => ({
            ...c,
            audioUrl: null,
            dubStatus: c.dubStatus === 'generating' ? ('pending' as const) : c.dubStatus,
          }))
      : [];

    if (characters.length === 0 && cues.length === 0) return null;

    return {
      characters,
      cues,
      totalDuration: Number.isFinite(parsed.totalDuration) ? Math.max(0, Number(parsed.totalDuration)) : 0,
      stageTitle: typeof parsed.stageTitle === 'string' ? parsed.stageTitle : '',
      applySelectedCharToAll: Boolean(parsed.applySelectedCharToAll),
    };
  } catch {
    return null;
  }
}

export function loadStudioSession(): PersistedStudioState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parsePersistedSessionJson(raw);
  } catch {
    return null;
  }
}

export async function loadStudioSessionBackupFromIdb(): Promise<PersistedStudioState | null> {
  const db = await openAudioDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(SESSION_IDB_KEY);
      req.onsuccess = () => {
        if (typeof req.result === 'string') {
          resolve(parsePersistedSessionJson(req.result));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function clearStudioSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
  void deleteAudioBlob(SESSION_IDB_KEY);
}

// ============================================================================
// DEDICATED PERSISTENT VOXCPM2 VOICE VAULT STORAGE (SURVIVES DEMO/SESSION RESET)
// ============================================================================
function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(VAULT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VAULT_IDB_STORE)) {
          db.createObjectStore(VAULT_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveVaultAudioBlob(clipId: string, blob: Blob): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(VAULT_IDB_STORE, 'readwrite');
      tx.objectStore(VAULT_IDB_STORE).put(blob, clipId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadVaultAudioBlob(clipId: string): Promise<Blob | null> {
  const db = await openVaultDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(VAULT_IDB_STORE, 'readonly');
      const req = tx.objectStore(VAULT_IDB_STORE).get(clipId);
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteVaultAudioBlob(clipId: string): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(VAULT_IDB_STORE, 'readwrite');
      tx.objectStore(VAULT_IDB_STORE).delete(clipId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function saveVaultClipsMeta(clips: VoxVaultClip[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const clean = clips.map((clip) => ({
      id: clip.id,
      categoryId: clip.categoryId,
      title: clip.title,
      durationSec: clip.durationSec,
      createdAt: clip.createdAt,
      mimeType: clip.mimeType || 'audio/wav',
      audioUrl: null,
    }));
    window.localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadVaultClipsMeta(): VoxVaultClip[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is VoxVaultClip =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          VALID_VAULT_CATEGORIES.has(item.categoryId) &&
          typeof item.title === 'string'
      )
      .map((item) => ({
        id: item.id,
        categoryId: item.categoryId,
        title: item.title,
        durationSec: Number(item.durationSec) > 0 ? Number(item.durationSec) : 0,
        createdAt: Number(item.createdAt) || Date.now(),
        audioUrl: null,
        mimeType: typeof item.mimeType === 'string' ? item.mimeType : undefined,
      }));
  } catch {
    return [];
  }
}
