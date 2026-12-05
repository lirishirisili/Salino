import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
  type TextInput as RNTextInput,
} from 'react-native';
import { Text, TextInput as PaperTextInput } from 'react-native-paper';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Layout, Typography, useThemeColors } from '../../theme';
import type { AutocompleteSuggestion } from '../../services/householdHistoryIndex';
import { normalizeItemName } from '../../utils/textUtils';
import { ItemThumbnail } from '../media/ItemThumbnail';

interface Props {
  value: string;
  onChangeText: (text: string) => void;
  suggestions: AutocompleteSuggestion[];
  isAutocompleteVisible: boolean;
  onSuggestionSelected: (suggestion: AutocompleteSuggestion) => void;
  label?: string;
  placeholder?: string;
  isError?: boolean;
  onSubmitEditing?: () => void;
  suggestionsMaxHeight?: number;
  onFocusChange?: (focused: boolean) => void;
  contentStyle?: StyleProp<TextStyle>;
  cornerRadius?: number;
  outlineColor?: string;
  activeOutlineColor?: string;
  /** Focus the field on mount (opens the keyboard). */
  autoFocus?: boolean;
  /** Changing this number re-focuses the field (e.g. after "add another"). */
  focusKey?: number;
  /** Changing this number blurs the field and dismisses the keyboard (e.g. after quick-add). */
  blurKey?: number;
}

export function ItemNameAutocompleteField({
  value,
  onChangeText,
  suggestions,
  isAutocompleteVisible,
  onSuggestionSelected,
  label,
  placeholder,
  isError = false,
  onSubmitEditing,
  suggestionsMaxHeight = 280,
  onFocusChange,
  contentStyle,
  cornerRadius = Layout.inputCorner,
  outlineColor,
  activeOutlineColor,
  autoFocus = false,
  focusKey,
  blurKey,
}: Props) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const inputRef = useRef<RNTextInput>(null);

  useEffect(() => {
    if (focusKey === undefined || focusKey === 0) return;
    inputRef.current?.focus();
  }, [focusKey]);

  const [isFocused, setIsFocused] = useState(false);
  const isFocusedRef = useRef(false);
  const selectingSuggestionRef = useRef(false);

  useEffect(() => {
    if (blurKey === undefined || blurKey === 0) return;
    isFocusedRef.current = false;
    setIsFocused(false);
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, [blurKey]);

  const trimmedValue = value.trim();
  const normalizedValue = normalizeItemName(trimmedValue);
  const hasExactMatch = useMemo(() => {
    if (!trimmedValue) return false;
    const lower = trimmedValue.toLowerCase();
    return suggestions.some(
      (s) =>
        normalizeItemName(s.displayName) === normalizedValue ||
        s.displayName.trim().toLowerCase() === lower,
    );
  }, [normalizedValue, suggestions, trimmedValue]);

  const showCustomRow =
    isFocused &&
    trimmedValue.length >= 1 &&
    !hasExactMatch &&
    Boolean(onSubmitEditing);

  const expanded = (isAutocompleteVisible && suggestions.length > 0) || showCustomRow;

  const wrapperBorderColor = expanded
    ? colors.primary
    : 'transparent';

  const inputOutlineBorderColor = expanded
    ? 'transparent'
    : undefined;

  const household = useMemo(
    () => (isAutocompleteVisible ? suggestions.filter((s) => s.source === 'HOUSEHOLD_HISTORY') : []),
    [isAutocompleteVisible, suggestions],
  );
  const catalog = useMemo(
    () => (isAutocompleteVisible ? suggestions.filter((s) => s.source === 'CATEGORY_CATALOG') : []),
    [isAutocompleteVisible, suggestions],
  );

  type ListItem =
    | { type: 'header'; title: string; icon: string; key: string }
    | { type: 'suggestion'; data: AutocompleteSuggestion; key: string }
    | { type: 'divider'; key: string }
    | { type: 'custom'; text: string; key: string };

  const listData = useMemo<ListItem[]>(() => {
    const items: ListItem[] = [];
    if (household.length > 0) {
      items.push({
        type: 'header',
        title: t('autocomplete_section_household'),
        icon: 'history',
        key: 'header_household',
      });
      household.forEach((s) =>
        items.push({ type: 'suggestion', data: s, key: `h:${s.displayName}` }),
      );
    }
    if (household.length > 0 && catalog.length > 0) {
      items.push({ type: 'divider', key: 'divider' });
    }
    if (catalog.length > 0) {
      items.push({
        type: 'header',
        title: t('autocomplete_section_catalog'),
        icon: 'magnify',
        key: 'header_catalog',
      });
      catalog.forEach((s) =>
        items.push({ type: 'suggestion', data: s, key: `c:${s.displayName}` }),
      );
    }
    if (showCustomRow) {
      if (household.length > 0 || catalog.length > 0) {
        items.push({ type: 'divider', key: 'divider_custom' });
      }
      items.push({ type: 'custom', text: trimmedValue, key: 'custom_add' });
    }
    return items;
  }, [household, catalog, showCustomRow, trimmedValue, t]);

  const handleFocus = useCallback(() => {
    selectingSuggestionRef.current = false;
    isFocusedRef.current = true;
    setIsFocused(true);
    onFocusChange?.(true);
  }, [onFocusChange]);

  const handleBlur = useCallback(() => {
    // Tapping a suggestion blurs the field first; ignore that blur so the
    // parent can apply the selection without fighting the keyboard.
    if (selectingSuggestionRef.current) {
      selectingSuggestionRef.current = false;
      return;
    }
    isFocusedRef.current = false;
    setIsFocused(false);
    onFocusChange?.(false);
  }, [onFocusChange]);

  const handleSuggestionPress = useCallback(
    (suggestion: AutocompleteSuggestion) => {
      selectingSuggestionRef.current = true;
      isFocusedRef.current = false;
      setIsFocused(false);
      onSuggestionSelected(suggestion);
      setTimeout(() => {
        selectingSuggestionRef.current = false;
      }, 0);
    },
    [onSuggestionSelected],
  );

  const handleCustomAddPress = useCallback(() => {
    selectingSuggestionRef.current = true;
    isFocusedRef.current = false;
    setIsFocused(false);
    onSubmitEditing?.();
    setTimeout(() => {
      selectingSuggestionRef.current = false;
    }, 0);
  }, [onSubmitEditing]);

  const renderItem = useCallback(
    ({ item }: { item: ListItem }) => {
      if (item.type === 'header') {
        return (
          <View style={styles.sectionHeader}>
            <MaterialCommunityIcons
              name={item.icon as any}
              size={16}
              color={colors.primary}
            />
            <Text
              style={[
                Typography.labelLarge,
                { color: colors.onSurfaceVariant, marginLeft: 8 } as any,
              ]}
            >
              {item.title}
            </Text>
          </View>
        );
      }
      if (item.type === 'divider') {
        return (
          <View
            style={[
              styles.divider,
              { backgroundColor: `${colors.outlineVariant}99` },
            ]}
          />
        );
      }
      if (item.type === 'custom') {
        return (
          <Pressable
            onPress={handleCustomAddPress}
            accessibilityRole="button"
            accessibilityLabel={t('autocomplete_custom_add', { name: item.text })}
            style={({ pressed }) => [
              styles.customRow,
              { backgroundColor: `${colors.primary}12` },
              pressed && { backgroundColor: `${colors.primary}20` },
            ]}
          >
            <View style={[styles.customBadge, { backgroundColor: `${colors.primary}24` }]}>
              <MaterialCommunityIcons name="plus" size={17} color={colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  Typography.bodyMedium,
                  { color: colors.primary, fontWeight: '700', writingDirection: 'auto' } as any,
                ]}
                numberOfLines={1}
              >
                {t('autocomplete_custom_add', { name: item.text })}
              </Text>
              <Text
                style={[
                  Typography.bodySmall,
                  { color: colors.onSurfaceVariant, writingDirection: 'auto' } as any,
                ]}
                numberOfLines={2}
              >
                {t('autocomplete_custom_hint')}
              </Text>
            </View>
          </Pressable>
        );
      }
      const suggestion = item.data;
      return (
        <Pressable
          onPress={() => handleSuggestionPress(suggestion)}
          style={({ pressed }) => [
            styles.suggestionRow,
            pressed && { backgroundColor: `${colors.primary}11` },
          ]}
        >
          <Text
            style={[
              Typography.bodyLarge,
              { color: colors.onSurface, flex: 1 } as any,
            ]}
          >
            {suggestion.displayName}
          </Text>
          {!!suggestion.imageUrl && (
            <View style={{ marginStart: 8, marginEnd: 8 }}>
              <ItemThumbnail uri={suggestion.imageUrl} size={28} borderRadius={6} />
            </View>
          )}
          {suggestion.category && (
            <Text
              style={[
                Typography.bodySmall,
                { color: colors.onSurfaceVariant } as any,
              ]}
            >
              {t(`category_${suggestion.category.toLowerCase()}`)}
            </Text>
          )}
        </Pressable>
      );
    },
    [colors, handleCustomAddPress, handleSuggestionPress, t],
  );

  const wrapperRadius = expanded
    ? { borderTopLeftRadius: cornerRadius, borderTopRightRadius: cornerRadius, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 }
    : { borderRadius: cornerRadius };

  return (
    <View
      style={[
        styles.wrapper,
        {
          borderColor: wrapperBorderColor,
          backgroundColor: expanded ? colors.surface : 'transparent',
        },
        wrapperRadius,
      ]}
    >
      <PaperTextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        autoFocus={autoFocus}
        label={label}
        placeholder={placeholder}
        mode="outlined"
        textColor={colors.onSurface}
        placeholderTextColor={colors.outline}
        // Match Android salinoWebOutlinedFieldColors(): surface fill, primary
        // when focused, outlineVariant when idle.
        theme={{
          colors: {
            primary: colors.primary,
            onSurfaceVariant: colors.onSurfaceVariant,
            error: colors.error,
            background: colors.surface,
          },
          roundness: cornerRadius,
        }}
        outlineColor={isError ? colors.error : outlineColor ?? colors.outlineVariant}
        activeOutlineColor={isError ? colors.error : activeOutlineColor ?? colors.primary}
        outlineStyle={[
          styles.outline,
          { borderRadius: cornerRadius },
          inputOutlineBorderColor != null && { borderColor: inputOutlineBorderColor },
        ]}
        style={[styles.input, { backgroundColor: colors.surface }]}
        contentStyle={contentStyle}
        error={isError}
        autoCorrect={false}
        returnKeyType="done"
        blurOnSubmit={false}
        onSubmitEditing={onSubmitEditing}
        onFocus={handleFocus}
        onBlur={handleBlur}
      />
      <View
        style={[
          styles.dropdownPanel,
          {
            maxHeight: expanded ? suggestionsMaxHeight : 0,
            backgroundColor: expanded ? colors.surface : 'transparent',
          },
        ]}
        pointerEvents={expanded ? 'auto' : 'none'}
      >
        <View style={[styles.borderLine, { backgroundColor: expanded ? colors.primary : 'transparent' }]} />
        <FlatList
          data={expanded ? listData : []}
          renderItem={renderItem}
          keyExtractor={(item) => item.key}
          keyboardShouldPersistTaps="handled"
          focusable={false}
          scrollEnabled
          nestedScrollEnabled
          removeClippedSubviews={false}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderWidth: 1,
    borderRadius: Layout.inputCorner,
    overflow: 'hidden',
  },
  outline: {
    borderRadius: Layout.inputCorner,
  },
  input: {
    backgroundColor: 'transparent',
  },
  dropdownPanel: {
    overflow: 'hidden',
  },
  borderLine: {
    height: 1,
    width: '100%',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  customRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  customBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: 1,
    marginHorizontal: 12,
    marginVertical: 4,
  },
});
