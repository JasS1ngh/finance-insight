// IndexedDB persistence. Replaces localStorage: no ~5MB ceiling, so multi-year
// statement imports keep saving instead of silently failing.

const DB_NAME = 'finance-insight';
const DB_VERSION = 5;
const TXN_STORE = 'transactions';
const CAT_STORE = 'categorizations';
const GOAL_STORE = 'goals';
const PROFILE_STORE = 'profile';
const RULE_STORE = 'merchantRules';
const STATEMENT_STORE = 'statements';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(TXN_STORE)) {
        const s = db.createObjectStore(TXN_STORE, { keyPath: 'id' });
        s.createIndex('date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains(CAT_STORE)) {
        db.createObjectStore(CAT_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(GOAL_STORE)) {
        db.createObjectStore(GOAL_STORE, { keyPath: 'id' });
      }
      // v3: profile facts the statements can't tell us (age, gross salary, limits).
      if (!db.objectStoreNames.contains(PROFILE_STORE)) {
        db.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
      }
      // v4: merchant -> category rules, so a decision made once keeps applying
      // to that merchant in every past and future statement.
      if (!db.objectStoreNames.contains(RULE_STORE)) {
        db.createObjectStore(RULE_STORE, { keyPath: 'key' });
      }
      // v5: one record per statement (dates, balances, limit, due date). It is what
      // tells "you spent nothing" apart from "there is no statement for that month".
      if (!db.objectStoreNames.contains(STATEMENT_STORE)) {
        db.createObjectStore(STATEMENT_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const tx = async (stores, mode, fn) => {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
    result = fn(...stores.map((s) => t.objectStore(s)));
  });
};

const getAll = (store) => new Promise((resolve, reject) => {
  const req = store.getAll();
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export const storage = {
  async loadAll() {
    const db = await openDb();
    const [transactions, catRows] = await Promise.all([
      new Promise((res, rej) => {
        const r = db.transaction(TXN_STORE, 'readonly').objectStore(TXN_STORE).getAll();
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      }),
      new Promise((res, rej) => {
        const r = db.transaction(CAT_STORE, 'readonly').objectStore(CAT_STORE).getAll();
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      }),
    ]);
    const categorizations = {};
    catRows.forEach((row) => { categorizations[row.id] = row.category; });
    return { transactions, categorizations };
  },

  /** Bulk insert/replace. Used on import. */
  putTransactions(txns) {
    return tx([TXN_STORE], 'readwrite', (store) => { txns.forEach((t) => store.put(t)); });
  },

  putTransaction(txn) {
    return tx([TXN_STORE], 'readwrite', (store) => { store.put(txn); });
  },

  setCategorization(id, category) {
    return tx([CAT_STORE], 'readwrite', (store) => { store.put({ id, category }); });
  },

  setCategorizations(map) {
    return tx([CAT_STORE], 'readwrite', (store) => {
      Object.entries(map).forEach(([id, category]) => store.put({ id, category }));
    });
  },

  async loadGoals() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(GOAL_STORE, 'readonly').objectStore(GOAL_STORE).getAll();
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },

  putGoal(goal) {
    return tx([GOAL_STORE], 'readwrite', (store) => { store.put(goal); });
  },

  deleteGoal(id) {
    return tx([GOAL_STORE], 'readwrite', (store) => { store.delete(id); });
  },

  async loadProfile() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(PROFILE_STORE, 'readonly').objectStore(PROFILE_STORE).get('me');
      r.onsuccess = () => res(r.result?.data || {});
      r.onerror = () => rej(r.error);
    });
  },

  saveProfile(data) {
    return tx([PROFILE_STORE], 'readwrite', (s) => { s.put({ id: 'me', data }); });
  },

  async loadRules() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(RULE_STORE, 'readonly').objectStore(RULE_STORE).getAll();
      r.onsuccess = () => res(Object.fromEntries(r.result.map((x) => [x.key, x.category])));
      r.onerror = () => rej(r.error);
    });
  },

  putRule(key, category) {
    return tx([RULE_STORE], 'readwrite', (s) => { s.put({ key, category, savedAt: Date.now() }); });
  },

  deleteRule(key) {
    return tx([RULE_STORE], 'readwrite', (s) => { s.delete(key); });
  },

  async loadStatements() {
    const db = await openDb();
    return new Promise((res, rej) => {
      const r = db.transaction(STATEMENT_STORE, 'readonly').objectStore(STATEMENT_STORE).getAll();
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  },

  /**
   * One import, one transaction: rows, their statements and any older rows they
   * replace all land together, or none of them do.
   */
  commitImport({ transactions, statements, removeIds, categorizations }) {
    return tx([TXN_STORE, STATEMENT_STORE, CAT_STORE], 'readwrite', (t, st, c) => {
      (removeIds || []).forEach((id) => { t.delete(id); c.delete(id); });
      transactions.forEach((x) => t.put(x));
      statements.forEach((x) => st.put(x));
      Object.entries(categorizations || {}).forEach(([id, category]) => c.put({ id, category }));
    });
  },

  clearAll() {
    return tx([TXN_STORE, CAT_STORE, GOAL_STORE, PROFILE_STORE, RULE_STORE, STATEMENT_STORE], 'readwrite',
      (...stores) => { stores.forEach((s) => s.clear()); });
  },

  /** Everything, as a serialisable object for backup export. */
  async exportAll() {
    const { transactions, categorizations } = await this.loadAll();
    const [goals, profile, merchantRules, statements] = await Promise.all(
      [this.loadGoals(), this.loadProfile(), this.loadRules(), this.loadStatements()]);
    return { app: 'finance-insight', version: 3, exportedAt: new Date().toISOString(),
      transactions, categorizations, goals, profile, merchantRules, statements };
  },

  /** Replace everything with a backup. Reads versions 2 and 3. */
  async restoreAll(data) {
    if (!data || !Array.isArray(data.transactions)) throw new Error('That file is not a Finance Insight backup');
    const bad = data.transactions.find((t) => !t || !t.id || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || !Number.isFinite(Number(t.amount)));
    if (bad) throw new Error('That backup is damaged, so nothing was changed');
    return tx([TXN_STORE, CAT_STORE, GOAL_STORE, PROFILE_STORE, RULE_STORE, STATEMENT_STORE], 'readwrite',
      (t, c, g, p, r, s) => {
        [t, c, g, p, r, s].forEach((x) => x.clear());
        data.transactions.forEach((x) => t.put(x));
        Object.entries(data.categorizations || {}).forEach(([id, category]) => c.put({ id, category }));
        (data.goals || []).forEach((x) => g.put(x));
        p.put({ id: 'me', data: data.profile || {} });
        Object.entries(data.merchantRules || {}).forEach(([key, category]) => r.put({ key, category }));
        (data.statements || []).forEach((x) => s.put(x));
      });
  },

  /** Approximate bytes used, for the footer stat. */
  async estimate() {
    if (!navigator.storage?.estimate) return null;
    const { usage, quota } = await navigator.storage.estimate();
    return { usage, quota };
  },
};
