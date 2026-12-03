import {
  localGetPendingOps,
  localAddPendingOp,
  localRemovePendingOp,
  localGetItems,
  localGetActivity,
  localGetRecurring,
  localUpsertItem,
  localUpsertItemAndEnqueue,
  type PendingSyncOperation,
} from '../local/storage';
import type { ShoppingItem } from '../models';
import {
  firestoreAddItem,
  firestoreUpdateItem,
  firestoreDeleteItem,
  firestoreLogActivity,
  firestoreUpsertRecurring,
  firestoreDeleteRecurring,
} from '../remote/firestoreService';

function generateId(): string {
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

/**
 * Offline-first sync queue — mirrors native `SyncQueueProcessor.kt`.
 *
 * Depends only on storage + firestoreService to avoid circular imports
 * with repositories.
 */

export async function enqueueUpsert(
  householdId: string,
  targetType: PendingSyncOperation['targetType'],
  targetId: string,
): Promise<void> {
  await localAddPendingOp({
    id: generateId(),
    householdId,
    targetType,
    operationType: 'UPSERT',
    targetId,
    createdAtMillis: Date.now(),
  });
}

/**
 * Saves an item locally and queues its upload as one atomic step (see
 * `localUpsertItemAndEnqueue`). Use this instead of localUpsertItem + enqueueUpsert.
 */
export async function upsertItemAndEnqueue(householdId: string, item: ShoppingItem): Promise<void> {
  await localUpsertItemAndEnqueue(householdId, item, {
    id: generateId(),
    householdId,
    targetType: 'ITEM',
    operationType: 'UPSERT',
    targetId: item.id,
    createdAtMillis: Date.now(),
  });
}

export async function enqueueDelete(
  householdId: string,
  targetType: PendingSyncOperation['targetType'],
  targetId: string,
): Promise<void> {
  await localAddPendingOp({
    id: generateId(),
    householdId,
    targetType,
    operationType: 'DELETE',
    targetId,
    createdAtMillis: Date.now(),
  });
}

const activeFlushes = new Map<string, Promise<void>>();

/**
 * Flush pending ops FIFO, serialized per household so concurrent triggers
 * (e.g. addItem + onSnapshot) never double-upload or race on staged files.
 * On first failure, stop — remaining ops stay queued for the next flush.
 */
export async function flush(householdId: string): Promise<void> {
  while (activeFlushes.has(householdId)) {
    await activeFlushes.get(householdId);
  }

  const run = (async () => {
    const ops = await localGetPendingOps(householdId);
    for (const op of ops) {
      try {
        switch (op.targetType) {
          case 'ITEM':
            await syncItem(op);
            break;
          case 'ACTIVITY':
            await syncActivity(op);
            break;
          case 'RECURRING':
            await syncRecurring(op);
            break;
        }
        await localRemovePendingOp(householdId, op.id);
      } catch (err) {
        console.warn(`[syncQueue] flush stopped on op=${op.id} type=${op.targetType}`, err);
        break;
      }
    }
  })();

  activeFlushes.set(householdId, run);
  try {
    await run;
  } finally {
    if (activeFlushes.get(householdId) === run) {
      activeFlushes.delete(householdId);
    }
  }
}

async function syncItem(op: PendingSyncOperation): Promise<void> {
  if (op.operationType === 'DELETE') {
    await firestoreDeleteItem(op.householdId, op.targetId);
    return;
  }
  const items = await localGetItems(op.householdId);
  const item = items.find((i) => i.id === op.targetId);
  if (!item) return; // Local item gone — no-op (matches native)

  let itemToSync = item;
  if (item.localImageUri && !item.imageUrl) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { uploadItemImage } = require('./itemImageService') as typeof import('./itemImageService');
      const uploaded = await uploadItemImage(op.householdId, item.id, item.localImageUri);
      itemToSync = {
        ...item,
        imageUrl: uploaded.imageUrl,
        imageStoragePath: uploaded.imageStoragePath,
        localImageUri: null,
      };
      await localUpsertItem(op.householdId, itemToSync);
    } catch (err) {
      const msg = (err as Error)?.message ?? '';
      const code = (err as { code?: string })?.code ?? '';
      if (msg === 'LOCAL_FILE_MISSING' || code === 'LOCAL_FILE_MISSING') {
        // Staged file was wiped by OS: clear local URI so the item still syncs and queue doesn't deadlock.
        itemToSync = { ...item, localImageUri: null };
        await localUpsertItem(op.householdId, itemToSync);
      } else {
        throw err;
      }
    }
  }

  await firestoreAddItem(op.householdId, itemToSync);
}

async function syncActivity(op: PendingSyncOperation): Promise<void> {
  const logs = await localGetActivity(op.householdId);
  const log = logs.find((l) => l.id === op.targetId);
  if (!log) return;
  await firestoreLogActivity(op.householdId, log);
}

async function syncRecurring(op: PendingSyncOperation): Promise<void> {
  if (op.operationType === 'DELETE') {
    await firestoreDeleteRecurring(op.householdId, op.targetId);
    return;
  }
  const items = await localGetRecurring(op.householdId);
  const item = items.find((i) => i.id === op.targetId);
  if (!item) return;
  await firestoreUpsertRecurring(op.householdId, item);
}
