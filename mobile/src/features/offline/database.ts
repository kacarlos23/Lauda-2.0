import type { OfflineDatabase } from "./contracts";
import { createMemoryOfflineDatabase } from "./database.memory";
import {
  createWebOfflineDatabase,
  isIndexedDbAvailable,
  requestPersistentBrowserStorage,
} from "./database.web";

export { requestPersistentBrowserStorage };

let singletonDb: OfflineDatabase | null = null;

export function getOfflineDatabase(): OfflineDatabase {
  if (!singletonDb) {
    singletonDb = isIndexedDbAvailable()
      ? createWebOfflineDatabase()
      : createMemoryOfflineDatabase();
  }
  return singletonDb;
}

export function setOfflineDatabaseForTests(db: OfflineDatabase | null): void {
  singletonDb = db;
}

export function resetOfflineDatabaseInstance(): void {
  singletonDb = null;
}
