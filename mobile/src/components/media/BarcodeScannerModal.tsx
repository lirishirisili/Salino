import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Button, Text, TextInput } from 'react-native-paper';
import { Image } from 'expo-image';
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
  type BarcodeType,
} from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { DuplicateReason, ItemCategory, type ShoppingItem } from '../../models';
import { useHouseholdStore, useShoppingStore } from '../../hooks';
import { usePriceCompareStore } from '../../hooks/usePriceCompareStore';
import { detectCategory, findDuplicate } from '../../services';
import {
  canonicalBarcodeKey,
  findActiveItemByBarcode,
  isValidProductBarcode,
  lookupBarcodeProduct,
  normalizeBarcodeDigits,
  type ResolvedBarcodeProduct,
} from '../../services/barcodeLookupService';
import { deleteLocalStagedImage, stageCompressedItemImage } from '../../services/itemImageService';
import { normalizeItemName } from '../../utils/textUtils';
import { Layout, Typography, useIsDark, useThemeColors } from '../../theme';
import { CategoryChip } from '../brand/CategoryChip';
import { ItemThumbnail } from './ItemThumbnail';

const BARCODE_TYPES: BarcodeType[] = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128'];
const CONFIRM_WINDOW_MS = 1000;
const POST_CONFIRM_SAME_BARCODE_GUARD_MS = 1800;

export type SingleScanResult = ResolvedBarcodeProduct & {
  capturedLocalUri?: string | null;
};

interface BarcodeScannerModalProps {
  visible: boolean;
  mode: 'single' | 'batch';
  onClose: () => void;
  onSingleResolved?: (result: SingleScanResult) => void;
  /**
   * When opened from AddItemScreen on a blank draft, lets the user save the scanned
   * product straight to the list and keep scanning back-to-back without leaving the camera.
   */
  allowSwitchToBatch?: boolean;
  onBatchFinishedFromSingle?: () => void;
}

type BatchConfirmState = {
  kind: 'added' | 'merged';
  item: ShoppingItem;
  prevQuantity: number;
  maker: string | null;
  size: string | null;
} | null;

function formatQty(quantity: number): string {
  if (Number.isNaN(quantity) || !Number.isFinite(quantity)) return String(quantity);
  const rounded = Math.round(quantity);
  return Math.abs(quantity - rounded) < 1e-9 ? String(rounded) : String(quantity);
}

export function BarcodeScannerModal({
  visible,
  mode,
  onClose,
  onSingleResolved,
  allowSwitchToBatch = false,
  onBatchFinishedFromSingle,
}: BarcodeScannerModalProps) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();

  const activeHouseholdId = useHouseholdStore((s) => s.activeHouseholdId);
  const addItem = useShoppingStore((s) => s.addItem);
  const updateItem = useShoppingStore((s) => s.updateItem);
  const deleteItem = useShoppingStore((s) => s.deleteItem);

  const cameraRef = useRef<CameraView>(null);
  const processingRef = useRef(false);
  const candidateRef = useRef<{ digits: string; count: number; at: number } | null>(null);
  const sameBarcodeGuardRef = useRef<{ key: string; until: number } | null>(null);
  const requestedPermOnOpenRef = useRef(false);

  const [effectiveMode, setEffectiveMode] = useState<'single' | 'batch'>(mode);
  const [switchedFromSingle, setSwitchedFromSingle] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [snapping, setSnapping] = useState(false);

  // Single-mode recognized & unknown barcode sheets
  const [singleConfirm, setSingleConfirm] = useState<SingleScanResult | null>(null);
  const [unknownSingle, setUnknownSingle] = useState<ResolvedBarcodeProduct | null>(null);

  // Batch-mode recognized confirmation card & unknown barcode inline form
  const [batchConfirm, setBatchConfirm] = useState<BatchConfirmState>(null);
  const [unknownBatch, setUnknownBatch] = useState<ResolvedBarcodeProduct | null>(null);
  const [unknownBatchName, setUnknownBatchName] = useState('');
  const [unknownBatchPhoto, setUnknownBatchPhoto] = useState<string | null>(null);
  const [savingBatchUnknown, setSavingBatchUnknown] = useState(false);
  const [batchAddedCount, setBatchAddedCount] = useState(0);

  useEffect(() => {
    if (visible) {
      processingRef.current = false;
      candidateRef.current = null;
      sameBarcodeGuardRef.current = null;
      setEffectiveMode(mode);
      setSwitchedFromSingle(false);
      setCameraActive(true);
      setPaused(false);
      setTorchOn(false);
      setLookingUp(false);
      setSnapping(false);
      setSingleConfirm(null);
      setUnknownSingle(null);
      setBatchConfirm(null);
      setUnknownBatch(null);
      setUnknownBatchName('');
      setUnknownBatchPhoto(null);
      setSavingBatchUnknown(false);
      setBatchAddedCount(0);
    } else {
      requestedPermOnOpenRef.current = false;
      setCameraActive(false);
    }
  }, [mode, visible]);

  useEffect(() => {
    if (!visible || !permission || permission.granted || requestedPermOnOpenRef.current) return;
    if (permission.canAskAgain) {
      requestedPermOnOpenRef.current = true;
      void requestPermission();
    }
  }, [permission, requestPermission, visible]);

  const armSameBarcodeGuard = useCallback((barcode?: string | null) => {
    const key = barcode ? canonicalBarcodeKey(barcode) : '';
    if (key) {
      sameBarcodeGuardRef.current = {
        key,
        until: Date.now() + POST_CONFIRM_SAME_BARCODE_GUARD_MS,
      };
    }
    candidateRef.current = null;
  }, []);

  const closeCleanly = useCallback(
    (didBatchFinish = false) => {
      processingRef.current = true;
      setCameraActive(false);
      setTorchOn(false);
      setTimeout(() => {
        onClose();
        if (didBatchFinish && switchedFromSingle) {
          onBatchFinishedFromSingle?.();
        }
      }, 40);
    },
    [batchAddedCount, onBatchFinishedFromSingle, onClose, switchedFromSingle],
  );

  const snapPackagePhoto = useCallback(async (): Promise<string | null> => {
    if (!cameraRef.current || snapping) return null;
    setSnapping(true);
    try {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 0.75,
        shutterSound: true,
      });
      if (!pic?.uri) return null;
      return await stageCompressedItemImage(pic.uri, pic.width, pic.height);
    } catch {
      Alert.alert('', t('error_generic'));
      return null;
    } finally {
      setSnapping(false);
    }
  }, [snapping, t]);

  const saveResolvedToHouseholdList = useCallback(
    async (
      resolved: ResolvedBarcodeProduct & { capturedLocalUri?: string | null },
    ): Promise<{
      kind: 'added' | 'merged';
      item: ShoppingItem;
      prevQuantity: number;
    } | null> => {
      if (!activeHouseholdId || !resolved.name) return null;
      const latestActive = useShoppingStore.getState().activeItems;
      const byBarcode = findActiveItemByBarcode(resolved.barcode, latestActive);
      const byName =
        !byBarcode && resolved.name ? findDuplicate(resolved.name, latestActive) : null;
      const existing =
        byBarcode ?? (byName?.reason === DuplicateReason.EXACT_DUPLICATE ? byName.item : null);

      const resolvedLocalUri = resolved.capturedLocalUri ?? resolved.localImageUri ?? null;

      if (existing) {
        const prevQty = existing.quantity;
        const updated: ShoppingItem = {
          ...existing,
          quantity: prevQty + 1,
          barcode: existing.barcode ?? resolved.barcode,
          imageUrl: existing.imageUrl ?? (resolvedLocalUri ? null : (resolved.imageUrl ?? null)),
          imageStoragePath:
            existing.imageStoragePath ??
            (resolvedLocalUri ? null : (resolved.imageStoragePath ?? null)),
          localImageUri: existing.localImageUri ?? resolvedLocalUri,
          priceCode: existing.priceCode ?? resolved.priceCode ?? null,
          priceCodeFor:
            existing.priceCodeFor ?? (resolved.priceCode ? existing.normalizedName : null),
          priceLabel: existing.priceLabel ?? resolved.priceLabel ?? null,
        };
        await updateItem(activeHouseholdId, updated);
        return { kind: 'merged', item: updated, prevQuantity: prevQty };
      }

      const itemName = resolved.name.trim();
      const created = await addItem(activeHouseholdId, {
        name: itemName,
        quantity: 1,
        unit: resolved.unit ?? null,
        category: resolved.category ?? detectCategory(itemName) ?? ItemCategory.OTHER,
        note: '',
        isUrgent: false,
        isFavorite: false,
        boughtBy: null,
        boughtByName: null,
        barcode: resolved.barcode,
        imageUrl: resolvedLocalUri ? null : resolved.imageUrl,
        imageStoragePath: resolvedLocalUri ? null : resolved.imageStoragePath,
        localImageUri: resolvedLocalUri,
        priceCode: resolved.priceCode,
        priceCodeFor: resolved.priceCode ? normalizeItemName(itemName) : null,
        priceLabel: resolved.priceLabel,
      });
      setBatchAddedCount((c) => c + 1);
      return { kind: 'added', item: created, prevQuantity: 0 };
    },
    [activeHouseholdId, addItem, updateItem],
  );

  const handleBarcodeScanned = useCallback(
    async (event: BarcodeScanningResult) => {
      if (!visible || !cameraActive || paused || processingRef.current) return;
      const digits = normalizeBarcodeDigits(event.data ?? '');
      if (!isValidProductBarcode(digits)) return;

      const now = Date.now();
      const key = canonicalBarcodeKey(digits);
      const guard = sameBarcodeGuardRef.current;
      if (guard && guard.key === key && now < guard.until) {
        return;
      }

      const cand = candidateRef.current;
      if (!cand || cand.digits !== digits || now - cand.at > CONFIRM_WINDOW_MS) {
        candidateRef.current = { digits, count: 1, at: now };
        return;
      }
      cand.count += 1;
      cand.at = now;
      if (cand.count < 2) return;
      candidateRef.current = null;

      processingRef.current = true;
      setLookingUp(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);

      try {
        const shoppingState = useShoppingStore.getState();
        const storeRefs = usePriceCompareStore.getState().stores.map((s) => s.ref);
        const resolved = await lookupBarcodeProduct(digits, {
          activeItems: shoppingState.activeItems,
          boughtItems: shoppingState.boughtItems,
          recurringItems: shoppingState.recurringItems,
          storeRefs,
          language: i18n.language,
        });

        if (effectiveMode === 'single') {
          setPaused(true);
          if (resolved.name) {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
              () => undefined,
            );
            setSingleConfirm({
              ...resolved,
              category:
                resolved.category ?? detectCategory(resolved.name) ?? ItemCategory.OTHER,
            });
            return;
          }
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
            () => undefined,
          );
          setUnknownSingle(resolved);
          return;
        }

        // Batch mode
        if (!activeHouseholdId) return;

        if (resolved.name) {
          const saved = await saveResolvedToHouseholdList(resolved);
          if (!saved) return;
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
            () => undefined,
          );
          setPaused(true);
          setBatchConfirm({
            ...saved,
            maker: resolved.maker,
            size: resolved.size,
          });
          return;
        }

        // Unknown product in batch mode: let user snap/name it inline and keep scanning.
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
          () => undefined,
        );
        setPaused(true);
        setUnknownBatch(resolved);
        setUnknownBatchName('');
        setUnknownBatchPhoto(resolved.imageUrl ?? null);
      } catch {
        Alert.alert('', t('error_generic'));
      } finally {
        setLookingUp(false);
        processingRef.current = false;
      }
    },
    [
      activeHouseholdId,
      cameraActive,
      effectiveMode,
      i18n.language,
      paused,
      saveResolvedToHouseholdList,
      t,
      visible,
    ],
  );

  // --- Single mode handlers ---
  const handleSingleConfirmUse = () => {
    if (!singleConfirm) return;
    const result = singleConfirm;
    setCameraActive(false);
    setTorchOn(false);
    onSingleResolved?.(result);
    setTimeout(onClose, 40);
  };

  const handleSingleConfirmRescan = () => {
    if (singleConfirm?.capturedLocalUri) {
      void deleteLocalStagedImage(singleConfirm.capturedLocalUri);
    }
    armSameBarcodeGuard(singleConfirm?.barcode);
    setSingleConfirm(null);
    setPaused(false);
  };

  const handleSingleConfirmSnapPhoto = async () => {
    if (!singleConfirm) return;
    const localUri = await snapPackagePhoto();
    if (!localUri) return;
    if (singleConfirm.capturedLocalUri) {
      void deleteLocalStagedImage(singleConfirm.capturedLocalUri);
    }
    setSingleConfirm((prev) => (prev ? { ...prev, capturedLocalUri: localUri } : prev));
  };

  const handleSingleAddAndContinue = async () => {
    if (!singleConfirm || !activeHouseholdId) return;
    try {
      const saved = await saveResolvedToHouseholdList(singleConfirm);
      if (!saved) return;
      void Haptics.selectionAsync().catch(() => undefined);
      armSameBarcodeGuard(singleConfirm.barcode);
      setEffectiveMode('batch');
      setSwitchedFromSingle(true);
      setSingleConfirm(null);
      setPaused(false);
    } catch {
      Alert.alert('', t('error_generic'));
    }
  };

  const handleSingleUnknownSnap = async () => {
    if (!unknownSingle) return;
    const localUri = await snapPackagePhoto();
    if (!localUri) return;
    const result: SingleScanResult = {
      ...unknownSingle,
      capturedLocalUri: localUri,
    };
    setCameraActive(false);
    setTorchOn(false);
    onSingleResolved?.(result);
    setTimeout(onClose, 40);
  };

  const handleSingleUnknownContinue = () => {
    if (!unknownSingle) return;
    const result: SingleScanResult = { ...unknownSingle };
    setCameraActive(false);
    setTorchOn(false);
    onSingleResolved?.(result);
    setTimeout(onClose, 40);
  };

  const handleSingleUnknownRescan = () => {
    armSameBarcodeGuard(unknownSingle?.barcode);
    setUnknownSingle(null);
    setPaused(false);
  };

  // --- Batch mode confirmation handlers ---
  const handleBatchContinueScanning = () => {
    void Haptics.selectionAsync().catch(() => undefined);
    armSameBarcodeGuard(batchConfirm?.item.barcode);
    setBatchConfirm(null);
    setPaused(false);
  };

  const handleBatchConfirmSnapPhoto = async () => {
    if (!batchConfirm || !activeHouseholdId) return;
    const localUri = await snapPackagePhoto();
    if (!localUri) return;
    const current =
      useShoppingStore.getState().activeItems.find((i) => i.id === batchConfirm.item.id) ??
      batchConfirm.item;
    if (current.localImageUri && current.localImageUri !== localUri) {
      void deleteLocalStagedImage(current.localImageUri);
    }
    const updated: ShoppingItem = {
      ...current,
      localImageUri: localUri,
      imageUrl: null,
      imageStoragePath: null,
    };
    await updateItem(activeHouseholdId, updated).catch(() => undefined);
    setBatchConfirm((prev) => (prev ? { ...prev, item: updated } : prev));
  };

  const handleBatchConfirmDelta = async (delta: number) => {
    if (!batchConfirm || !activeHouseholdId) return;
    void Haptics.selectionAsync().catch(() => undefined);
    const current =
      useShoppingStore.getState().activeItems.find((i) => i.id === batchConfirm.item.id) ??
      batchConfirm.item;
    const nextQty = current.quantity + delta;
    if (nextQty <= 0) {
      await deleteItem(activeHouseholdId, current.id, current.name).catch(() => undefined);
      if (batchConfirm.kind === 'added') {
        setBatchAddedCount((c) => Math.max(0, c - 1));
      }
      armSameBarcodeGuard(current.barcode);
      setBatchConfirm(null);
      setPaused(false);
      return;
    }
    const updated: ShoppingItem = { ...current, quantity: nextQty };
    setBatchConfirm((prev) => (prev ? { ...prev, item: updated } : prev));
    await updateItem(activeHouseholdId, updated).catch(() => undefined);
  };

  const handleBatchConfirmUndo = async () => {
    if (!batchConfirm || !activeHouseholdId) return;
    void Haptics.selectionAsync().catch(() => undefined);
    const snapshot = batchConfirm;
    armSameBarcodeGuard(snapshot.item.barcode);
    setBatchConfirm(null);
    setPaused(false);

    if (snapshot.kind === 'added') {
      if (snapshot.item.localImageUri) {
        void deleteLocalStagedImage(snapshot.item.localImageUri);
      }
      await deleteItem(activeHouseholdId, snapshot.item.id, snapshot.item.name).catch(
        () => undefined,
      );
      setBatchAddedCount((c) => Math.max(0, c - 1));
      return;
    }

    const current =
      useShoppingStore.getState().activeItems.find((i) => i.id === snapshot.item.id) ??
      snapshot.item;
    await updateItem(activeHouseholdId, {
      ...current,
      quantity: snapshot.prevQuantity,
    }).catch(() => undefined);
  };

  // --- Batch mode unknown barcode handlers ---
  const handleBatchUnknownSnap = async () => {
    const localUri = await snapPackagePhoto();
    if (localUri) {
      if (unknownBatchPhoto && !unknownBatchPhoto.startsWith('https://')) {
        void deleteLocalStagedImage(unknownBatchPhoto);
      }
      setUnknownBatchPhoto(localUri);
    }
  };

  const handleBatchUnknownSave = async (finishAfterSave = false) => {
    const trimmed = unknownBatchName.trim();
    if (!trimmed || !unknownBatch || !activeHouseholdId || savingBatchUnknown) return;
    setSavingBatchUnknown(true);
    try {
      const isRemotePhoto = !!unknownBatchPhoto && unknownBatchPhoto.startsWith('https://');
      const created = await addItem(activeHouseholdId, {
        name: trimmed,
        quantity: 1,
        unit: null,
        category: detectCategory(trimmed) ?? ItemCategory.OTHER,
        note: '',
        isUrgent: false,
        isFavorite: false,
        boughtBy: null,
        boughtByName: null,
        barcode: unknownBatch.barcode,
        imageUrl: isRemotePhoto ? unknownBatchPhoto : null,
        imageStoragePath: null,
        localImageUri: isRemotePhoto ? null : unknownBatchPhoto,
        priceCode: null,
        priceCodeFor: null,
        priceLabel: null,
      });
      setBatchAddedCount((c) => c + 1);
      armSameBarcodeGuard(unknownBatch.barcode);
      setUnknownBatch(null);
      setUnknownBatchName('');
      setUnknownBatchPhoto(null);

      if (finishAfterSave) {
        closeCleanly(true);
        return;
      }

      // Show the confirmation card for the newly saved item so the user sees it clearly.
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      setBatchConfirm({
        kind: 'added',
        item: created,
        prevQuantity: 0,
        maker: null,
        size: null,
      });
    } catch {
      Alert.alert('', t('error_generic'));
    } finally {
      setSavingBatchUnknown(false);
    }
  };

  const handleBatchUnknownSkip = () => {
    if (unknownBatchPhoto && !unknownBatchPhoto.startsWith('https://')) {
      void deleteLocalStagedImage(unknownBatchPhoto);
    }
    armSameBarcodeGuard(unknownBatch?.barcode);
    setUnknownBatch(null);
    setUnknownBatchName('');
    setUnknownBatchPhoto(null);
    setPaused(false);
  };

  const granted = permission?.granted === true;
  const hasActiveSheet = Boolean(
    singleConfirm || unknownSingle || batchConfirm || unknownBatch,
  );

  const renderProductVisualBox = (
    uri: string | null | undefined,
    isLocal: boolean,
    onSnapPress: () => void,
  ) => {
    if (uri) {
      return (
        <View
          style={[
            styles.productImageWrap,
            {
              backgroundColor: isDark ? colors.surfaceVariant : '#FFFFFF',
              borderColor: `${colors.outlineVariant}88`,
            },
          ]}
        >
          <Image
            source={{ uri }}
            style={styles.productImage}
            contentFit={isLocal ? 'cover' : 'contain'}
            cachePolicy="memory-disk"
            transition={150}
          />
          <Pressable
            onPress={onSnapPress}
            disabled={snapping}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('item_photo_change')}
            style={[
              styles.reSnapBadge,
              { backgroundColor: colors.surface, borderColor: colors.outlineVariant },
            ]}
          >
            {snapping ? (
              <ActivityIndicator size={12} color={colors.primary} />
            ) : (
              <MaterialCommunityIcons name="camera-outline" size={14} color={colors.primary} />
            )}
          </Pressable>
        </View>
      );
    }

    return (
      <Pressable
        onPress={onSnapPress}
        disabled={snapping}
        accessibilityRole="button"
        accessibilityLabel={t('scanner_snap_package')}
        style={({ pressed }) => [
          styles.snapPhotoTile,
          {
            backgroundColor: `${colors.primary}14`,
            borderColor: `${colors.primary}55`,
            opacity: pressed || snapping ? 0.72 : 1,
          },
        ]}
      >
        {snapping ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <>
            <MaterialCommunityIcons
              name="camera-plus-outline"
              size={26}
              color={colors.primary}
            />
            <Text
              style={[
                Typography.labelSmall,
                {
                  color: colors.primary,
                  fontWeight: '600',
                  textAlign: 'center',
                  marginTop: 4,
                } as any,
              ]}
              numberOfLines={2}
            >
              {t('scanner_add_photo_tile')}
            </Text>
          </>
        )}
      </Pressable>
    );
  };

  const singleImageUri =
    singleConfirm?.capturedLocalUri ||
    singleConfirm?.localImageUri ||
    singleConfirm?.imageUrl ||
    null;
  const singleIsLocal = Boolean(
    singleConfirm?.capturedLocalUri || singleConfirm?.localImageUri,
  );
  const singleMetaSubtitle = [singleConfirm?.maker, singleConfirm?.size]
    .filter(Boolean)
    .join(' · ');

  const batchImageUri =
    batchConfirm?.item.localImageUri || batchConfirm?.item.imageUrl || null;
  const batchIsLocal = Boolean(batchConfirm?.item.localImageUri);
  const batchMetaSubtitle = [batchConfirm?.maker, batchConfirm?.size]
    .filter(Boolean)
    .join(' · ');

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={() => closeCleanly(true)}
    >
      <View style={styles.root}>
        {granted ? (
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFillObject}
            facing="back"
            active={cameraActive}
            enableTorch={torchOn}
            barcodeScannerSettings={{ barcodeTypes: BARCODE_TYPES }}
            onBarcodeScanned={cameraActive && !paused ? handleBarcodeScanned : undefined}
          />
        ) : (
          <View style={[styles.permissionWrap, { backgroundColor: colors.background }]}>
            <MaterialCommunityIcons name="camera-outline" size={56} color={colors.primary} />
            <Text
              style={[
                Typography.titleLarge,
                { color: colors.onSurface, textAlign: 'center', marginTop: 16 } as any,
              ]}
            >
              {t('scanner_permission_title')}
            </Text>
            <Text
              style={[
                Typography.bodyMedium,
                { color: colors.onSurfaceVariant, textAlign: 'center', marginTop: 8 } as any,
              ]}
            >
              {t('scanner_permission_body')}
            </Text>
            <Button
              mode="contained"
              style={{ marginTop: 20 }}
              onPress={() => {
                if (permission && !permission.canAskAgain) {
                  void Linking.openSettings();
                } else {
                  void requestPermission();
                }
              }}
            >
              {permission && !permission.canAskAgain
                ? t('prices_open_settings')
                : t('scanner_permission_grant')}
            </Button>
            <Button mode="text" style={{ marginTop: 8 }} onPress={() => closeCleanly(false)}>
              {t('cancel')}
            </Button>
          </View>
        )}

        {/* Top overlay bar */}
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable
            onPress={() => closeCleanly(true)}
            hitSlop={10}
            style={styles.iconCircle}
            accessibilityRole="button"
            accessibilityLabel={t('scanner_batch_close')}
          >
            <MaterialCommunityIcons name="close" size={24} color="#FFFFFF" />
          </Pressable>

          <Text style={[Typography.titleMedium, { color: '#FFFFFF', fontWeight: '600' } as any]}>
            {effectiveMode === 'batch' ? t('scanner_title_batch') : t('scanner_title_single')}
          </Text>

          {granted ? (
            <Pressable
              onPress={() => setTorchOn((v) => !v)}
              hitSlop={10}
              style={[styles.iconCircle, torchOn && { backgroundColor: colors.primary }]}
              accessibilityRole="button"
              accessibilityLabel={t('scanner_torch')}
            >
              <MaterialCommunityIcons
                name={torchOn ? 'flashlight' : 'flashlight-off'}
                size={22}
                color="#FFFFFF"
              />
            </Pressable>
          ) : (
            <View style={{ width: 42 }} />
          )}
        </View>

        {/* Center reticle when actively scanning */}
        {granted && !hasActiveSheet && (
          <View style={styles.reticleArea} pointerEvents="none">
            <View style={styles.reticleBox} />
            <Text style={[Typography.bodyMedium, styles.hintText]}>
              {lookingUp ? t('scanner_looking_up') : t('scanner_hint')}
            </Text>
            {lookingUp && (
              <ActivityIndicator size="small" color="#FFFFFF" style={{ marginTop: 8 }} />
            )}
          </View>
        )}

        {/* Single mode: recognized product confirmation sheet */}
        {granted && effectiveMode === 'single' && singleConfirm && (
          <View
            style={[
              styles.bottomSheet,
              { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 },
            ]}
          >
            <View style={styles.confirmHeaderRow}>
              <View style={styles.confirmStatusWrap}>
                <View
                  style={[
                    styles.statusIconCircle,
                    { backgroundColor: `${colors.success}22` },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="check-circle"
                    size={20}
                    color={colors.success}
                  />
                </View>
                <Text
                  style={[
                    Typography.titleSmall,
                    { color: colors.success, fontWeight: '700' } as any,
                  ]}
                >
                  {t('scanner_single_found_title')}
                </Text>
              </View>

              <Pressable
                onPress={handleSingleConfirmRescan}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.headerActionPill,
                  {
                    backgroundColor: colors.surfaceVariant,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name="barcode-scan"
                  size={15}
                  color={colors.onSurfaceVariant}
                />
                <Text
                  style={[
                    Typography.labelMedium,
                    { color: colors.onSurfaceVariant, fontWeight: '600' } as any,
                  ]}
                >
                  {t('scanner_rescan')}
                </Text>
              </Pressable>
            </View>

            <View
              style={[
                styles.productSummaryCard,
                {
                  backgroundColor: colors.surfaceSoft,
                  borderColor: `${colors.outlineVariant}88`,
                },
              ]}
            >
              {renderProductVisualBox(singleImageUri, singleIsLocal, () => {
                void handleSingleConfirmSnapPhoto();
              })}

              <View style={styles.productDetailsCol}>
                <Text
                  style={[
                    Typography.titleMedium,
                    { color: colors.onSurface, fontWeight: '700' } as any,
                  ]}
                  numberOfLines={2}
                >
                  {singleConfirm.name}
                </Text>

                {!!singleMetaSubtitle && (
                  <Text
                    style={[
                      Typography.bodySmall,
                      { color: colors.onSurfaceVariant, marginTop: 2 } as any,
                    ]}
                    numberOfLines={1}
                  >
                    {singleMetaSubtitle}
                  </Text>
                )}

                <View style={styles.metaBadgesRow}>
                  {singleConfirm.category && (
                    <CategoryChip category={singleConfirm.category} />
                  )}
                  <View
                    style={[
                      styles.barcodeMiniChip,
                      { backgroundColor: `${colors.outlineVariant}55` },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="barcode"
                      size={13}
                      color={colors.onSurfaceVariant}
                    />
                    <Text
                      style={[
                        Typography.labelSmall,
                        { color: colors.onSurfaceVariant } as any,
                      ]}
                    >
                      {singleConfirm.barcode}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            <View style={styles.confirmButtonsStack}>
              <Button
                mode="contained"
                icon="check"
                onPress={handleSingleConfirmUse}
                contentStyle={styles.primaryBtnContent}
                style={styles.pillButton}
              >
                {t('scanner_use_product')}
              </Button>

              {allowSwitchToBatch && !!activeHouseholdId && (
                <Button
                  mode="outlined"
                  icon="barcode-scan"
                  onPress={() => void handleSingleAddAndContinue()}
                  contentStyle={styles.secondaryBtnContent}
                  style={styles.pillButton}
                >
                  {t('scanner_add_and_continue')}
                </Button>
              )}
            </View>
          </View>
        )}

        {/* Single mode: unknown barcode sheet */}
        {granted && effectiveMode === 'single' && unknownSingle && (
          <View
            style={[
              styles.bottomSheet,
              { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 },
            ]}
          >
            <View style={styles.confirmHeaderRow}>
              <Text
                style={[Typography.titleMedium, { color: colors.onSurface, flex: 1 } as any]}
              >
                {t('scanner_unknown_title')}
              </Text>
              <Pressable
                onPress={handleSingleUnknownRescan}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.headerActionPill,
                  {
                    backgroundColor: colors.surfaceVariant,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons
                  name="barcode-scan"
                  size={15}
                  color={colors.onSurfaceVariant}
                />
                <Text
                  style={[
                    Typography.labelMedium,
                    { color: colors.onSurfaceVariant, fontWeight: '600' } as any,
                  ]}
                >
                  {t('scanner_rescan')}
                </Text>
              </Pressable>
            </View>
            <Text
              style={[
                Typography.bodySmall,
                { color: colors.onSurfaceVariant, marginTop: 4 } as any,
              ]}
            >
              {unknownSingle.barcode} · {t('scanner_unknown_body')}
            </Text>
            <View style={{ height: 14 }} />
            <Button
              mode="contained"
              icon="camera"
              loading={snapping}
              disabled={snapping}
              onPress={() => void handleSingleUnknownSnap()}
              style={styles.pillButton}
            >
              {t('scanner_snap_package')}
            </Button>
            <Button
              mode="text"
              disabled={snapping}
              onPress={handleSingleUnknownContinue}
              style={{ marginTop: 6 }}
            >
              {t('scanner_continue_without_photo')}
            </Button>
          </View>
        )}

        {/* Batch mode: recognized product confirmation sheet */}
        {granted && effectiveMode === 'batch' && batchConfirm && (
          <View
            style={[
              styles.bottomSheet,
              { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 },
            ]}
          >
            {/* Status header + Undo */}
            <View style={styles.confirmHeaderRow}>
              <View style={[styles.confirmStatusWrap, { flex: 1 }]}>
                <View
                  style={[
                    styles.statusIconCircle,
                    { backgroundColor: `${colors.success}22` },
                  ]}
                >
                  <MaterialCommunityIcons
                    name="check-circle"
                    size={20}
                    color={colors.success}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      Typography.titleSmall,
                      { color: colors.success, fontWeight: '700' } as any,
                    ]}
                    numberOfLines={1}
                  >
                    {batchConfirm.kind === 'added'
                      ? t('scanner_confirm_added_title')
                      : t('scanner_confirm_merged_title')}
                  </Text>
                  {batchConfirm.kind === 'merged' && (
                    <Text
                      style={[
                        Typography.bodySmall,
                        { color: colors.onSurfaceVariant } as any,
                      ]}
                      numberOfLines={1}
                    >
                      {t('scanner_confirm_qty_changed', {
                        prev: formatQty(batchConfirm.prevQuantity),
                        qty: formatQty(batchConfirm.item.quantity),
                      })}
                    </Text>
                  )}
                </View>
              </View>

              <Pressable
                onPress={() => void handleBatchConfirmUndo()}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('scanner_undo_item')}
                style={({ pressed }) => [
                  styles.headerActionPill,
                  {
                    backgroundColor: `${colors.error}14`,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <MaterialCommunityIcons name="undo-variant" size={15} color={colors.error} />
                <Text
                  style={[
                    Typography.labelMedium,
                    { color: colors.error, fontWeight: '600' } as any,
                  ]}
                >
                  {t('scanner_undo_item')}
                </Text>
              </Pressable>
            </View>

            {/* Product image + details card */}
            <View
              style={[
                styles.productSummaryCard,
                {
                  backgroundColor: colors.surfaceSoft,
                  borderColor: `${colors.outlineVariant}88`,
                },
              ]}
            >
              {renderProductVisualBox(batchImageUri, batchIsLocal, () => {
                void handleBatchConfirmSnapPhoto();
              })}

              <View style={styles.productDetailsCol}>
                <Text
                  style={[
                    Typography.titleMedium,
                    { color: colors.onSurface, fontWeight: '700' } as any,
                  ]}
                  numberOfLines={2}
                >
                  {batchConfirm.item.name}
                </Text>

                {!!batchMetaSubtitle && (
                  <Text
                    style={[
                      Typography.bodySmall,
                      { color: colors.onSurfaceVariant, marginTop: 2 } as any,
                    ]}
                    numberOfLines={1}
                  >
                    {batchMetaSubtitle}
                  </Text>
                )}

                <View style={styles.metaBadgesRow}>
                  <CategoryChip category={batchConfirm.item.category} />
                  {!!batchConfirm.item.barcode && (
                    <View
                      style={[
                        styles.barcodeMiniChip,
                        { backgroundColor: `${colors.outlineVariant}55` },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="barcode"
                        size={13}
                        color={colors.onSurfaceVariant}
                      />
                      <Text
                        style={[
                          Typography.labelSmall,
                          { color: colors.onSurfaceVariant } as any,
                        ]}
                      >
                        {batchConfirm.item.barcode}
                      </Text>
                    </View>
                  )}
                </View>
              </View>
            </View>

            {/* Interactive quantity stepper row */}
            <View
              style={[
                styles.quantityBar,
                {
                  backgroundColor: colors.surfaceSoft,
                  borderColor: `${colors.outlineVariant}66`,
                },
              ]}
            >
              <Text
                style={[
                  Typography.labelLarge,
                  { color: colors.onSurface, fontWeight: '600' } as any,
                ]}
              >
                {t('scanner_confirm_qty_label')}
              </Text>

              <View style={styles.stepper}>
                <Pressable
                  onPress={() => void handleBatchConfirmDelta(-1)}
                  hitSlop={8}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.stepBtn,
                    {
                      borderColor: colors.outlineVariant,
                      backgroundColor: colors.surface,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <MaterialCommunityIcons name="minus" size={18} color={colors.onSurface} />
                </Pressable>

                <Text
                  style={[
                    Typography.titleMedium,
                    {
                      color: colors.onSurface,
                      fontWeight: '700',
                      minWidth: 28,
                      textAlign: 'center',
                    } as any,
                  ]}
                >
                  {formatQty(batchConfirm.item.quantity)}
                </Text>

                <Pressable
                  onPress={() => void handleBatchConfirmDelta(1)}
                  hitSlop={8}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.stepBtn,
                    {
                      borderColor: colors.primary,
                      backgroundColor: `${colors.primary}18`,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <MaterialCommunityIcons name="plus" size={18} color={colors.primary} />
                </Pressable>
              </View>
            </View>

            {/* Continue scanning vs Finish */}
            <View style={styles.confirmButtonsStack}>
              <Button
                mode="contained"
                icon="barcode-scan"
                onPress={handleBatchContinueScanning}
                contentStyle={styles.primaryBtnContent}
                style={styles.pillButton}
              >
                {t('scanner_continue_scanning')}
              </Button>

              <Button
                mode="outlined"
                icon="check"
                onPress={() => closeCleanly(true)}
                contentStyle={styles.secondaryBtnContent}
                style={styles.pillButton}
              >
                {batchAddedCount > 0
                  ? t('scanner_finish_to_list', { count: batchAddedCount })
                  : t('scanner_finish_simple')}
              </Button>
            </View>
          </View>
        )}

        {/* Batch mode: unknown barcode inline form */}
        {granted && effectiveMode === 'batch' && unknownBatch && (
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.keyboardSheetWrap}
          >
            <View
              style={[
                styles.bottomSheetInline,
                { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 },
              ]}
            >
              <View style={styles.confirmHeaderRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[Typography.titleMedium, { color: colors.onSurface } as any]}>
                    {t('scanner_unknown_title')}
                  </Text>
                  <Text
                    style={[
                      Typography.bodySmall,
                      { color: colors.onSurfaceVariant, marginTop: 2 } as any,
                    ]}
                  >
                    {unknownBatch.barcode}
                  </Text>
                </View>
                <Button
                  mode="text"
                  compact
                  onPress={handleBatchUnknownSkip}
                  disabled={savingBatchUnknown}
                >
                  {t('scanner_skip')}
                </Button>
              </View>

              <View style={{ height: 10 }} />
              <TextInput
                mode="outlined"
                value={unknownBatchName}
                onChangeText={setUnknownBatchName}
                placeholder={t('scanner_unknown_name_placeholder')}
                autoFocus
                outlineStyle={{ borderRadius: Layout.inputCorner }}
                returnKeyType="done"
                onSubmitEditing={() => void handleBatchUnknownSave(false)}
              />
              <View style={styles.unknownBatchPhotoRow}>
                {unknownBatchPhoto ? (
                  <View style={styles.unknownPhotoDone}>
                    <ItemThumbnail uri={unknownBatchPhoto} size={48} borderRadius={10} />
                    <Text
                      style={[Typography.labelMedium, { color: colors.primary, flex: 1 } as any]}
                    >
                      {t('scanner_photo_captured')}
                    </Text>
                    <Button mode="text" compact onPress={() => void handleBatchUnknownSnap()}>
                      {t('item_photo_change')}
                    </Button>
                  </View>
                ) : (
                  <Button
                    mode="outlined"
                    icon="camera"
                    loading={snapping}
                    disabled={snapping}
                    onPress={() => void handleBatchUnknownSnap()}
                    style={styles.pillButton}
                  >
                    {t('scanner_snap_package')}
                  </Button>
                )}
              </View>
              <View style={styles.unknownActionsRow}>
                <Button
                  mode="outlined"
                  onPress={() => void handleBatchUnknownSave(true)}
                  disabled={!unknownBatchName.trim() || savingBatchUnknown}
                  style={[styles.pillButton, { flex: 1 }]}
                >
                  {t('scanner_add_and_finish')}
                </Button>
                <Button
                  mode="contained"
                  icon="barcode-scan"
                  onPress={() => void handleBatchUnknownSave(false)}
                  loading={savingBatchUnknown}
                  disabled={!unknownBatchName.trim() || savingBatchUnknown}
                  style={[styles.pillButton, { flex: 1.35 }]}
                >
                  {t('scanner_add_and_continue')}
                </Button>
              </View>
            </View>
          </KeyboardAvoidingView>
        )}

        {/* Batch mode idle footer (when actively scanning between items) */}
        {granted && effectiveMode === 'batch' && !batchConfirm && !unknownBatch && (
          <View style={[styles.batchFooter, { paddingBottom: insets.bottom + 14 }]}>
            <Button
              mode="contained"
              onPress={() => closeCleanly(true)}
              contentStyle={{ paddingVertical: 4 }}
              style={styles.pillButton}
            >
              {batchAddedCount > 0
                ? t('scanner_batch_done', { count: batchAddedCount })
                : t('scanner_batch_close')}
            </Button>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  permissionWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  reticleBox: {
    width: 260,
    height: 150,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#FFFFFF',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  hintText: {
    color: '#FFFFFF',
    textAlign: 'center',
    marginTop: 16,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.52)',
    overflow: 'hidden',
  },
  keyboardSheetWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  bottomSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 20,
    paddingTop: 18,
    boxShadow: '0px -6px 24px rgba(0,0,0,0.32)',
  },
  bottomSheetInline: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 20,
    paddingTop: 18,
    boxShadow: '0px -6px 24px rgba(0,0,0,0.32)',
  },
  confirmHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  confirmStatusWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  productSummaryCard: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderRadius: 18,
    borderWidth: 1,
  },
  productImageWrap: {
    width: 84,
    height: 84,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    flexShrink: 0,
  },
  productImage: {
    width: 78,
    height: 78,
    borderRadius: 11,
  },
  reSnapBadge: {
    position: 'absolute',
    bottom: -5,
    end: -5,
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  snapPhotoTile: {
    width: 84,
    height: 84,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
    flexShrink: 0,
  },
  productDetailsCol: {
    flex: 1,
    justifyContent: 'center',
  },
  metaBadgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
  barcodeMiniChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  quantityBar: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmButtonsStack: {
    marginTop: 14,
    gap: 8,
  },
  pillButton: {
    borderRadius: 999,
  },
  primaryBtnContent: {
    paddingVertical: 6,
  },
  secondaryBtnContent: {
    paddingVertical: 4,
  },
  unknownBatchPhotoRow: {
    marginTop: 12,
  },
  unknownPhotoDone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  unknownActionsRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  batchFooter: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    gap: 10,
  },
});
