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

const mockStorage = new Map<string, string>();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStorage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStorage.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockStorage.delete(k);
    }),
  },
}));

const mockNetInfoFetch = jest.fn(async () => ({ isConnected: true }));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    fetch: () => mockNetInfoFetch(),
  },
}));

const mockLookupProductByBarcode = jest.fn();
jest.mock('../prices/pricesApi', () => ({
  __esModule: true,
  lookupProductByBarcode: (...args: unknown[]) => mockLookupProductByBarcode(...args),
}));

jest.mock('../prices/availability', () => ({
  __esModule: true,
  isPriceCompareAvailable: jest.fn((lang: string) => lang === 'he'),
}));

import { Timestamp } from 'firebase/firestore';
import { ItemCategory, ItemStatus, ItemUnit, type ShoppingItem } from '../../models';
import {
  BARCODE_CACHE_KEY,
  canonicalBarcodeKey,
  findActiveItemByBarcode,
  isValidProductBarcode,
  lookupBarcodeProduct,
} from '../barcodeLookupService';

function makeItem(overrides: Partial<ShoppingItem>): ShoppingItem {
  return {
    id: 'i1',
    name: 'חלב תנובה 3%',
    normalizedName: 'חלב תנובה 3%',
    quantity: 1,
    unit: ItemUnit.LITERS,
    category: ItemCategory.DAIRY,
    note: '',
    status: ItemStatus.BOUGHT,
    addedBy: 'u1',
    addedByName: 'Liron',
    boughtBy: 'u1',
    boughtByName: 'Liron',
    isFavorite: false,
    isUrgent: false,
    createdAt: Timestamp.fromMillis(1000),
    updatedAt: Timestamp.fromMillis(2000),
    ...overrides,
  };
}

describe('barcodeLookupService', () => {
  beforeEach(() => {
    mockStorage.clear();
    mockLookupProductByBarcode.mockReset();
    mockNetInfoFetch.mockResolvedValue({ isConnected: true });
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => ({
      ok: false,
      json: async () => ({}),
    }));
  });

  it('validates and canonicalizes barcodes with leading zeros', () => {
    expect(isValidProductBarcode('7290000066318')).toBe(true);
    expect(isValidProductBarcode('123')).toBe(false);
    expect(canonicalBarcodeKey('0049000042566')).toBe('49000042566');
  });

  it('resolves from household history offline and preserves household imageUrl and category', async () => {
    mockNetInfoFetch.mockResolvedValue({ isConnected: false });
    const bought = makeItem({
      barcode: '7290000066318',
      imageUrl: 'https://firebasestorage.googleapis.com/v0/b/x/o/milk.jpg',
      imageStoragePath: 'households/h1/items/milk.jpg',
      category: ItemCategory.DAIRY,
    });

    const res = await lookupBarcodeProduct('7290000066318', {
      activeItems: [],
      boughtItems: [bought],
      recurringItems: [],
      language: 'he',
    });

    expect(res.source).toBe('household');
    expect(res.name).toBe('חלב תנובה 3%');
    expect(res.category).toBe(ItemCategory.DAIRY);
    expect(res.imageUrl).toBe('https://firebasestorage.googleapis.com/v0/b/x/o/milk.jpg');
    expect(mockLookupProductByBarcode).not.toHaveBeenCalled();
  });

  it('merges Israeli prices hit with Open Food Facts image and caches it', async () => {
    mockLookupProductByBarcode.mockResolvedValue({
      code: '7290000066318',
      name: 'חלב טרי 3% תנובה 1 ליטר',
      maker: 'תנובה',
      size: '1 ליטר',
      weighted: false,
      chains: 5,
      minPrice: 650,
      maxPrice: 720,
    });
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 1,
        product: {
          product_name_he: 'חלב תנובה',
          image_front_small_url: 'https://images.openfoodfacts.org/milk.jpg',
        },
      }),
    }));

    const res = await lookupBarcodeProduct('7290000066318', {
      activeItems: [],
      boughtItems: [],
      recurringItems: [],
      storeRefs: ['shufersal:1'],
      language: 'he',
    });

    expect(res.source).toBe('prices');
    expect(res.name).toBe('חלב טרי 3% תנובה 1 ליטר');
    expect(res.priceCode).toBe('7290000066318');
    expect(res.imageUrl).toBe('https://images.openfoodfacts.org/milk.jpg');
    expect(res.category).toBe(ItemCategory.DAIRY);
    expect(mockStorage.has(BARCODE_CACHE_KEY)).toBe(true);

    // Second lookup comes from cache without hitting remote APIs.
    mockLookupProductByBarcode.mockClear();
    const cachedRes = await lookupBarcodeProduct('7290000066318', {
      activeItems: [],
      boughtItems: [],
      recurringItems: [],
      language: 'he',
    });
    expect(cachedRes.source).toBe('cache');
    expect(cachedRes.name).toBe('חלב טרי 3% תנובה 1 ליטר');
    expect(mockLookupProductByBarcode).not.toHaveBeenCalled();
  });

  it('returns unknown without throwing when neither catalog nor OFF knows the barcode', async () => {
    mockLookupProductByBarcode.mockRejectedValue(new Error('network'));
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => {
      throw new Error('timeout');
    });

    const res = await lookupBarcodeProduct('7299999999991', {
      activeItems: [],
      boughtItems: [],
      recurringItems: [],
      language: 'he',
    });

    expect(res.source).toBe('unknown');
    expect(res.name).toBeNull();
    expect(res.barcode).toBe('7299999999991');
  });

  it('findActiveItemByBarcode matches normalized leading zeros', () => {
    const active = makeItem({
      status: ItemStatus.ACTIVE,
      barcode: '0049000042566',
    });
    expect(findActiveItemByBarcode('49000042566', [active])?.id).toBe('i1');
  });
});
