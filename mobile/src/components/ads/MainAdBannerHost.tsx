import React, { createContext, useContext, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SalinoGradientBackground } from '../brand';
import { BottomBannerAd } from './BottomBannerAd';
import { useIsPremium } from '../../services/premium';
import { getAdsConfig } from '../../services/adsConfig';

type MainAdBannerContextValue = {
  bannerHeight: number;
};

const MainAdBannerContext = createContext<MainAdBannerContextValue>({
  bannerHeight: 0,
});

export function useMainBottomInset(): number {
  const insets = useSafeAreaInsets();
  const { bannerHeight } = useContext(MainAdBannerContext);
  return bannerHeight > 0 ? 0 : insets.bottom;
}

export function useMainBannerHeight(): number {
  const { bannerHeight } = useContext(MainAdBannerContext);
  return bannerHeight;
}

type MainAdBannerHostProps = {
  children: React.ReactNode;
};

/**
 * Stacks main navigation above a bottom banner (in document flow, not overlay).
 * The shared SalinoGradientBackground wraps both content and banner so the ad
 * sits on the same glow layer as Kotlin's transparent Scaffold.
 *
 * One banner instance stays mounted for the whole (main) stack so every
 * authenticated screen (list, supermarket, history, activity, settings,
 * add/edit item) shows the same bottom ad without remount churn.
 */
export function MainAdBannerHost({ children }: MainAdBannerHostProps) {
  const isPremium = useIsPremium();
  const showBanner = !isPremium && getAdsConfig().adsEnabled;
  const [inFlowHeight, setInFlowHeight] = useState(0);
  const bannerHeight = showBanner ? inFlowHeight : 0;
  const contextValue = useMemo(() => ({ bannerHeight }), [bannerHeight]);

  return (
    <MainAdBannerContext.Provider value={contextValue}>
      <SalinoGradientBackground style={styles.root}>
        <View style={styles.content}>{children}</View>
        {showBanner && <BottomBannerAd visible onInFlowHeightChange={setInFlowHeight} />}
      </SalinoGradientBackground>
    </MainAdBannerContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flex: 1,
    minHeight: 0,
  },
});
