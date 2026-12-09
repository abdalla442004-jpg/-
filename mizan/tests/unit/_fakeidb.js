// Minimal in-memory IndexedDB fake for tests (not a test file). Supports exactly what src/data uses:
// open(name, version), onupgradeneeded/onsuccess/onerror/onblocked, createObjectStore (keyPath optional),
// transaction(...).objectStore(...).get/put/delete/getAll/clear, tx.oncomplete.
// Options: neverOpen, error, blocked, throwOnOpen, failWrites (store writes throw a QuotaExceededError).

export function createFakeIdb(opts = {}) {
  const databases = new Map(); // name -> Map(storeName -> { keyPath, data: Map })
  const quota = () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' });

  function makeStore(def) {
    const req = (result) => ({ result });
    return {
      get: (key) => req(def.data.get(key)),
      getAll: () => req([...def.data.values()]),
      put: (value, key) => {
        if (opts.failWrites) throw quota();
        const k = def.keyPath ? value[def.keyPath] : key;
        def.data.set(k, JSON.parse(JSON.stringify(value)));
        return req(k);
      },
      delete: (key) => { def.data.delete(key); return req(undefined); },
      clear: () => { def.data.clear(); return req(undefined); },
    };
  }

  function makeDb(stores) {
    const db = {
      closed: false,
      objectStoreNames: { contains: (n) => stores.has(n) },
      createObjectStore: (n, o = {}) => { stores.set(n, { keyPath: o.keyPath || null, data: new Map() }); },
      transaction(names) {
        if (db.failNextWith) { const name = db.failNextWith; db.failNextWith = null; throw Object.assign(new Error(name), { name }); }
        if (db.closed) throw Object.assign(new Error('closed'), { name: 'InvalidStateError' });
        const tx = {};
        tx.objectStore = (n) => {
          if (!stores.has(n)) throw new Error(`no store ${n}`);
          return makeStore(stores.get(n));
        };
        setTimeout(() => tx.oncomplete?.(), 0);
        void names;
        return tx;
      },
      close() { this.closed = true; },
    };
    return db;
  }

  return {
    databases,
    opts, // mutable: tests may flip error/blocked/... between opens
    lastDb: null,
    openCalls: [],
    open(name, version) {
      this.openCalls.push([name, version]);
      if (opts.throwOnOpen) throw new Error('SecurityError');
      const req = {};
      setTimeout(() => {
        if (opts.neverOpen) return;
        if (opts.error) { req.error = new Error('open failed'); req.onerror?.(); return; }
        if (opts.blocked) { req.onblocked?.(); return; }
        let stores = databases.get(name);
        const fresh = !stores;
        if (fresh) { stores = new Map(); databases.set(name, stores); }
        req.result = makeDb(stores);
        this.lastDb = req.result;
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      }, 0);
      return req;
    },
  };
}

/** A tiny localStorage fake. quotaBytes limits the total characters stored (values + keys). */
export function createFakeLocalStorage({ quotaChars = Infinity } = {}) {
  const map = new Map();
  const used = () => [...map].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    map,
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      const next = String(v);
      const before = map.has(k) ? k.length + map.get(k).length : 0;
      if (used() - before + k.length + next.length > quotaChars) {
        throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
      }
      map.set(k, next);
    },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
  };
}
