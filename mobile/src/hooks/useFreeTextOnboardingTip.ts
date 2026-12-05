import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

const STORAGE_KEY = '@onboarding_free_text_tip_v1';

interface PersistedTipState {
  dismissed: boolean;
  addedCount: number;
}

export interface FreeTextOnboardingTipState {
  hydrated: boolean;
  dismissed: boolean;
  addedCount: number;
  hydrate: () => Promise<void>;
  dismiss: () => void;
  recordManualItemAdded: () => void;
}

let hydrateInFlight: Promise<void> | null = null;

function persistState(state: PersistedTipState): void {
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state)).catch(() => undefined);
}

export const useFreeTextOnboardingTip = create<FreeTextOnboardingTipState>((set, get) => ({
  hydrated: false,
  dismissed: false,
  addedCount: 0,
  hydrate: async () => {
    if (get().hydrated) return;
    if (hydrateInFlight) return hydrateInFlight;
    hydrateInFlight = (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PersistedTipState> | null;
          set({
            hydrated: true,
            dismissed: Boolean(parsed?.dismissed),
            addedCount:
              typeof parsed?.addedCount === 'number' && Number.isFinite(parsed.addedCount)
                ? parsed.addedCount
                : 0,
          });
          return;
        }
      } catch {
        // Ignore corrupted storage and show default tip state.
      }
      set({ hydrated: true });
    })().finally(() => {
      hydrateInFlight = null;
    });
    return hydrateInFlight;
  },
  dismiss: () => {
    const { addedCount } = get();
    set({ dismissed: true });
    persistState({ dismissed: true, addedCount });
  },
  recordManualItemAdded: () => {
    const { addedCount, dismissed } = get();
    const nextCount = addedCount + 1;
    const nextDismissed = dismissed || nextCount >= 2;
    set({ addedCount: nextCount, dismissed: nextDismissed });
    persistState({ dismissed: nextDismissed, addedCount: nextCount });
  },
}));

export const selectShouldShowFreeTextTip = (s: FreeTextOnboardingTipState): boolean =>
  s.hydrated && !s.dismissed && s.addedCount < 2;
