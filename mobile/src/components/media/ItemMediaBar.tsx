import React, { useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { pickItemImage, type PickImageSource } from '../../services/itemImageService';
import { Typography, useThemeColors } from '../../theme';
import { ItemThumbnail } from './ItemThumbnail';

interface ItemMediaBarProps {
  imageUri: string | null;
  barcode: string | null;
  barcodeLabel?: string | null;
  disabled?: boolean;
  onImagePicked: (localUri: string) => void;
  onImageRemove: () => void;
  onImagePreview: () => void;
  onScanBarcodePress: () => void;
  onBarcodeRemove: () => void;
}

/**
 * Compact media & barcode bar for AddItemScreen and EditItemScreen.
 * Shows clean action chips when empty and compact previews once attached.
 */
export function ItemMediaBar({
  imageUri,
  barcode,
  barcodeLabel,
  disabled = false,
  onImagePicked,
  onImageRemove,
  onImagePreview,
  onScanBarcodePress,
  onBarcodeRemove,
}: ItemMediaBarProps) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const [picking, setPicking] = useState(false);

  const runPick = async (source: PickImageSource) => {
    if (picking || disabled) return;
    setPicking(true);
    try {
      const localUri = await pickItemImage(source);
      if (localUri) onImagePicked(localUri);
    } catch {
      Alert.alert('', t('error_generic'));
    } finally {
      setPicking(false);
    }
  };

  const handlePhotoPress = () => {
    if (picking || disabled) return;
    if (Platform.OS === 'web') {
      void runPick('library');
      return;
    }
    Alert.alert(t('item_photo_pick_title'), t('item_photo_pick_body'), [
      { text: t('photo_list_camera'), onPress: () => void runPick('camera') },
      { text: t('photo_list_gallery'), onPress: () => void runPick('library') },
      { text: t('cancel'), style: 'cancel' },
    ]);
  };

  return (
    <View style={styles.container}>
      <View style={styles.actionsRow}>
        <Pressable
          onPress={handlePhotoPress}
          disabled={disabled || picking}
          accessibilityRole="button"
          accessibilityLabel={imageUri ? t('item_photo_change') : t('item_photo_add')}
          style={({ pressed }) => [
            styles.chip,
            {
              borderColor: colors.outlineVariant,
              backgroundColor: `${colors.primary}12`,
              opacity: pressed || disabled ? 0.7 : 1,
            },
          ]}
        >
          {picking ? (
            <ActivityIndicator size={16} color={colors.primary} />
          ) : (
            <MaterialCommunityIcons name="camera-plus-outline" size={18} color={colors.primary} />
          )}
          <Text style={[Typography.labelMedium, { color: colors.primary, fontWeight: '600' } as any]}>
            {imageUri ? t('item_photo_change') : t('item_photo_add')}
          </Text>
        </Pressable>

        {Platform.OS !== 'web' && (
          <Pressable
            onPress={onScanBarcodePress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={t('item_barcode_scan')}
            style={({ pressed }) => [
              styles.chip,
              {
                borderColor: colors.outlineVariant,
                backgroundColor: `${colors.primary}12`,
                opacity: pressed || disabled ? 0.7 : 1,
              },
            ]}
          >
            <MaterialCommunityIcons name="barcode-scan" size={18} color={colors.primary} />
            <Text style={[Typography.labelMedium, { color: colors.primary, fontWeight: '600' } as any]}>
              {t('item_barcode_scan')}
            </Text>
          </Pressable>
        )}
      </View>

      {(imageUri || barcode) && (
        <View style={styles.previewRow}>
          {imageUri && (
            <View style={styles.thumbWrap}>
              <ItemThumbnail
                uri={imageUri}
                size={72}
                borderRadius={14}
                onPress={onImagePreview}
                accessibilityLabel={t('item_photo_pick_title')}
              />
              <Pressable
                onPress={onImageRemove}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('item_photo_remove')}
                style={[styles.removeBadge, { backgroundColor: colors.surface, borderColor: colors.outlineVariant }]}
              >
                <MaterialCommunityIcons name="close" size={14} color={colors.error} />
              </Pressable>
            </View>
          )}

          {barcode && (
            <View
              style={[
                styles.barcodePill,
                { backgroundColor: `${colors.primaryContainer}55`, borderColor: `${colors.primary}40` },
              ]}
            >
              <MaterialCommunityIcons name="barcode" size={18} color={colors.primary} />
              <View style={{ flexShrink: 1 }}>
                <Text style={[Typography.labelMedium, { color: colors.onSurface, fontWeight: '600' } as any]}>
                  {barcode}
                </Text>
                {!!barcodeLabel && (
                  <Text
                    style={[Typography.bodySmall, { color: colors.onSurfaceVariant } as any]}
                    numberOfLines={1}
                  >
                    {barcodeLabel}
                  </Text>
                )}
              </View>
              <Pressable
                onPress={onBarcodeRemove}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t('item_barcode_remove')}
                style={{ padding: 2 }}
              >
                <MaterialCommunityIcons name="close-circle" size={18} color={colors.onSurfaceVariant} />
              </Pressable>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  previewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  thumbWrap: {
    position: 'relative',
  },
  removeBadge: {
    position: 'absolute',
    top: -6,
    end: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barcodePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    maxWidth: '100%',
  },
});
