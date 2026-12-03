import React from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { Image } from 'expo-image';
import { useThemeColors } from '../../theme';

interface ItemThumbnailProps {
  uri: string | null | undefined;
  size?: number;
  borderRadius?: number;
  onPress?: () => void;
  accessibilityLabel?: string;
}

/**
 * Cached thumbnail for shopping list / supermarket / edit rows.
 * Stops event propagation when tapped so row-level tap actions (e.g. "mark bought") do not fire.
 */
export function ItemThumbnail({
  uri,
  size = 44,
  borderRadius = 10,
  onPress,
  accessibilityLabel,
}: ItemThumbnailProps) {
  const colors = useThemeColors();
  if (!uri) return null;

  const boxStyle = [
    styles.box,
    {
      width: size,
      height: size,
      borderRadius,
      borderColor: `${colors.outlineVariant}66`,
      backgroundColor: colors.surfaceVariant,
    },
  ];

  const img = (
    <Image
      source={{ uri }}
      style={{ width: size, height: size, borderRadius }}
      contentFit="cover"
      cachePolicy="memory-disk"
      transition={120}
    />
  );

  if (!onPress) {
    return <View style={boxStyle}>{img}</View>;
  }

  const handlePress = (e: GestureResponderEvent) => {
    e.stopPropagation();
    onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [boxStyle, pressed && { opacity: 0.78 }]}
    >
      {img}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    overflow: 'hidden',
    borderWidth: 1,
    flexShrink: 0,
  },
});
