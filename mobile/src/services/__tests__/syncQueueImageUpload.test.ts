jest.mock('firebase/firestore', () => {
  class Timestamp {
    seconds: number;
    nanoseconds: number;
    constructor(seconds: number, nanoseconds: number) {
      this.seconds = seconds;
      this.nanoseconds = nanoseconds;
    }
    static fromMillis(ms: number) {
      return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6);
    }
    toMillis() {
      return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
    }
  }
  return { Timestamp };
});

import type { PendingSyncOperation } from '../../local/storage';
import { ItemCategory, ItemStatus, type ShoppingItem } from '../../models';

let mockOps: PendingSyncOperation[] = [];
let mockItems: ShoppingItem[] = [];

jest.mock('../../local/storage', () => ({
  __esModule: true,
  localGetPendingOps: jest.fn(async () => [...mockOps]),
  localAddPendingOp: jest.fn(async (op: PendingSyncOperation) => {
    mockOps.push(op);
  }),
  localRemovePendingOp: jest.fn(async (_hId: string, opId: string) => {
    mockOps = mockOps.filter((o) => o.id !== opId);
  }),
  localGetItems: jest.fn(async () => [...mockItems]),
  localGetActivity: jest.fn(async () => []),
  localGetRecurring: jest.fn(async () => []),
  localUpsertItem: jest.fn(async (_hId: string, item: ShoppingItem) => {
    const idx = mockItems.findIndex((i) => i.id === item.id);
    if (idx >= 0) mockItems[idx] = item;
    else mockItems.push(item);
  }),
  localUpsertItemAndEnqueue: jest.fn(async (_hId: string, item: ShoppingItem, op: PendingSyncOperation) => {
    mockItems.push(item);
    mockOps.push(op);
  }),
}));

const mockFirestoreAddItem = jest.fn(async (_hId: string, _item: ShoppingItem) => {});
jest.mock('../../remote/firestoreService', () => ({
  __esModule: true,
  firestoreAddItem: (hId: string, item: ShoppingItem) => mockFirestoreAddItem(hId, item),
  firestoreUpdateItem: jest.fn(async () => {}),
  firestoreDeleteItem: jest.fn(async () => {}),
  firestoreLogActivity: jest.fn(async () => {}),
  firestoreUpsertRecurring: jest.fn(async () => {}),
  firestoreDeleteRecurring: jest.fn(async () => {}),
}));

const mockUploadItemImage = jest.fn();
jest.mock('../itemImageService', () => ({
  __esModule: true,
  uploadItemImage: (...args: unknown[]) => mockUploadItemImage(...args),
}));

import { Timestamp } from 'firebase/firestore';
import { flush } from '../syncQueueProcessor';

function makeLocalPhotoItem(localImageUri: string | null): ShoppingItem {
  return {
    id: 'item1',
    name: 'שמפו',
    normalizedName: 'שמפו',
    quantity: 1,
    unit: null,
    category: ItemCategory.PHARMACY,
    note: '',
    status: ItemStatus.ACTIVE,
    addedBy: 'u1',
    addedByName: 'Liron',
    boughtBy: null,
    boughtByName: null,
    isFavorite: false,
    isUrgent: false,
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(1000),
    barcode: '7290000111222',
    imageUrl: null,
    imageStoragePath: null,
    localImageUri,
  };
}

describe('syncQueueProcessor image upload', () => {
  beforeEach(() => {
    mockOps = [
      {
        id: 'op1',
        householdId: 'h1',
        targetType: 'ITEM',
        operationType: 'UPSERT',
        targetId: 'item1',
        createdAtMillis: 1000,
      },
    ];
    mockItems = [];
    mockFirestoreAddItem.mockClear();
    mockUploadItemImage.mockReset();
  });

  it('uploads staged localImageUri before syncing item to Firestore and clears localImageUri', async () => {
    mockItems = [makeLocalPhotoItem('file:///docs/item-images/img_1.jpg')];
    mockUploadItemImage.mockResolvedValue({
      imageUrl: 'https://firebasestorage.googleapis.com/v0/b/b/o/img.jpg?alt=media&token=t',
      imageStoragePath: 'households/h1/items/item1_abc.jpg',
    });

    await flush('h1');

    expect(mockUploadItemImage).toHaveBeenCalledWith(
      'h1',
      'item1',
      'file:///docs/item-images/img_1.jpg',
    );
    expect(mockFirestoreAddItem).toHaveBeenCalledTimes(1);
    const synced = mockFirestoreAddItem.mock.calls[0][1];
    expect(synced.imageUrl).toBe(
      'https://firebasestorage.googleapis.com/v0/b/b/o/img.jpg?alt=media&token=t',
    );
    expect(synced.imageStoragePath).toBe('households/h1/items/item1_abc.jpg');
    expect(synced.localImageUri).toBeNull();
    expect(mockOps).toHaveLength(0);
  });

  it('clears localImageUri and still syncs item when local staged file is missing', async () => {
    mockItems = [makeLocalPhotoItem('file:///docs/item-images/missing.jpg')];
    const missingErr = new Error('LOCAL_FILE_MISSING');
    (missingErr as Error & { code?: string }).code = 'LOCAL_FILE_MISSING';
    mockUploadItemImage.mockRejectedValue(missingErr);

    await flush('h1');

    expect(mockFirestoreAddItem).toHaveBeenCalledTimes(1);
    const synced = mockFirestoreAddItem.mock.calls[0][1];
    expect(synced.localImageUri).toBeNull();
    expect(synced.imageUrl).toBeNull();
    expect(mockOps).toHaveLength(0);
  });

  it('serializes concurrent flush calls so staged image uploads only run once', async () => {
    mockItems = [makeLocalPhotoItem('file:///docs/item-images/img_race.jpg')];
    mockUploadItemImage.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                imageUrl: 'https://firebasestorage.googleapis.com/v0/b/b/o/race.jpg?alt=media&token=t',
                imageStoragePath: 'households/h1/items/item1_race.jpg',
              }),
            20,
          ),
        ),
    );

    await Promise.all([flush('h1'), flush('h1'), flush('h1')]);

    expect(mockUploadItemImage).toHaveBeenCalledTimes(1);
    expect(mockFirestoreAddItem).toHaveBeenCalledTimes(1);
    expect(mockOps).toHaveLength(0);
  });
});
