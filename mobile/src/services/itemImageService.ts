import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import { deleteObject, getDownloadURL, listAll, ref, uploadBytes } from 'firebase/storage';
import { auth, storage } from '../remote/firebase';
import { firebaseConfig } from '../remote/firebaseConfig';
import type { RecurringItem, ShoppingItem } from '../models';

const MAX_ITEM_IMAGE_SIDE = 640;
const ITEM_IMAGE_JPEG_QUALITY = 0.68;
const ITEM_IMAGES_DIR = 'item-images/';

export type PickImageSource = 'camera' | 'library';

/**
 * Compresses and resizes a picked/captured image to at most 640px on its longest side,
 * then copies it to persistent app storage on native so offline sync can upload it later.
 */
export async function stageCompressedItemImage(
  uri: string,
  width?: number | null,
  height?: number | null,
): Promise<string> {
  let w = width ?? 0;
  let h = height ?? 0;
  if (!w || !h) {
    const probe = await manipulateAsync(uri, []);
    w = probe.width;
    h = probe.height;
  }

  const actions =
    Math.max(w, h) > MAX_ITEM_IMAGE_SIDE
      ? [{ resize: w >= h ? { width: MAX_ITEM_IMAGE_SIDE } : { height: MAX_ITEM_IMAGE_SIDE } }]
      : [];

  const manipulated = await manipulateAsync(uri, actions, {
    compress: ITEM_IMAGE_JPEG_QUALITY,
    format: SaveFormat.JPEG,
    base64: false,
  });

  if (Platform.OS === 'web' || !FileSystem.documentDirectory) {
    return manipulated.uri;
  }

  const dir = `${FileSystem.documentDirectory}${ITEM_IMAGES_DIR}`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const target = `${dir}img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}.jpg`;
  await FileSystem.copyAsync({ from: manipulated.uri, to: target });
  return target;
}

/**
 * Prompts the camera or photo library, compresses the selected image, and stages it locally.
 * Returns null if permission was denied or the user cancelled.
 */
export async function pickItemImage(from: PickImageSource): Promise<string | null> {
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    quality: 1,
    exif: false,
  };

  if (from === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return null;
    const res = await ImagePicker.launchCameraAsync(options);
    const asset = res.canceled ? null : (res.assets[0] ?? null);
    if (!asset) return null;
    return stageCompressedItemImage(asset.uri, asset.width, asset.height);
  }

  const res = await ImagePicker.launchImageLibraryAsync(options);
  const asset = res.canceled ? null : (res.assets[0] ?? null);
  if (!asset) return null;
  return stageCompressedItemImage(asset.uri, asset.width, asset.height);
}

/** Removes a locally staged image file from app documents if present. */
export async function deleteLocalStagedImage(localUri?: string | null): Promise<void> {
  if (Platform.OS === 'web' || !localUri || !localUri.includes(`/${ITEM_IMAGES_DIR}`)) return;
  await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => undefined);
}

/**
 * Uploads a locally staged JPEG to Firebase Storage under `households/{householdId}/items/`.
 * Uses `FileSystem.uploadAsync` on native to avoid Hermes Blob/base64 pitfalls.
 */
export async function uploadItemImage(
  householdId: string,
  itemId: string,
  localUri: string,
): Promise<{ imageUrl: string; imageStoragePath: string }> {
  const imageStoragePath = `households/${householdId}/items/${itemId}_${Date.now().toString(36)}.jpg`;

  if (Platform.OS === 'web') {
    const blob = await (await fetch(localUri)).blob();
    const storageRef = ref(storage, imageStoragePath);
    await uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
    const imageUrl = await getDownloadURL(storageRef);
    return { imageUrl, imageStoragePath };
  }

  const info = await FileSystem.getInfoAsync(localUri);
  if (!info.exists) {
    const err = new Error('LOCAL_FILE_MISSING');
    (err as Error & { code?: string }).code = 'LOCAL_FILE_MISSING';
    throw err;
  }

  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('UNAUTHENTICATED');
  }

  const bucket = firebaseConfig.storageBucket;
  if (!bucket) {
    throw new Error('MISSING_STORAGE_BUCKET');
  }

  const uploadUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(imageStoragePath)}`;
  const res = await FileSystem.uploadAsync(uploadUrl, localUri, {
    httpMethod: 'POST',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: {
      // Firebase Storage REST API requires the "Firebase" auth scheme for Firebase Auth ID tokens.
      Authorization: `Firebase ${idToken}`,
      'Content-Type': 'image/jpeg',
    },
  });

  if (res.status < 200 || res.status >= 300) {
    console.warn(`[itemImageService] upload failed status=${res.status} body=${res.body}`);
    throw new Error(`STORAGE_UPLOAD_HTTP_${res.status}`);
  }

  let imageUrl: string | null = null;
  try {
    const parsed = JSON.parse(res.body) as { downloadTokens?: string };
    const token = typeof parsed.downloadTokens === 'string'
      ? parsed.downloadTokens.split(',').map((t) => t.trim()).find(Boolean)
      : undefined;
    if (token) {
      imageUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(imageStoragePath)}?alt=media&token=${encodeURIComponent(token)}`;
    }
  } catch {
    // Fallback to getDownloadURL below.
  }

  if (!imageUrl) {
    imageUrl = await getDownloadURL(ref(storage, imageStoragePath));
  }

  await deleteLocalStagedImage(localUri);
  return { imageUrl, imageStoragePath };
}

/**
 * Deletes a Firebase Storage object only if no other item or recurring item in the household
 * still references the same `imageStoragePath` (important because history/suggestions reuse URLs).
 */
export async function deleteRemoteItemImageIfUnused(
  householdId: string,
  storagePath: string | null | undefined,
  items: ShoppingItem[],
  recurringItems: RecurringItem[],
  excludeItemId?: string,
): Promise<void> {
  if (!storagePath || !storagePath.startsWith(`households/${householdId}/`)) return;
  const stillReferencedByItem = items.some(
    (i) => i.id !== excludeItemId && i.imageStoragePath === storagePath,
  );
  if (stillReferencedByItem) return;
  const stillReferencedByRecurring = recurringItems.some(
    (r) => r.imageStoragePath === storagePath,
  );
  if (stillReferencedByRecurring) return;

  await deleteObject(ref(storage, storagePath)).catch(() => undefined);
}

/** Deletes all uploaded item images for a household (called on household deletion). */
export async function deleteAllHouseholdItemImages(householdId: string): Promise<void> {
  try {
    const folderRef = ref(storage, `households/${householdId}/items`);
    const res = await listAll(folderRef);
    await Promise.allSettled(res.items.map((itemRef) => deleteObject(itemRef)));
  } catch {
    // Best-effort cleanup; never block household deletion.
  }
}
