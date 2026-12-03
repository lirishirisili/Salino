import AsyncStorage from '@react-native-async-storage/async-storage';
import { ShoppingItem, Household, HouseholdMember, ActivityLog, RecurringItem } from '../models';
import {
  encodeItem,
  decodeItem,
  encodeRecurring,
  decodeRecurring,
  encodeActivity,
  decodeActivity,
  encodeHousehold,
  decodeHousehold,
  encodeMember,
  decodeMember,
} from './timestampCodec';
import { sortShoppingItems } from './itemOrder';

const KEYS = {
  ITEMS: (hId: string) => `@items_${hId}`,
  HOUSEHOLD: (hId: string) => `@household_${hId}`,
  MEMBERS: (hId: string) => `@members_${hId}`,
  ACTIVITY: (hId: string) => `@activity_${hId}`,
  RECURRING: (hId: string) => `@recurring_${hId}`,
  /** @deprecated Global key — cleared on read; use per-user key below. */
  LEGACY_ACTIVE_HOUSEHOLD: '@active_household_id',
  ACTIVE_HOUSEHOLD: (userId: string) => `@active_household_${userId}`,
  PENDING_OPS: (hId: string) => `@pending_ops_${hId}`,
  MY_HOUSEHOLDS: (userId: string) => `@my_households_${userId}`,
};

export interface PendingSyncOperation {
  id: string;
  householdId: string;
  targetType: 'ITEM' | 'ACTIVITY' | 'RECURRING';
  operationType: 'UPSERT' | 'DELETE';
  targetId: string;
  createdAtMillis: number;
}

// Generic JSON storage helpers
async function getJSON<T>(key: string): Promise<T | null> {
  const raw = await AsyncStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

async function setJSON<T>(key: string, value: T): Promise<void> {
  await AsyncStorage.setItem(key, JSON.stringify(value));
}

/**
 * Serializes async operations per storage key. Read-modify-write upserts and
 * full-list writes to the same key must not interleave, otherwise concurrent
 * mutations (e.g. checking off several items quickly) can lose writes. This
 * also makes fire-and-forget background writes safe.
 */
const keyLocks = new Map<string, Promise<unknown>>();

function runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = keyLocks.get(key) ?? Promise.resolve();
  const result = prev.then(fn, fn);
  // Keep the chain alive without leaking rejections into it.
  keyLocks.set(key, result.then(NOOP, NOOP));
  return result;
}

const NOOP = () => {};

// Shopping Items
async function readItemsRaw(householdId: string): Promise<ShoppingItem[]> {
  const raw = (await getJSON<Record<string, unknown>[]>(KEYS.ITEMS(householdId))) ?? [];
  return raw.map(decodeItem);
}

async function writeItemsRaw(householdId: string, items: ShoppingItem[]): Promise<void> {
  await setJSON(KEYS.ITEMS(householdId), sortShoppingItems(items).map(encodeItem));
}

export const localGetItems = async (householdId: string): Promise<ShoppingItem[]> => {
  return readItemsRaw(householdId);
};

export const localSetItems = async (householdId: string, items: ShoppingItem[]): Promise<void> => {
  await runExclusive(KEYS.ITEMS(householdId), () => writeItemsRaw(householdId, items));
};

async function upsertItemRaw(householdId: string, item: ShoppingItem): Promise<void> {
  const items = await readItemsRaw(householdId);
  const idx = items.findIndex((i) => i.id === item.id);
  if (idx >= 0) {
    items[idx] = item;
  } else {
    items.unshift(item);
  }
  await writeItemsRaw(householdId, items);
}

export const localUpsertItem = async (householdId: string, item: ShoppingItem): Promise<void> => {
  await runExclusive(KEYS.ITEMS(householdId), () => upsertItemRaw(householdId, item));
};

/**
 * Local write + its sync-queue op as ONE step under the items lock.
 *
 * Done as two separate steps, a remote snapshot could run `mergeRemoteItems`
 * in between: the item was not on the server and not yet "pending", so the
 * merge deleted it as stale; the flush then found no local item and dropped the
 * op — the item never reached Firestore (pasting 4 items added only 3), and a
 * quick edit could be reverted the same way. The op is added after the write,
 * so a concurrent flush never sees an op without its item.
 */
export const localUpsertItemAndEnqueue = async (
  householdId: string,
  item: ShoppingItem,
  op: PendingSyncOperation,
): Promise<void> => {
  await runExclusive(KEYS.ITEMS(householdId), async () => {
    await upsertItemRaw(householdId, item);
    await localAddPendingOp(op);
  });
};

export const localDeleteItem = async (householdId: string, itemId: string): Promise<void> => {
  await runExclusive(KEYS.ITEMS(householdId), async () => {
    const items = await readItemsRaw(householdId);
    await writeItemsRaw(
      householdId,
      items.filter((i) => i.id !== itemId)
    );
  });
};

// Household
export const localGetHousehold = async (householdId: string): Promise<Household | null> => {
  const raw = await getJSON<Record<string, unknown>>(KEYS.HOUSEHOLD(householdId));
  return raw ? decodeHousehold(raw) : null;
};

export const localSetHousehold = async (household: Household): Promise<void> => {
  await setJSON(KEYS.HOUSEHOLD(household.id), encodeHousehold(household));
};

// All homes the user belongs to (home switcher), per user.
export const localGetMyHouseholds = async (userId: string): Promise<Household[]> => {
  const raw = (await getJSON<Record<string, unknown>[]>(KEYS.MY_HOUSEHOLDS(userId))) ?? [];
  return raw.map(decodeHousehold);
};

export const localSetMyHouseholds = async (userId: string, households: Household[]): Promise<void> => {
  await setJSON(KEYS.MY_HOUSEHOLDS(userId), households.map(encodeHousehold));
};

// Members
export const localGetMembers = async (householdId: string): Promise<HouseholdMember[]> => {
  const raw = (await getJSON<Record<string, unknown>[]>(KEYS.MEMBERS(householdId))) ?? [];
  return raw.map(decodeMember);
};

export const localSetMembers = async (householdId: string, members: HouseholdMember[]): Promise<void> => {
  await setJSON(KEYS.MEMBERS(householdId), members.map(encodeMember));
};

// Activity
async function readActivityRaw(householdId: string): Promise<ActivityLog[]> {
  const raw = (await getJSON<Record<string, unknown>[]>(KEYS.ACTIVITY(householdId))) ?? [];
  return raw.map(decodeActivity);
}

async function writeActivityRaw(householdId: string, logs: ActivityLog[]): Promise<void> {
  await setJSON(KEYS.ACTIVITY(householdId), logs.map(encodeActivity));
}

export const localGetActivity = async (householdId: string): Promise<ActivityLog[]> => {
  return readActivityRaw(householdId);
};

export const localSetActivity = async (householdId: string, logs: ActivityLog[]): Promise<void> => {
  await runExclusive(KEYS.ACTIVITY(householdId), () => writeActivityRaw(householdId, logs));
};

export const localUpsertActivity = async (householdId: string, log: ActivityLog): Promise<void> => {
  await runExclusive(KEYS.ACTIVITY(householdId), async () => {
    const logs = await readActivityRaw(householdId);
    const idx = logs.findIndex((l) => l.id === log.id);
    if (idx >= 0) {
      logs[idx] = log;
    } else {
      logs.unshift(log);
    }
    await writeActivityRaw(householdId, logs);
  });
};

// Recurring Items
async function readRecurringRaw(householdId: string): Promise<RecurringItem[]> {
  const raw = (await getJSON<Record<string, unknown>[]>(KEYS.RECURRING(householdId))) ?? [];
  return raw.map(decodeRecurring);
}

async function writeRecurringRaw(householdId: string, items: RecurringItem[]): Promise<void> {
  await setJSON(KEYS.RECURRING(householdId), items.map(encodeRecurring));
}

export const localGetRecurring = async (householdId: string): Promise<RecurringItem[]> => {
  return readRecurringRaw(householdId);
};

export const localSetRecurring = async (householdId: string, items: RecurringItem[]): Promise<void> => {
  await runExclusive(KEYS.RECURRING(householdId), () => writeRecurringRaw(householdId, items));
};

export const localUpsertRecurring = async (householdId: string, item: RecurringItem): Promise<void> => {
  await runExclusive(KEYS.RECURRING(householdId), async () => {
    const items = await readRecurringRaw(householdId);
    const idx = items.findIndex((i) => i.id === item.id);
    if (idx >= 0) {
      items[idx] = item;
    } else {
      items.push(item);
    }
    await writeRecurringRaw(householdId, items);
  });
};

// Active household — scoped per Firebase uid so accounts cannot leak into each other.
export const localGetActiveHouseholdId = async (userId: string): Promise<string | null> => {
  const scoped = await AsyncStorage.getItem(KEYS.ACTIVE_HOUSEHOLD(userId));
  if (scoped) return scoped;
  const legacy = await AsyncStorage.getItem(KEYS.LEGACY_ACTIVE_HOUSEHOLD);
  if (legacy) {
    await AsyncStorage.removeItem(KEYS.LEGACY_ACTIVE_HOUSEHOLD);
  }
  return null;
};

export const localSetActiveHouseholdId = async (userId: string, id: string): Promise<void> => {
  await AsyncStorage.removeItem(KEYS.LEGACY_ACTIVE_HOUSEHOLD);
  await AsyncStorage.setItem(KEYS.ACTIVE_HOUSEHOLD(userId), id);
};

export const localClearActiveHousehold = async (userId: string): Promise<void> => {
  await AsyncStorage.multiRemove([
    KEYS.ACTIVE_HOUSEHOLD(userId),
    KEYS.LEGACY_ACTIVE_HOUSEHOLD,
  ]);
};

// Pending Sync Operations
export const localGetPendingOps = async (householdId: string): Promise<PendingSyncOperation[]> => {
  return (await getJSON<PendingSyncOperation[]>(KEYS.PENDING_OPS(householdId))) ?? [];
};

export const localAddPendingOp = async (op: PendingSyncOperation): Promise<void> => {
  await runExclusive(KEYS.PENDING_OPS(op.householdId), async () => {
    const ops = await localGetPendingOps(op.householdId);
    ops.push(op);
    await setJSON(KEYS.PENDING_OPS(op.householdId), ops);
  });
};

export const localRemovePendingOp = async (householdId: string, opId: string): Promise<void> => {
  await runExclusive(KEYS.PENDING_OPS(householdId), async () => {
    const ops = await localGetPendingOps(householdId);
    await setJSON(
      KEYS.PENDING_OPS(householdId),
      ops.filter((o) => o.id !== opId)
    );
  });
};

/** IDs that have at least one pending sync op for the given target type. */
export const localGetPendingTargetIds = async (
  householdId: string,
  targetType: PendingSyncOperation['targetType'],
): Promise<Set<string>> => {
  const ops = await localGetPendingOps(householdId);
  return new Set(ops.filter((o) => o.targetType === targetType).map((o) => o.targetId));
};

/**
 * Protected merge for shopping items — mirrors native
 * `ShoppingLocalDataSource.mergeRemoteItems`.
 *
 * 1. Pending-ITEM IDs are excluded from remote upsert (keep local version).
 * 2. Local IDs missing from remote AND not pending are deleted as stale.
 */
export const mergeRemoteItems = async (
  householdId: string,
  remoteItems: ShoppingItem[],
): Promise<ShoppingItem[]> => {
  return runExclusive(KEYS.ITEMS(householdId), async () => {
    const protectedIds = await localGetPendingTargetIds(householdId, 'ITEM');
    const local = await readItemsRaw(householdId);
    const localById = new Map(local.map((i) => [i.id, i]));
    const remoteIds = new Set(remoteItems.map((i) => i.id));

    // Upsert remote items that aren't protected.
    for (const item of remoteItems) {
      if (!protectedIds.has(item.id)) {
        localById.set(item.id, item);
      }
    }

    // Delete stale local items (not in remote, not protected).
    for (const id of localById.keys()) {
      if (!remoteIds.has(id) && !protectedIds.has(id)) {
        localById.delete(id);
      }
    }

    const merged = sortShoppingItems(Array.from(localById.values()));
    await writeItemsRaw(householdId, merged);
    return merged;
  });
};

/**
 * Protected merge for recurring items — mirrors native
 * `RecurringLocalDataSource.mergeRemoteRecurringItems`.
 *
 * Upserts ALL remote items (no filter), but stale-deletes respect protected IDs.
 */
export const mergeRemoteRecurring = async (
  householdId: string,
  remoteItems: RecurringItem[],
): Promise<void> => {
  await runExclusive(KEYS.RECURRING(householdId), async () => {
    const protectedIds = await localGetPendingTargetIds(householdId, 'RECURRING');
    const local = await readRecurringRaw(householdId);
    const localById = new Map(local.map((i) => [i.id, i]));
    const remoteIds = new Set(remoteItems.map((i) => i.id));

    for (const item of remoteItems) {
      localById.set(item.id, item);
    }

    for (const id of localById.keys()) {
      if (!remoteIds.has(id) && !protectedIds.has(id)) {
        localById.delete(id);
      }
    }

    await writeRecurringRaw(householdId, Array.from(localById.values()));
  });
};

/**
 * Protected merge for activity logs — same semantics as recurring: upsert all,
 * protect stale deletes.
 */
export const mergeRemoteActivity = async (
  householdId: string,
  remoteLogs: ActivityLog[],
): Promise<void> => {
  await runExclusive(KEYS.ACTIVITY(householdId), async () => {
    const protectedIds = await localGetPendingTargetIds(householdId, 'ACTIVITY');
    const local = await readActivityRaw(householdId);
    const localById = new Map(local.map((l) => [l.id, l]));
    const remoteIds = new Set(remoteLogs.map((l) => l.id));

    for (const log of remoteLogs) {
      localById.set(log.id, log);
    }

    for (const id of localById.keys()) {
      if (!remoteIds.has(id) && !protectedIds.has(id)) {
        localById.delete(id);
      }
    }

    await writeActivityRaw(householdId, Array.from(localById.values()));
  });
};

export const localDeleteRecurring = async (householdId: string, itemId: string): Promise<void> => {
  await runExclusive(KEYS.RECURRING(householdId), async () => {
    const items = await readRecurringRaw(householdId);
    await writeRecurringRaw(
      householdId,
      items.filter((i) => i.id !== itemId),
    );
  });
};

// Clear all local data for a household
export const localClearHouseholdData = async (householdId: string): Promise<void> => {
  await AsyncStorage.multiRemove([
    KEYS.ITEMS(householdId),
    KEYS.HOUSEHOLD(householdId),
    KEYS.MEMBERS(householdId),
    KEYS.ACTIVITY(householdId),
    KEYS.RECURRING(householdId),
    KEYS.PENDING_OPS(householdId),
  ]);
};

// Keys that must survive sign-out / session resets (per-user prefs, tour, boot flags).
const PRESERVED_ASYNC_PREFIXES = [
  '@onboarding_',
  '@salino/tour_completed',
  '@salino/whats_new',
  '@app_language',
  '@rtl_boot_reload_attempted',
  '@session_restore',
  '@barcode_cache_v1',
] as const;

function isPreservedAsyncKey(key: string): boolean {
  return PRESERVED_ASYNC_PREFIXES.some((prefix) => key.startsWith(prefix));
}

// Clear everything on sign out
export const localClearAll = async (): Promise<void> => {
  const keys = await AsyncStorage.getAllKeys();
  const appKeys = keys.filter((k) => k.startsWith('@') && !isPreservedAsyncKey(k));
  if (appKeys.length > 0) {
    await AsyncStorage.multiRemove(appKeys);
  }
};
