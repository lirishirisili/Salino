import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Button, Text, TextInput } from 'react-native-paper';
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
import { stageCompressedItemImage } from '../../services/itemImageService';
import { normalizeItemName } from '../../utils/textUtils';
import { Layout, Typography, useThemeColors } from '../../theme';
import { CategoryChip } from '../brand/CategoryChip';
import { ItemThumbnail } from './ItemThumbnail';

const BARCODE_TYPES: BarcodeType[] = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128'];
const BATCH_COOLDOWN_MS = 3500;
const CONFIRM_WINDOW_MS = 1000;

export type SingleScanResult = ResolvedBarcodeProduct & {
  capturedLocalUri?: string | null;
};

interface BarcodeScannerModalProps {
  visible: boolean;
  mode: 'single' | 'batch';
  onClose: () => void;
  onSingleResolved?: (result: SingleScanResult) => void;
}

type BatchConfirmationState = {
  kind: 'added' | 'merged';
  item: ShoppingItem;
  prevQuantity?: number;
  maker?: string | null;
  size?: string | null;
} | null;

export function BarcodeScannerModal({
  visible,
  mode,
  onClose,
  onSingleResolved,
}: BarcodeScannerModalProps) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();

  const activeHouseholdId = useHouseholdStore((s) => s.activeHouseholdId);
  const addItem = useShoppingStore((s) => s.addItem);
  const updateItem = useShoppingStore((s) => s.updateItem);
  const deleteItem = useShoppingStore((s) => s.deleteItem);

  const cameraRef = useRef<CameraView>(null);
  const processingRef = useRef(false);
  const candidateRef = useRef<{ digits: string; count: number; at: number } | null>(null);
  const recentScansRef = useRef<Map<string, number>>(new Map());
  const requestedPermOnOpenRef = useRef(false);

  const [cameraActive, setCameraActive] = useState(false);
  const [paused, setPaused] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [snapping, setSnapping] = useState(false);

  // Single-mode unknown barcode prompt
  const [unknownSingle, setUnknownSingle] = useState<ResolvedBarcodeProduct | null>(null);

  // Batch-mode unknown barcode inline form & confirmation card
  const [unknownBatch, setUnknownBatch] = useState<ResolvedBarcodeProduct | null>(null);
  const [unknownBatchName, setUnknownBatchName] = useState('');
  const [unknownBatchPhoto, setUnknownBatchPhoto] = useState<string | null>(null);
  const [savingBatchUnknown, setSavingBatchUnknown] = useState(false);
  const [batchConfirm, setBatchConfirm] = useState<BatchConfirmationState>(null);
  const [batchAddedCount, setBatchAddedCount] = useState(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    if (visible) {
      processingRef.current = false;
      candidateRef.current = null;
      recentScansRef.current.clear();
      setCameraActive(true);
      setPaused(false);
      setTorchOn(false);
      setLookingUp(false);
      setSnapping(false);
      setUnknownSingle(null);
      setUnknownBatch(null);
      setUnknownBatchName('');
      setUnknownBatchPhoto(null);
      setSavingBatchUnknown(false);
      setBatchConfirm(null);
      setBatchAddedCount(0);
      setKeyboardHeight(0);
    } else {
      requestedPermOnOpenRef.current = false;
      setCameraActive(false);
      setKeyboardHeight(0);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(Math.max(0, Math.round(e.endCoordinates?.height ?? 0)));
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || !permission || permission.granted || requestedPermOnOpenRef.current) return;
    if (permission.canAskAgain) {
      requestedPermOnOpenRef.current = true;
      void requestPermission();
    }
  }, [permission, requestPermission, visible]);

  const closeCleanly = useCallback(() => {
    Keyboard.dismiss();
    processingRef.current = true;
    setCameraActive(false);
    setTorchOn(false);
    setTimeout(() => {
      onClose();
    }, 40);
  }, [onClose]);

  const presentBatchConfirmation = useCallback((next: NonNullable<BatchConfirmationState>) => {
    // Pause scanning while showing the confirmation card so users never trigger accidental duplicate scans.
    setPaused(true);
    setBatchConfirm(next);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
      () => undefined,
    );
  }, []);

  const handleBatchContinue = useCallback(() => {
    if (batchConfirm?.item.barcode) {
      recentScansRef.current.set(canonicalBarcodeKey(batchConfirm.item.barcode), Date.now());
    }
    candidateRef.current = null;
    setBatchConfirm(null);
    setPaused(false);
  }, [batchConfirm]);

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

  const handleBarcodeScanned = useCallback(
    async (event: BarcodeScanningResult) => {
      if (!visible || !cameraActive || paused || processingRef.current) return;
      const digits = normalizeBarcodeDigits(event.data ?? '');
      if (!isValidProductBarcode(digits)) return;

      const now = Date.now();
      const cand = candidateRef.current;
      if (!cand || cand.digits !== digits || now - cand.at > CONFIRM_WINDOW_MS) {
        candidateRef.current = { digits, count: 1, at: now };
        return;
      }
      cand.count += 1;
      cand.at = now;
      if (cand.count < 2) return;
      candidateRef.current = null;

      const key = canonicalBarcodeKey(digits);
      if (mode === 'batch') {
        const lastAt = recentScansRef.current.get(key) ?? 0;
        if (now - lastAt < BATCH_COOLDOWN_MS) return;
        recentScansRef.current.set(key, now);
      }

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

        if (mode === 'single') {
          if (resolved.name) {
            setCameraActive(false);
            setTorchOn(false);
            onSingleResolved?.(resolved);
            setTimeout(onClose, 40);
            return;
          }
          setPaused(true);
          setUnknownSingle(resolved);
          return;
        }

        // Batch mode
        if (!activeHouseholdId) return;
        const latestActive = useShoppingStore.getState().activeItems;
        const byBarcode = findActiveItemByBarcode(resolved.barcode, latestActive);
        const byName =
          !byBarcode && resolved.name
            ? findDuplicate(resolved.name, latestActive)
            : null;
        const existing =
          byBarcode ?? (byName?.reason === DuplicateReason.EXACT_DUPLICATE ? byName.item : null);

        if (existing) {
          const prevQty = existing.quantity;
          const updated: ShoppingItem = {
            ...existing,
            quantity: prevQty + 1,
            barcode: existing.barcode ?? resolved.barcode,
            imageUrl: existing.imageUrl ?? resolved.imageUrl ?? null,
            imageStoragePath: existing.imageStoragePath ?? resolved.imageStoragePath ?? null,
            localImageUri: existing.localImageUri ?? resolved.localImageUri ?? null,
            priceCode: existing.priceCode ?? resolved.priceCode ?? null,
            priceCodeFor:
              existing.priceCodeFor ??
              (resolved.priceCode ? existing.normalizedName : null),
            priceLabel: existing.priceLabel ?? resolved.priceLabel ?? null,
          };
          await updateItem(activeHouseholdId, updated);
          presentBatchConfirmation({
            kind: 'merged',
            item: updated,
            prevQuantity: prevQty,
            maker: resolved.maker,
            size: resolved.size,
          });
          return;
        }

        if (resolved.name) {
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
            imageUrl: resolved.imageUrl,
            imageStoragePath: resolved.imageStoragePath,
            localImageUri: resolved.localImageUri ?? null,
            priceCode: resolved.priceCode,
            priceCodeFor: resolved.priceCode ? normalizeItemName(itemName) : null,
            priceLabel: resolved.priceLabel,
          });
          setBatchAddedCount((c) => c + 1);
          presentBatchConfirmation({
            kind: 'added',
            item: created,
            maker: resolved.maker,
            size: resolved.size,
          });
          return;
        }

        // Unknown product in batch mode: let user snap/name it inline and keep scanning.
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
      addItem,
      cameraActive,
      i18n.language,
      mode,
      onClose,
      onSingleResolved,
      paused,
      presentBatchConfirmation,
      t,
      updateItem,
      visible,
    ],
  );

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

  const handleBatchUnknownSnap = async () => {
    const localUri = await snapPackagePhoto();
    if (localUri) setUnknownBatchPhoto(localUri);
  };

  const handleBatchUnknownSave = async () => {
    const trimmed = unknownBatchName.trim();
    if (!trimmed || !unknownBatch || !activeHouseholdId || savingBatchUnknown) return;
    Keyboard.dismiss();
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
      setUnknownBatch(null);
      setUnknownBatchName('');
      setUnknownBatchPhoto(null);
      presentBatchConfirmation({ kind: 'added', item: created });
    } catch {
      Alert.alert('', t('error_generic'));
    } finally {
      setSavingBatchUnknown(false);
    }
  };

  const handleBatchUnknownSkip = () => {
    Keyboard.dismiss();
    setUnknownBatch(null);
    setUnknownBatchName('');
    setUnknownBatchPhoto(null);
    setPaused(false);
  };

  const handleConfirmDelta = async (delta: number) => {
    if (!batchConfirm || !activeHouseholdId) return;
    const current =
      useShoppingStore.getState().activeItems.find((i) => i.id === batchConfirm.item.id) ??
      batchConfirm.item;
    const nextQty = current.quantity + delta;
    if (nextQty <= 0) {
      await deleteItem(activeHouseholdId, current.id, current.name).catch(() => undefined);
      if (batchConfirm.kind === 'added') {
        setBatchAddedCount((c) => Math.max(0, c - 1));
      }
      handleBatchContinue();
      return;
    }
    const updated: ShoppingItem = { ...current, quantity: nextQty };
    await updateItem(activeHouseholdId, updated).catch(() => undefined);
    setBatchConfirm((prev) => (prev ? { ...prev, item: updated } : null));
  };

  const handleConfirmUndo = async () => {
    if (!batchConfirm || !activeHouseholdId) return;
    const currentConfirm = batchConfirm;
    if (currentConfirm.item.barcode) {
      recentScansRef.current.set(canonicalBarcodeKey(currentConfirm.item.barcode), Date.now());
    }
    candidateRef.current = null;
    setBatchConfirm(null);
    setPaused(false);
    if (currentConfirm.kind === 'added') {
      await deleteItem(activeHouseholdId, currentConfirm.item.id, currentConfirm.item.name).catch(
        () => undefined,
      );
      setBatchAddedCount((c) => Math.max(0, c - 1));
      return;
    }
    const current =
      useShoppingStore.getState().activeItems.find((i) => i.id === currentConfirm.item.id) ??
      currentConfirm.item;
    await updateItem(activeHouseholdId, {
      ...current,
      quantity: currentConfirm.prevQuantity ?? Math.max(1, current.quantity - 1),
    }).catch(() => undefined);
  };

  const granted = permission?.granted === true;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      onRequestClose={closeCleanly}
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
            <Button mode="text" style={{ marginTop: 8 }} onPress={closeCleanly}>
              {t('cancel')}
            </Button>
          </View>
        )}

        {/* Top overlay bar */}
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable
            onPress={closeCleanly}
            hitSlop={10}
            style={styles.iconCircle}
            accessibilityRole="button"
            accessibilityLabel={t('scanner_batch_close')}
          >
            <MaterialCommunityIcons name="close" size={24} color="#FFFFFF" />
          </Pressable>

          <Text style={[Typography.titleMedium, { color: '#FFFFFF', fontWeight: '600' } as any]}>
            {mode === 'batch' ? t('scanner_title_batch') : t('scanner_title_single')}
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

        {/* Center reticle */}
        {granted && !unknownSingle && !unknownBatch && !batchConfirm && (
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

        {/* Single mode: unknown barcode sheet */}
        {granted && mode === 'single' && unknownSingle && (
          <View
            style={[
              styles.bottomSheet,
              { backgroundColor: colors.surface, paddingBottom: insets.bottom + 16 },
            ]}
          >
            <Text style={[Typography.titleMedium, { color: colors.onSurface } as any]}>
              {t('scanner_unknown_title')}
            </Text>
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

        {/* Batch mode: unknown barcode top-aligned card so keyboard never covers input or actions */}
        {granted && mode === 'batch' && unknownBatch && (
          <View style={[styles.unknownBatchBackdrop, { paddingTop: insets.top + 66 }]}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[
                styles.unknownBatchScrollContent,
                {
                  paddingBottom:
                    keyboardHeight > 0 ? keyboardHeight + insets.bottom + 16 : insets.bottom + 20,
                },
              ]}
            >
              <View
                style={[
                  styles.unknownBatchCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.outlineVariant,
                  },
                ]}
              >
                <View style={styles.unknownHeaderRow}>
                  <MaterialCommunityIcons name="barcode-off" size={20} color={colors.primary} />
                  <Text
                    style={[
                      Typography.titleMedium,
                      { color: colors.onSurface, flex: 1, fontWeight: '700' } as any,
                    ]}
                  >
                    {t('scanner_unknown_title')}
                  </Text>
                </View>
                <Text
                  style={[
                    Typography.bodySmall,
                    {
                      color: colors.onSurfaceVariant,
                      marginTop: 2,
                      fontVariant: ['tabular-nums'],
                    } as any,
                  ]}
                >
                  {unknownBatch.barcode}
                </Text>
                <View style={{ height: 10 }} />
                <TextInput
                  mode="outlined"
                  dense
                  value={unknownBatchName}
                  onChangeText={setUnknownBatchName}
                  placeholder={t('scanner_unknown_name_placeholder')}
                  autoFocus
                  outlineStyle={{ borderRadius: Layout.inputCorner }}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleBatchUnknownSave()}
                />
                <View style={styles.unknownBatchPhotoRow}>
                  {unknownBatchPhoto ? (
                    <View style={styles.unknownPhotoDone}>
                      <ItemThumbnail uri={unknownBatchPhoto} size={40} borderRadius={8} />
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
                      compact
                      icon="camera"
                      loading={snapping}
                      disabled={snapping}
                      onPress={() => void handleBatchUnknownSnap()}
                    >
                      {t('scanner_snap_package')}
                    </Button>
                  )}
                </View>
                <View style={styles.unknownActionsRow}>
                  <Button
                    mode="text"
                    onPress={handleBatchUnknownSkip}
                    disabled={savingBatchUnknown}
                  >
                    {t('scanner_skip')}
                  </Button>
                  <Button
                    mode="contained"
                    onPress={() => void handleBatchUnknownSave()}
                    loading={savingBatchUnknown}
                    disabled={!unknownBatchName.trim() || savingBatchUnknown}
                  >
                    {t('scanner_add_and_continue')}
                  </Button>
                </View>
              </View>
            </ScrollView>
          </View>
        )}

        {/* Batch mode: prominent product confirmation card with Continue Scanning vs Finish */}
        {granted && mode === 'batch' && !unknownBatch && batchConfirm && (
          <View style={styles.confirmBackdrop}>
            <View
              style={[
                styles.confirmCard,
                {
                  backgroundColor: colors.surface,
                  borderColor:
                    batchConfirm.kind === 'added' ? colors.success : colors.primary,
                  marginBottom: insets.bottom + 12,
                },
              ]}
            >
              {/* Status banner + Undo */}
              <View style={styles.confirmStatusRow}>
                <View
                  style={[
                    styles.confirmStatusBadge,
                    {
                      backgroundColor:
                        batchConfirm.kind === 'added'
                          ? 'rgba(22, 163, 74, 0.14)'
                          : colors.primaryContainer,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={batchConfirm.kind === 'added' ? 'check-circle' : 'playlist-check'}
                    size={18}
                    color={
                      batchConfirm.kind === 'added'
                        ? colors.success
                        : colors.onPrimaryContainer
                    }
                  />
                  <Text
                    style={[
                      Typography.labelLarge,
                      {
                        color:
                          batchConfirm.kind === 'added'
                            ? colors.success
                            : colors.onPrimaryContainer,
                        fontWeight: '700',
                      } as any,
                    ]}
                  >
                    {batchConfirm.kind === 'added'
                      ? t('scanner_confirm_added_title')
                      : t('scanner_confirm_merged_title')}
                  </Text>
                </View>

                <Button
                  mode="text"
                  compact
                  icon="undo"
                  textColor={colors.error}
                  onPress={() => void handleConfirmUndo()}
                >
                  {t('scanner_undo_item')}
                </Button>
              </View>

              {/* Prominent product preview box */}
              <View
                style={[
                  styles.confirmProductBox,
                  {
                    backgroundColor: colors.surfaceSoft,
                    borderColor: colors.outlineVariant,
                  },
                ]}
              >
                {batchConfirm.item.localImageUri || batchConfirm.item.imageUrl ? (
                  <ItemThumbnail
                    uri={batchConfirm.item.localImageUri || batchConfirm.item.imageUrl}
                    size={76}
                    borderRadius={16}
                  />
                ) : (
                  <View
                    style={[
                      styles.confirmThumbPlaceholder,
                      {
                        backgroundColor: colors.surfaceVariant,
                        borderColor: colors.outlineVariant,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="package-variant-closed"
                      size={34}
                      color={colors.primary}
                    />
                  </View>
                )}

                <View style={styles.confirmProductInfo}>
                  <Text
                    style={[
                      Typography.titleMedium,
                      { color: colors.onSurface, fontWeight: '700', writingDirection: 'auto' } as any,
                    ]}
                    numberOfLines={2}
                  >
                    {batchConfirm.item.name}
                  </Text>

                  <View style={styles.confirmMetaRow}>
                    <CategoryChip category={batchConfirm.item.category} />
                    {(batchConfirm.maker || batchConfirm.size) && (
                      <Text
                        style={[Typography.bodySmall, { color: colors.onSurfaceVariant } as any]}
                        numberOfLines={1}
                      >
                        {[batchConfirm.maker, batchConfirm.size].filter(Boolean).join(' · ')}
                      </Text>
                    )}
                  </View>

                  {batchConfirm.kind === 'merged' && batchConfirm.prevQuantity != null && (
                    <Text
                      style={[
                        Typography.labelMedium,
                        { color: colors.primary, fontWeight: '600' } as any,
                      ]}
                    >
                      {t('scanner_confirm_qty_changed', {
                        prev: batchConfirm.prevQuantity,
                        qty: batchConfirm.item.quantity,
                      })}
                    </Text>
                  )}

                  {batchConfirm.item.barcode && (
                    <View style={styles.confirmBarcodeRow}>
                      <MaterialCommunityIcons
                        name="barcode"
                        size={14}
                        color={colors.onSurfaceVariant}
                      />
                      <Text
                        style={[
                          Typography.labelSmall,
                          { color: colors.onSurfaceVariant, fontVariant: ['tabular-nums'] } as any,
                        ]}
                      >
                        {batchConfirm.item.barcode}
                      </Text>
                    </View>
                  )}
                </View>
              </View>

              {/* Inline quantity control */}
              <View
                style={[
                  styles.confirmQtyBar,
                  {
                    backgroundColor: colors.surfaceSoft,
                    borderColor: colors.outlineVariant,
                  },
                ]}
              >
                <Text style={[Typography.labelLarge, { color: colors.onSurface } as any]}>
                  {batchConfirm.item.unit
                    ? `${t('scanner_confirm_qty_label')} (${batchConfirm.item.unit})`
                    : t('scanner_confirm_qty_label')}
                </Text>

                <View style={styles.stepper}>
                  <Pressable
                    onPress={() => void handleConfirmDelta(-1)}
                    hitSlop={8}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.outlineVariant,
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
                    {batchConfirm.item.quantity}
                  </Text>
                  <Pressable
                    onPress={() => void handleConfirmDelta(1)}
                    hitSlop={8}
                    style={[
                      styles.stepBtn,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.outlineVariant,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons name="plus" size={18} color={colors.onSurface} />
                  </Pressable>
                </View>
              </View>

              {/* Decision prompt + Primary CTAs */}
              <Text
                style={[
                  Typography.bodySmall,
                  { color: colors.onSurfaceVariant, textAlign: 'center' } as any,
                ]}
              >
                {t('scanner_confirm_prompt')}
              </Text>

              <View style={styles.confirmActionsRow}>
                <Button
                  mode="contained"
                  icon="barcode-scan"
                  onPress={handleBatchContinue}
                  style={styles.confirmActionBtn}
                  contentStyle={styles.confirmActionBtnContent}
                >
                  {t('scanner_continue_scanning')}
                </Button>
                <Button
                  mode="outlined"
                  icon="check"
                  onPress={closeCleanly}
                  style={styles.confirmActionBtn}
                  contentStyle={styles.confirmActionBtnContent}
                >
                  {batchAddedCount > 0
                    ? t('scanner_finish_to_list', { count: batchAddedCount })
                    : t('scanner_finish_simple')}
                </Button>
              </View>
            </View>
          </View>
        )}

        {/* Batch mode: idle Done bar while scanning */}
        {granted && mode === 'batch' && !unknownBatch && !batchConfirm && (
          <View style={[styles.batchFooter, { paddingBottom: insets.bottom + 14 }]}>
            <Button
              mode="contained"
              onPress={closeCleanly}
              contentStyle={{ paddingVertical: 4 }}
              style={{ borderRadius: 999 }}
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
  unknownBatchBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.34)',
    paddingHorizontal: 14,
  },
  unknownBatchScrollContent: {
    flexGrow: 0,
  },
  unknownBatchCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    boxShadow: '0px 10px 28px rgba(0,0,0,0.35)',
  },
  unknownHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bottomSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  unknownBatchPhotoRow: {
    marginTop: 10,
  },
  unknownPhotoDone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  unknownActionsRow: {
    marginTop: 12,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  batchFooter: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    gap: 10,
  },
  confirmBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.58)',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
  },
  confirmCard: {
    borderRadius: 24,
    borderWidth: 1.5,
    padding: 18,
    gap: 14,
    boxShadow: '0px 10px 28px rgba(0,0,0,0.35)',
  },
  confirmStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  confirmStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  confirmProductBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  confirmThumbPlaceholder: {
    width: 76,
    height: 76,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmProductInfo: {
    flex: 1,
    gap: 6,
  },
  confirmMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  confirmBarcodeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  confirmQtyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  confirmActionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  confirmActionBtn: {
    flex: 1,
    borderRadius: 14,
  },
  confirmActionBtnContent: {
    paddingVertical: 5,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
