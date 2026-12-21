import {
  ACTIVE_SESSION_KEY, DATABASE_NAME, DATABASE_VERSION, RUNTIME_STORE,
  SEGMENTS_STORE, SETTINGS_KEY, SETTINGS_STORE,
} from '../shared/constants';
import type { ExtensionSettings, RuntimeRecord, SiteSegment, StatsRange } from '../shared/types';

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('存储事务已中止'));
  });
}

// The service worker serializes all mutations. A successful request is not an
// acknowledgement until the containing IndexedDB transaction has committed.
export class ExtensionDatabase {
  private readonly dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore(SEGMENTS_STORE, { keyPath: 'id' });
        db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' });
        db.createObjectStore(RUNTIME_STORE, { keyPath: 'key' });
      }
      if (event.oldVersion < 2) {
        // Query the small recent tail of the index, not the entire history.
        request.transaction!.objectStore(SEGMENTS_STORE).createIndex('endedAt', 'endedAt');
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });

  async getSettings(defaults: ExtensionSettings): Promise<ExtensionSettings> {
    const db = await this.dbPromise;
    const store = db.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE);
    const record = await requestResult(store.get(SETTINGS_KEY));
    return { ...defaults, ...record?.value, trackIncognito: false };
  }

  async putSettings(value: ExtensionSettings): Promise<void> {
    const db = await this.dbPromise;
    const tx = db.transaction(SETTINGS_STORE, 'readwrite');
    tx.objectStore(SETTINGS_STORE).put({ key: SETTINGS_KEY, value });
    await committed(tx);
  }

  async getRuntime(): Promise<RuntimeRecord | undefined> {
    const db = await this.dbPromise;
    return requestResult(db.transaction(RUNTIME_STORE).objectStore(RUNTIME_STORE).get(ACTIVE_SESSION_KEY));
  }

  async putRuntime(session: RuntimeRecord['activeSession'], segment?: SiteSegment): Promise<void> {
    const db = await this.dbPromise;
    const tx = db.transaction(segment ? [RUNTIME_STORE, SEGMENTS_STORE] : RUNTIME_STORE, 'readwrite');
    // Only the registered domain and timestamps survive a worker restart.
    const activeSession = session && {
      domain: session.domain, startedAt: session.startedAt, lastObservedAt: session.lastObservedAt,
      incognito: false, tabId: -1, windowId: -1,
    };
    tx.objectStore(RUNTIME_STORE).put({ key: ACTIVE_SESSION_KEY, activeSession } satisfies RuntimeRecord);
    if (segment) tx.objectStore(SEGMENTS_STORE).add(segment);
    await committed(tx);
  }

  async listSegments(range?: Partial<StatsRange>): Promise<SiteSegment[]> {
    const db = await this.dbPromise;
    const index = db.transaction(SEGMENTS_STORE).objectStore(SEGMENTS_STORE).index('endedAt');
    const query = range?.from === undefined ? undefined : IDBKeyRange.lowerBound(range.from, true);
    const items = await requestResult<SiteSegment[]>(index.getAll(query));
    return range?.to === undefined ? items : items.filter(item => item.startedAt < range.to!);
  }

  async latestSegmentEnd(): Promise<number> {
    const db = await this.dbPromise;
    const index = db.transaction(SEGMENTS_STORE).objectStore(SEGMENTS_STORE).index('endedAt');
    const cursor = await requestResult(index.openCursor(null, 'prev'));
    return cursor ? (cursor.value as SiteSegment).endedAt : 0;
  }

  async listIdsWithPrefix(prefix: string): Promise<string[]> {
    const db = await this.dbPromise;
    const store = db.transaction(SEGMENTS_STORE).objectStore(SEGMENTS_STORE);
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    return (await requestResult(store.getAllKeys(range))).map(String);
  }

  // Split segments and imports must never be partially committed.
  async applyChanges(remove: readonly string[], insert: readonly SiteSegment[]): Promise<void> {
    if (!remove.length && !insert.length) return;
    const db = await this.dbPromise;
    const tx = db.transaction(SEGMENTS_STORE, 'readwrite');
    const store = tx.objectStore(SEGMENTS_STORE);
    for (const id of remove) store.delete(id);
    for (const segment of insert) store.add(segment);
    await committed(tx);
  }

  async clearSegments(): Promise<number> {
    const db = await this.dbPromise;
    const tx = db.transaction(SEGMENTS_STORE, 'readwrite');
    const store = tx.objectStore(SEGMENTS_STORE);
    const count = store.count();
    store.clear();
    await committed(tx);
    return count.result;
  }
}
