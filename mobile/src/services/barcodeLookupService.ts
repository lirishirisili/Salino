import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { ItemCategory, type ItemUnit, type RecurringItem, type ShoppingItem } from '../models';
import { detectCategory } from './categoryDetector';
import { isPriceCompareAvailable } from './prices/availability';
import { lookupProductByBarcode } from './prices/pricesApi';
import type { ProductHit } from './prices/types';

export const BARCODE_CACHE_KEY = '@barcode_cache_v1';
const BARCODE_CACHE_MAX = 200;
const BARCODE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OFF_TIMEOUT_MS = 4000;
const OFF_IMAGE_ONLY_TIMEOUT_MS = 2500;

export type BarcodeSource = 'household' | 'cache' | 'prices' | 'openfoodfacts' | 'unknown';

export interface ResolvedBarcodeProduct {
  barcode: string;
  source: BarcodeSource;
  name: string | null;
  maker: string | null;
  size: string | null;
  category: ItemCategory | null;
  unit: ItemUnit | null;
  imageUrl: string | null;
  imageStoragePath: string | null;
  localImageUri?: string | null;
  priceCode: string | null;
  priceLabel: string | null;
}

interface CachedBarcodeEntry {
  barcode: string;
  name: string;
  maker: string | null;
  size: string | null;
  category: ItemCategory;
  imageUrl: string | null;
  priceCode: string | null;
  priceLabel: string | null;
  source: 'prices' | 'openfoodfacts';
  cachedAt: number;
}

interface OffProductResponse {
  status?: number;
  product?: {
    product_name?: string;
    product_name_he?: string;
    generic_name_he?: string;
    brands?: string;
    quantity?: string;
    image_front_small_url?: string;
    image_front_url?: string;
  };
}

export function normalizeBarcodeDigits(raw: string): string {
  return String(raw ?? '').replace(/\D/g, '');
}

export function canonicalBarcodeKey(raw: string): string {
  const digits = normalizeBarcodeDigits(raw);
  return digits.replace(/^0+/, '') || digits;
}

export function isValidProductBarcode(raw: string): boolean {
  return /^\d{8,14}$/.test(normalizeBarcodeDigits(raw));
}

export function findActiveItemByBarcode(
  barcode: string,
  activeItems: ShoppingItem[],
): ShoppingItem | null {
  const key = canonicalBarcodeKey(barcode);
  if (!key) return null;
  return (
    activeItems.find(
      (item) =>
        (item.barcode && canonicalBarcodeKey(item.barcode) === key) ||
        (item.priceCode && canonicalBarcodeKey(item.priceCode) === key),
    ) ?? null
  );
}

function findInHouseholdHistory(
  key: string,
  activeItems: ShoppingItem[],
  boughtItems: ShoppingItem[],
  recurringItems: RecurringItem[],
): {
  name: string;
  category: ItemCategory;
  unit: ItemUnit | null;
  imageUrl: string | null;
  imageStoragePath: string | null;
  localImageUri: string | null;
  priceCode: string | null;
  priceLabel: string | null;
} | null {
  const matchCode = (b?: string | null, p?: string | null) =>
    (b && canonicalBarcodeKey(b) === key) || (p && canonicalBarcodeKey(p) === key);

  const sortedBought = [...boughtItems].sort(
    (a, b) =>
      (b.updatedAt?.toMillis() ?? b.createdAt?.toMillis() ?? 0) -
      (a.updatedAt?.toMillis() ?? a.createdAt?.toMillis() ?? 0),
  );

  for (const item of [...activeItems, ...sortedBought]) {
    if (!matchCode(item.barcode, item.priceCode)) continue;
    const name = item.name.trim();
    if (!name) continue;
    return {
      name,
      category: (item.category as ItemCategory) || ItemCategory.OTHER,
      unit: item.unit ?? null,
      imageUrl: item.imageUrl ?? null,
      imageStoragePath: item.imageStoragePath ?? null,
      localImageUri: item.localImageUri ?? null,
      priceCode: item.priceCode ?? null,
      priceLabel: item.priceLabel ?? null,
    };
  }

  for (const rec of recurringItems) {
    if (!matchCode(rec.barcode, null)) continue;
    const name = rec.name.trim();
    if (!name) continue;
    return {
      name,
      category: (rec.category as ItemCategory) || ItemCategory.OTHER,
      unit: rec.unit ?? null,
      imageUrl: rec.imageUrl ?? null,
      imageStoragePath: rec.imageStoragePath ?? null,
      localImageUri: null,
      priceCode: null,
      priceLabel: null,
    };
  }

  return null;
}

async function readBarcodeCache(): Promise<Record<string, CachedBarcodeEntry>> {
  try {
    const raw = await AsyncStorage.getItem(BARCODE_CACHE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, CachedBarcodeEntry>) : {};
  } catch {
    return {};
  }
}

async function writeBarcodeCache(key: string, entry: CachedBarcodeEntry): Promise<void> {
  try {
    const cache = await readBarcodeCache();
    cache[key] = entry;
    const entries = Object.entries(cache);
    if (entries.length > BARCODE_CACHE_MAX) {
      entries.sort((a, b) => b[1].cachedAt - a[1].cachedAt);
      const trimmed = Object.fromEntries(entries.slice(0, BARCODE_CACHE_MAX));
      await AsyncStorage.setItem(BARCODE_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    await AsyncStorage.setItem(BARCODE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Non-fatal cache write error.
  }
}

function pickOffImageUrl(p?: OffProductResponse['product']): string | null {
  const candidates = [p?.image_front_small_url, p?.image_front_url];
  for (const url of candidates) {
    if (typeof url === 'string' && url.startsWith('https://')) {
      return url;
    }
  }
  return null;
}

function buildOffProductName(p?: OffProductResponse['product']): {
  name: string | null;
  brand: string | null;
  size: string | null;
} {
  if (!p) return { name: null, brand: null, size: null };
  const baseName = (p.product_name_he || p.product_name || p.generic_name_he || '').trim();
  const rawBrand = (p.brands || '').split(',')[0]?.trim() || '';
  const size = (p.quantity || '').trim() || null;

  if (!baseName) return { name: null, brand: rawBrand || null, size };
  if (
    rawBrand &&
    rawBrand.length <= 30 &&
    !baseName.toLowerCase().includes(rawBrand.toLowerCase())
  ) {
    return { name: `${baseName} ${rawBrand}`, brand: rawBrand, size };
  }
  return { name: baseName, brand: rawBrand || null, size };
}

async function fetchOpenFoodFacts(
  digits: string,
  timeoutMs: number,
): Promise<{ name: string | null; brand: string | null; size: string | null; imageUrl: string | null } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url =
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(digits)}.json` +
      '?fields=product_name,product_name_he,generic_name_he,brands,quantity,image_front_small_url,image_front_url';
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'HaserliShoppingList/1.3.58',
      },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as OffProductResponse;
    if (json.status !== 1 || !json.product) return null;
    const { name, brand, size } = buildOffProductName(json.product);
    const imageUrl = pickOffImageUrl(json.product);
    return { name, brand, size, imageUrl };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function isOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    return state.isConnected !== false;
  } catch {
    return true;
  }
}

export async function lookupBarcodeProduct(
  rawBarcode: string,
  opts: {
    activeItems: ShoppingItem[];
    boughtItems: ShoppingItem[];
    recurringItems: RecurringItem[];
    storeRefs?: string[];
    language: string;
  },
): Promise<ResolvedBarcodeProduct> {
  const digits = normalizeBarcodeDigits(rawBarcode);
  const key = canonicalBarcodeKey(digits);
  if (!digits || !key) {
    return {
      barcode: rawBarcode.trim(),
      source: 'unknown',
      name: null,
      maker: null,
      size: null,
      category: null,
      unit: null,
      imageUrl: null,
      imageStoragePath: null,
      priceCode: null,
      priceLabel: null,
    };
  }

  const online = await isOnline();

  // 1. Household history (instant, offline-capable).
  const hh = findInHouseholdHistory(key, opts.activeItems, opts.boughtItems, opts.recurringItems);
  if (hh) {
    let imageUrl = hh.imageUrl;
    if (!imageUrl && !hh.localImageUri && online) {
      const off = await fetchOpenFoodFacts(digits, OFF_IMAGE_ONLY_TIMEOUT_MS);
      if (off?.imageUrl) imageUrl = off.imageUrl;
    }
    return {
      barcode: digits,
      source: 'household',
      name: hh.name,
      maker: null,
      size: null,
      category: hh.category,
      unit: hh.unit,
      imageUrl,
      imageStoragePath: hh.imageStoragePath,
      localImageUri: hh.localImageUri,
      priceCode: hh.priceCode,
      priceLabel: hh.priceLabel,
    };
  }

  // 2. Public catalog cache in AsyncStorage.
  const cache = await readBarcodeCache();
  const cached = cache[key];
  if (cached && Date.now() - cached.cachedAt < BARCODE_CACHE_TTL_MS) {
    return {
      barcode: digits,
      source: 'cache',
      name: cached.name,
      maker: cached.maker,
      size: cached.size,
      category: cached.category,
      unit: null,
      imageUrl: cached.imageUrl,
      imageStoragePath: null,
      priceCode: cached.priceCode,
      priceLabel: cached.priceLabel,
    };
  }

  if (!online) {
    return {
      barcode: digits,
      source: 'unknown',
      name: null,
      maker: null,
      size: null,
      category: null,
      unit: null,
      imageUrl: null,
      imageStoragePath: null,
      priceCode: null,
      priceLabel: null,
    };
  }

  // 3. Parallel remote lookup: Israeli prices catalog + Open Food Facts v2.
  const pricesPromise: Promise<ProductHit | null> = isPriceCompareAvailable(opts.language)
    ? lookupProductByBarcode(digits, opts.storeRefs ?? []).catch(() => null)
    : Promise.resolve(null);
  const offPromise = fetchOpenFoodFacts(digits, OFF_TIMEOUT_MS);

  const [pricesRes, offRes] = await Promise.allSettled([pricesPromise, offPromise]);
  const hit = pricesRes.status === 'fulfilled' ? pricesRes.value : null;
  const off = offRes.status === 'fulfilled' ? offRes.value : null;

  if (hit && hit.name) {
    const category = detectCategory(hit.name) ?? ItemCategory.OTHER;
    const resolved: ResolvedBarcodeProduct = {
      barcode: digits,
      source: 'prices',
      name: hit.name,
      maker: hit.maker || null,
      size: hit.size || null,
      category,
      unit: null,
      imageUrl: off?.imageUrl ?? null,
      imageStoragePath: null,
      priceCode: hit.code,
      priceLabel: hit.name,
    };
    await writeBarcodeCache(key, {
      barcode: digits,
      name: hit.name,
      maker: resolved.maker,
      size: resolved.size,
      category,
      imageUrl: resolved.imageUrl,
      priceCode: hit.code,
      priceLabel: hit.name,
      source: 'prices',
      cachedAt: Date.now(),
    });
    return resolved;
  }

  if (off?.name) {
    const category = detectCategory(off.name) ?? ItemCategory.OTHER;
    const resolved: ResolvedBarcodeProduct = {
      barcode: digits,
      source: 'openfoodfacts',
      name: off.name,
      maker: off.brand,
      size: off.size,
      category,
      unit: null,
      imageUrl: off.imageUrl,
      imageStoragePath: null,
      priceCode: null,
      priceLabel: null,
    };
    await writeBarcodeCache(key, {
      barcode: digits,
      name: off.name,
      maker: resolved.maker,
      size: resolved.size,
      category,
      imageUrl: resolved.imageUrl,
      priceCode: null,
      priceLabel: null,
      source: 'openfoodfacts',
      cachedAt: Date.now(),
    });
    return resolved;
  }

  return {
    barcode: digits,
    source: 'unknown',
    name: null,
    maker: null,
    size: null,
    category: null,
    unit: null,
    imageUrl: off?.imageUrl ?? null,
    imageStoragePath: null,
    priceCode: null,
    priceLabel: null,
  };
}
