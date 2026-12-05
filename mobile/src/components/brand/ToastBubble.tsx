import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Typography, useIsDark, useThemeColors } from '../../theme';

export type ToastBubbleVariant = 'added' | 'bought' | 'deleted' | 'info';

export interface SalinoToastBubbleProps {
  visible: boolean;
  entryKey?: number | string;
  message: string;
  variant?: ToastBubbleVariant;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss: () => void;
  duration?: number; // default 3800
  bottomOffset?: number; // extra offset above insets.bottom, default 84
}

interface ToastSnapshot {
  message: string;
  variant: ToastBubbleVariant;
  actionLabel?: string;
  onAction?: () => void;
}

export function SalinoToastBubble({
  visible,
  entryKey,
  message,
  variant = 'added',
  actionLabel,
  onAction,
  onDismiss,
  duration = 3800,
  bottomOffset = 84,
}: SalinoToastBubbleProps) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const isDark = useIsDark();

  const [rendered, setRendered] = useState(visible);
  const [snapshot, setSnapshot] = useState<ToastSnapshot>({
    message,
    variant,
    actionLabel,
    onAction,
  });

  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(16)).current;
  const scale = useRef(new Animated.Value(0.95)).current;

  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;

  const prevEntryKeyRef = useRef(entryKey);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopAnim = () => {
    if (activeAnimRef.current) {
      activeAnimRef.current.stop();
      activeAnimRef.current = null;
    }
  };

  useEffect(() => {
    if (visible) {
      setSnapshot({ message, variant, actionLabel, onAction });
    }
  }, [visible, message, variant, actionLabel, onAction]);

  useEffect(() => {
    const animateOut = (notifyDismiss: boolean) => {
      clearTimer();
      stopAnim();
      const anim = Animated.parallel([
        Animated.timing(opacity, {
          toValue: 0,
          duration: 150,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(translateY, {
          toValue: 12,
          duration: 150,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(scale, {
          toValue: 0.96,
          duration: 150,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
      ]);
      activeAnimRef.current = anim;
      anim.start(({ finished }) => {
        if (!finished) return;
        activeAnimRef.current = null;
        renderedRef.current = false;
        setRendered(false);
        if (notifyDismiss) {
          onDismissRef.current();
        }
      });
    };

    if (visible) {
      clearTimer();
      const wasRendered = renderedRef.current;
      const keyChanged = prevEntryKeyRef.current !== entryKey;
      prevEntryKeyRef.current = entryKey;

      if (!wasRendered) {
        renderedRef.current = true;
        setRendered(true);
        stopAnim();
        opacity.setValue(0);
        translateY.setValue(16);
        scale.setValue(0.95);
        const anim = Animated.parallel([
          Animated.timing(opacity, {
            toValue: 1,
            duration: 200,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.spring(translateY, {
            toValue: 0,
            damping: 18,
            stiffness: 240,
            mass: 0.85,
            useNativeDriver: true,
          }),
          Animated.spring(scale, {
            toValue: 1,
            damping: 18,
            stiffness: 240,
            mass: 0.85,
            useNativeDriver: true,
          }),
        ]);
        activeAnimRef.current = anim;
        anim.start(({ finished }) => {
          if (finished) activeAnimRef.current = null;
        });
      } else if (keyChanged) {
        stopAnim();
        opacity.setValue(1);
        translateY.setValue(0);
        scale.setValue(0.97);
        const pulse = Animated.spring(scale, {
          toValue: 1,
          damping: 16,
          stiffness: 260,
          mass: 0.8,
          useNativeDriver: true,
        });
        activeAnimRef.current = pulse;
        pulse.start(({ finished }) => {
          if (finished) activeAnimRef.current = null;
        });
      }

      if (duration > 0) {
        timerRef.current = setTimeout(() => {
          animateOut(true);
        }, duration);
      }
    } else if (renderedRef.current) {
      prevEntryKeyRef.current = entryKey;
      animateOut(false);
    }

    return () => {
      clearTimer();
    };
  }, [visible, entryKey, duration, opacity, translateY, scale]);

  useEffect(() => {
    return () => {
      clearTimer();
      stopAnim();
    };
  }, []);

  if (!rendered) {
    return null;
  }

  const badgeSpec: Record<
    ToastBubbleVariant,
    {
      bg: string;
      icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
      iconSize: number;
      iconColor: string;
    }
  > = {
    added: {
      bg: `${colors.primary}24`,
      icon: 'check-bold',
      iconSize: 17,
      iconColor: colors.primary,
    },
    bought: {
      bg: `${colors.success}24`,
      icon: 'check-circle-outline',
      iconSize: 18,
      iconColor: colors.success,
    },
    deleted: {
      bg: `${colors.tertiary}24`,
      icon: 'trash-can-outline',
      iconSize: 17,
      iconColor: colors.tertiary,
    },
    info: {
      bg: `${colors.primary}20`,
      icon: 'information-outline',
      iconSize: 18,
      iconColor: colors.primary,
    },
  };

  const badge = badgeSpec[snapshot.variant];
  const hasAction = Boolean(snapshot.actionLabel && snapshot.onAction);

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.outer,
        { bottom: insets.bottom + bottomOffset },
      ]}
    >
      <Animated.View
        style={[
          styles.bubble,
          isDark
            ? {
                backgroundColor: '#1A2428',
                borderColor: `${colors.primary}59`,
                boxShadow:
                  '0px 8px 22px rgba(0,0,0,0.45), 0px 2px 6px rgba(0,0,0,0.28)',
              }
            : {
                backgroundColor: '#FFFFFF',
                borderColor: `${colors.primary}45`,
                boxShadow:
                  '0px 6px 18px rgba(13,148,136,0.16), 0px 2px 6px rgba(0,0,0,0.08)',
              },
          {
            opacity,
            transform: [{ translateY }, { scale }],
          },
        ]}
      >
        <View style={[styles.iconBadge, { backgroundColor: badge.bg }]}>
          <MaterialCommunityIcons
            name={badge.icon}
            size={badge.iconSize}
            color={badge.iconColor}
          />
        </View>
        <Text
          numberOfLines={2}
          accessibilityLiveRegion="polite"
          style={[
            Typography.bodyMedium,
            {
              color: colors.onSurface,
              fontWeight: '600',
              flex: 1,
              writingDirection: 'auto',
            } as any,
          ]}
        >
          {snapshot.message}
        </Text>
        {hasAction && (
          <Pressable
            onPress={() => snapshot.onAction?.()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={snapshot.actionLabel}
            style={({ pressed }) => [
              styles.actionPill,
              {
                backgroundColor: `${colors.primary}22`,
                borderColor: `${colors.primary}40`,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text
              style={[
                Typography.labelLarge,
                { color: colors.primary, fontWeight: '700' } as any,
              ]}
            >
              {snapshot.actionLabel}
            </Text>
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 50,
  },
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    maxWidth: 420,
    width: '100%',
    alignSelf: 'center',
    borderRadius: 28,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1.2,
  },
  iconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 6,
  },
});
