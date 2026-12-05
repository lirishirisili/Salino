import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Typography, useIsDark, useThemeColors } from '../../theme';

export interface FreeTextTipBubbleProps {
  visible: boolean;
  onDismiss: () => void;
}

export function FreeTextTipBubble({ visible, onDismiss }: FreeTextTipBubbleProps) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const isDark = useIsDark();

  if (!visible) return null;

  const bubbleBg = isDark ? '#172827' : '#ECFDF8';
  const borderColor = `${colors.primary}55`;

  return (
    <View style={styles.container}>
      <View
        pointerEvents="none"
        style={[
          styles.notch,
          {
            backgroundColor: bubbleBg,
            borderTopColor: borderColor,
            borderLeftColor: borderColor,
          },
        ]}
      />
      <View
        style={[
          styles.bubble,
          {
            backgroundColor: bubbleBg,
            borderColor,
            boxShadow: isDark
              ? '0px 6px 16px rgba(0,0,0,0.34)'
              : '0px 6px 16px rgba(13,148,136,0.12)',
          },
        ]}
      >
        <View style={[styles.iconBadge, { backgroundColor: `${colors.primary}24` }]}>
          <MaterialCommunityIcons
            name="lightbulb-on-outline"
            size={16}
            color={colors.primary}
          />
        </View>
        <View style={styles.textCol}>
          <Text
            style={[
              Typography.labelLarge,
              {
                color: colors.primary,
                fontWeight: '700',
                writingDirection: 'auto',
              } as any,
            ]}
          >
            {t('onboarding_free_text_title')}
          </Text>
          <Text
            style={[
              Typography.bodySmall,
              {
                color: colors.onSurface,
                marginTop: 2,
                writingDirection: 'auto',
              } as any,
            ]}
          >
            {t('onboarding_free_text_body')}
          </Text>
        </View>
        <Pressable
          onPress={onDismiss}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('scanner_batch_close')}
          style={({ pressed }) => [
            styles.closeBtn,
            pressed && { opacity: 0.6 },
          ]}
        >
          <MaterialCommunityIcons
            name="close"
            size={16}
            color={colors.onSurfaceVariant}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 10,
    position: 'relative',
  },
  notch: {
    position: 'absolute',
    top: -6,
    start: 28,
    width: 12,
    height: 12,
    transform: [{ rotate: '45deg' }],
    borderTopWidth: 1,
    borderLeftWidth: 1,
    zIndex: 1,
  },
  bubble: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderWidth: 1,
  },
  iconBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  textCol: {
    flex: 1,
  },
  closeBtn: {
    padding: 2,
    marginTop: 1,
  },
});
