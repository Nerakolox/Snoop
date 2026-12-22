export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function transactionWork<T>(
  db: IDBDatabase, stores: string | string[], mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const tx = db.transaction(stores, mode);
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("存储事务已中止"));
  });
  // A request may reject before its abort event is dispatched.
  void committed.catch(() => {});
  try {
    const value = await work(tx);
    await committed;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* Already ended. */ }
    await committed.catch(() => {});
    throw error;
  }
}

export function walkCursor(
  request: IDBRequest<IDBCursorWithValue | null>, visit: (cursor: IDBCursorWithValue) => void | Promise<void>,
): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(); return; }
      Promise.resolve().then(() => visit(cursor)).then(() => cursor.continue(), reject).catch(reject);
    };
  });
}
