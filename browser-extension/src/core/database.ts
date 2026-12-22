import {
  ACTIVE_SESSION_KEY, DATABASE_NAME, DATABASE_VERSION, DESKTOP_RULES_STORE, OUTBOX_STORE, RUNTIME_STORE,
  SEGMENTS_STORE, SETTINGS_KEY, SETTINGS_STORE, SYNC_META_STORE,
} from '../shared/constants';
import type { ExtensionSettings, RuntimeRecord, SiteSegment, StatsRange } from '../shared/types';
import { requestResult, transactionWork } from './idb';
import { SyncStorage } from '../sync/storage';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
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
      if (event.oldVersion < 3) {
        db.createObjectStore(SYNC_META_STORE, { keyPath: 'key' });
        db.createObjectStore(OUTBOX_STORE, { keyPath: ['streamId', 'seq'] })
          .createIndex('localSegmentId', 'localSegmentId');
        db.createObjectStore(DESKTOP_RULES_STORE, { keyPath: 'streamId' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

const SYNC_STORES = [SYNC_META_STORE, OUTBOX_STORE, DESKTOP_RULES_STORE, SETTINGS_STORE];

// The service worker serializes all mutations. A successful request is acknowledged
// only when the containing IndexedDB transaction has committed.
export class ExtensionDatabase extends SyncStorage {
  constructor() { super(openDatabase()); }

  async getSettings(defaults: ExtensionSettings): Promise<ExtensionSettings> {
    const db = await this.dbPromise;
    const store = db.transaction(SETTINGS_STORE).objectStore(SETTINGS_STORE);
    const record = await requestResult(store.get(SETTINGS_KEY));
    return { ...defaults, ...record?.value, trackIncognito: false };
  }

  async putSettings(value: ExtensionSettings): Promise<void> {
    const db = await this.dbPromise;
    await transactionWork(db, [...SYNC_STORES, SEGMENTS_STORE, RUNTIME_STORE], 'readwrite',
      tx => this.writeLocalSettings(tx, value));
  }

  async getRuntime(): Promise<RuntimeRecord | undefined> {
    const db = await this.dbPromise;
    return requestResult(db.transaction(RUNTIME_STORE).objectStore(RUNTIME_STORE).get(ACTIVE_SESSION_KEY));
  }

  async putRuntime(session: RuntimeRecord['activeSession'], segment?: SiteSegment): Promise<void> {
    const db = await this.dbPromise;
    // Only the registered domain and timestamps survive a worker restart.
    const activeSession = session && {
      domain: session.domain, startedAt: session.startedAt, lastObservedAt: session.lastObservedAt,
      incognito: false, tabId: -1, windowId: -1,
    };
    const writeLocal = (tx: IDBTransaction) => {
      tx.objectStore(RUNTIME_STORE).put({ key: ACTIVE_SESSION_KEY, activeSession } satisfies RuntimeRecord);
      if (segment) tx.objectStore(SEGMENTS_STORE).add(segment);
    };
    const stores = [RUNTIME_STORE, ...(segment ? [SEGMENTS_STORE] : [])];
    try {
      await transactionWork(db, [...stores, ...SYNC_STORES], 'readwrite', async tx => {
        await this.recordSettlement(tx, activeSession, segment);
        writeLocal(tx);
      });
    } catch (error) {
      if (!segment) throw error;
      // If synchronization storage was the failure, local observation can still
      // commit once the binding has been marked interrupted. No cursor advances.
      await transactionWork(db, [...stores, SYNC_META_STORE], 'readwrite', async tx => {
        await this.markSettlementInterrupted(tx, activeSession);
        writeLocal(tx);
      });
    }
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

  // Split segments and imports must never be partially committed. Insert-only
  // imports never allocate outbox sequences, even on an authorized connection.
  async applyChanges(remove: readonly string[], insert: readonly SiteSegment[], finishMaintenance = false): Promise<void> {
    if (!remove.length && !insert.length && !finishMaintenance) return;
    const db = await this.dbPromise;
    const syncStores = remove.length || finishMaintenance ? SYNC_STORES : [];
    await transactionWork(db, [SEGMENTS_STORE, ...syncStores], 'readwrite', async tx => {
      if (syncStores.length) await this.repairOutbox(tx, remove, insert, finishMaintenance);
      const store = tx.objectStore(SEGMENTS_STORE);
      for (const id of remove) store.delete(id);
      for (const segment of insert) store.add(segment);
    });
  }

  async clearSegments(finishMaintenance = false): Promise<number> {
    const db = await this.dbPromise;
    return transactionWork(db, [SEGMENTS_STORE, RUNTIME_STORE, ...SYNC_STORES], 'readwrite', async tx => {
      await this.clearOutbox(tx, finishMaintenance);
      const store = tx.objectStore(SEGMENTS_STORE);
      const count = await requestResult(store.count());
      store.clear();
      return count;
    });
  }
}
