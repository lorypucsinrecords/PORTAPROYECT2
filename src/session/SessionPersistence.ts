import {
  base64ToFloat32,
  float32ToBase64,
  parsePortableCassettePackage,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import { ExternalStereoSupport } from './ExternalMixdown';
import { normalizeLoadedSession, Tascam244Session } from './Session';

const DB_NAME = 'tascam_244_studio_v1';
const DB_VERSION = 1;
const STORE_CASSETTES = 'cassettes';
const STORE_SESSIONS = 'sessions';
const STORE_EXTERNAL_MIXES = 'externalMixdowns';

export interface StoredExternalMixdown {
  id: string;
  title: string;
  format: ExternalStereoSupport['format'];
  deviceUsed: string;
  sourceMachineId: string;
  sourceCassetteId: string;
  sampleRate: number;
  durationSeconds: number;
  createdAtIso: string;
  leftBase64: string;
  rightBase64: string;
}

export interface PortableSessionPackage {
  packageType: 'tascam-244-session';
  schemaVersion: 1;
  exportedAtIso: string;
  session: Tascam244Session;
  cassette?: StoredCassetteBundle;
}

function openStudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CASSETTES)) {
        db.createObjectStore(STORE_CASSETTES, { keyPath: 'state.id' });
      }
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_EXTERNAL_MIXES)) {
        db.createObjectStore(STORE_EXTERNAL_MIXES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCassetteToLibrary(bundle: StoredCassetteBundle): Promise<void> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readwrite');
    tx.objectStore(STORE_CASSETTES).put(bundle);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLibraryCassettes(): Promise<StoredCassetteBundle[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readonly');
    const req = tx.objectStore(STORE_CASSETTES).getAll();
    req.onsuccess = () => {
      const list = (req.result as StoredCassetteBundle[]) || [];
      list.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteCassetteFromLibrary(cassetteId: string): Promise<void> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_CASSETTES, 'readwrite');
    tx.objectStore(STORE_CASSETTES).delete(cassetteId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function cloneSessionDeep(session: Tascam244Session): Tascam244Session {
  return JSON.parse(JSON.stringify(session)) as Tascam244Session;
}

export async function saveSessionToDb(session: Tascam244Session): Promise<void> {
  const db = await openStudioDb();
  const cloned = cloneSessionDeep(session);
  const updated: Tascam244Session = {
    ...cloned,
    productionMetadata: {
      ...cloned.productionMetadata,
      updatedAtIso: new Date().toISOString(),
    },
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).put(updated);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listSessionsFromDb(): Promise<Tascam244Session[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readonly');
    const req = tx.objectStore(STORE_SESSIONS).getAll();
    req.onsuccess = () => {
      const list = ((req.result as Tascam244Session[]) || []).map((s) =>
        normalizeLoadedSession(s)
      );
      list.sort((a, b) =>
        b.productionMetadata.updatedAtIso.localeCompare(a.productionMetadata.updatedAtIso)
      );
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteSessionFromDb(sessionId: string): Promise<void> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SESSIONS, 'readwrite');
    tx.objectStore(STORE_SESSIONS).delete(sessionId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveExternalMixdownToDb(support: ExternalStereoSupport): Promise<void> {
  const db = await openStudioDb();
  const record: StoredExternalMixdown = {
    id: support.id,
    title: support.title,
    format: support.format,
    deviceUsed: support.deviceUsed,
    sourceMachineId: support.sourceMachineId,
    sourceCassetteId: support.sourceCassetteId,
    sampleRate: support.sampleRate,
    durationSeconds: support.durationSeconds,
    createdAtIso: support.createdAtIso,
    leftBase64: float32ToBase64(support.leftChannel),
    rightBase64: float32ToBase64(support.rightChannel),
  };
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXTERNAL_MIXES, 'readwrite');
    tx.objectStore(STORE_EXTERNAL_MIXES).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listExternalMixdownsFromDb(): Promise<ExternalStereoSupport[]> {
  const db = await openStudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_EXTERNAL_MIXES, 'readonly');
    const req = tx.objectStore(STORE_EXTERNAL_MIXES).getAll();
    req.onsuccess = () => {
      const rows = (req.result as StoredExternalMixdown[]) || [];
      const mapped: ExternalStereoSupport[] = rows.map((r) => ({
        id: r.id,
        title: r.title,
        format: r.format,
        deviceUsed: r.deviceUsed,
        sourceMachineId: r.sourceMachineId,
        sourceCassetteId: r.sourceCassetteId,
        sampleRate: r.sampleRate,
        durationSeconds: r.durationSeconds,
        createdAtIso: r.createdAtIso,
        leftChannel: base64ToFloat32(r.leftBase64),
        rightChannel: base64ToFloat32(r.rightBase64),
      }));
      mapped.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
      resolve(mapped);
    };
    req.onerror = () => reject(req.error);
  });
}

export function exportPortableSessionPackage(
  session: Tascam244Session,
  cassette?: StoredCassetteBundle
): string {
  const pkg: PortableSessionPackage = {
    packageType: 'tascam-244-session',
    schemaVersion: 1,
    exportedAtIso: new Date().toISOString(),
    session: cloneSessionDeep(session),
    cassette,
  };
  return JSON.stringify(pkg);
}

export function parsePortableSessionPackage(jsonText: string): {
  session: Tascam244Session;
  cassette?: StoredCassetteBundle;
} {
  const parsed = JSON.parse(jsonText) as PortableSessionPackage;
  if (parsed?.packageType === 'tascam-244-session' && parsed.session) {
    return {
      session: normalizeLoadedSession(parsed.session),
      cassette: parsed.cassette,
    };
  }
  // Fallback if user drops a standalone cassette package into importer
  const cas = parsePortableCassettePackage(jsonText);
  throw new Error(`El archivo es un cassette ("${cas.state.shellState.label}"), usá el importador de cassettes.`);
}
