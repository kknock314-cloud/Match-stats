/**
 * Persistent IndexedDB Storage Manager (with in-memory fallback for Node CLI tests)
 */

const DB_NAME = 'cricbuzz_ocr_engine_db';
const DB_VERSION = 1;
const STORE_PROFILES = 'layout_profiles';
const STORE_CONFIG = 'ocr_config';

export class IndexedDBManager {
  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
    this.db = null;
    this.memoryFallback = {
      [STORE_PROFILES]: new Map(),
      [STORE_CONFIG]: new Map(),
    };
    this.useMemory = typeof indexedDB === 'undefined';
  }

  async open() {
    if (this.useMemory) return this;
    if (this.db) return this;

    this.db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_PROFILES)) {
          const store = db.createObjectStore(STORE_PROFILES, { keyPath: 'id' });
          store.createIndex('theme', 'theme', { unique: false });
          store.createIndex('screenshotType', 'screenshotType', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_CONFIG)) {
          db.createObjectStore(STORE_CONFIG, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed.'));
    });
    return this;
  }

  async putProfile(profile) {
    await this.open();
    if (this.useMemory) {
      this.memoryFallback[STORE_PROFILES].set(profile.id, structuredCloneSafe(profile));
      return profile;
    }
    return this._tx(STORE_PROFILES, 'readwrite', (store) => store.put(profile));
  }

  async getProfile(id) {
    await this.open();
    if (this.useMemory) {
      const item = this.memoryFallback[STORE_PROFILES].get(id);
      return item ? structuredCloneSafe(item) : null;
    }
    return this._tx(STORE_PROFILES, 'readonly', (store) => store.get(id));
  }

  async getAllProfiles() {
    await this.open();
    if (this.useMemory) {
      return [...this.memoryFallback[STORE_PROFILES].values()].map(structuredCloneSafe);
    }
    return this._tx(STORE_PROFILES, 'readonly', (store) => store.getAll());
  }

  async deleteProfile(id) {
    await this.open();
    if (this.useMemory) {
      this.memoryFallback[STORE_PROFILES].delete(id);
      return true;
    }
    await this._tx(STORE_PROFILES, 'readwrite', (store) => store.delete(id));
    return true;
  }

  async saveConfig(key, value) {
    await this.open();
    const record = { key, value, updatedAt: new Date().toISOString() };
    if (this.useMemory) {
      this.memoryFallback[STORE_CONFIG].set(key, structuredCloneSafe(record));
      return record;
    }
    return this._tx(STORE_CONFIG, 'readwrite', (store) => store.put(record));
  }

  async loadConfig(key) {
    await this.open();
    if (this.useMemory) {
      const rec = this.memoryFallback[STORE_CONFIG].get(key);
      return rec ? structuredCloneSafe(rec.value) : null;
    }
    const rec = await this._tx(STORE_CONFIG, 'readonly', (store) => store.get(key));
    return rec ? rec.value : null;
  }

  _tx(storeName, mode, operation) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = operation(store);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error || new Error('IndexedDB transaction failed.'));
    });
  }
}

function structuredCloneSafe(obj) {
  return JSON.parse(JSON.stringify(obj));
}
