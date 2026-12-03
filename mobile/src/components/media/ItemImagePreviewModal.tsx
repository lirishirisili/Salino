import React from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { Image } from 'expo-image';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import type { ShoppingItem } from '../../models';
import { Typography } from '../../theme';

type PreviewableItem = Pick<
  ShoppingItem,
  'name' | 'note' | 'barcode' | 'localImageUri' | 'imageUrl'
>;

interface ItemImagePreviewModalProps {
  item: PreviewableItem | null;
  onDismiss: () => void;
}

/** Full-screen product photo viewer with item name, note, and barcode caption. */
export function ItemImagePreviewModal({ item, onDismiss }: ItemImagePreviewModalProps) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const uri = item ? item.localImageUri || item.imageUrl : null;

  return (
    <Modal
      visible={!!item && !!uri}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onDismiss}
    >
      <View style={styles.backdrop}>
        <Pressable
          onPress={onDismiss}
          style={[styles.closeBtn, { top: insets.top + 12 }]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('scanner_batch_close')}
        >
          <MaterialCommunityIcons name="close" size={26} color="#FFFFFF" />
        </Pressable>

        {uri && (
          <Pressable style={styles.imageWrap} onPress={onDismiss}>
            <Image
              source={{ uri }}
              style={styles.fullImage}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={150}
            />
          </Pressable>
        )}

        {item && (
          <View style={[styles.caption, { paddingBottom: insets.bottom + 20 }]}>
            <Text style={[Typography.titleLarge, { color: '#FFFFFF', textAlign: 'center' } as any]}>
              {item.name}
            </Text>
            {!!item.note?.trim() && (
              <Text
                style={[
                  Typography.bodyMedium,
                  { color: 'rgba(255,255,255,0.82)', textAlign: 'center', marginTop: 4 } as any,
                ]}
              >
                {item.note.trim()}
              </Text>
            )}
            {!!item.barcode && (
              <View style={styles.barcodePill}>
                <MaterialCommunityIcons name="barcode" size={16} color="#FFFFFF" />
                <Text style={[Typography.labelMedium, { color: '#FFFFFF' } as any]}>
                  {item.barcode}
                </Text>
              </View>
            )}
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.92)',
    justifyContent: 'space-between',
  },
  closeBtn: {
    position: 'absolute',
    end: 16,
    zIndex: 10,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageWrap: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 64,
  },
  fullImage: {
    width: '100%',
    height: '100%',
  },
  caption: {
    paddingHorizontal: 24,
    paddingTop: 12,
    alignItems: 'center',
  },
  barcodePill: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
});
