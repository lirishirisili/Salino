import { Platform } from 'react-native';
import { isPriceCompareAvailable } from '../../services/prices/availability';
import type { TourMode, TourStep } from './types';

/** Sharing a WhatsApp message directly into the app works on Android (via share sheet). */
const AI_TOOLS_WHATS_NEW_BODY_KEY =
  Platform.OS === 'android' ? 'tour.whatsNew.aiTools.bodyAndroid' : 'tour.whatsNew.aiTools.body';

const AI_ACTIONS_TOUR_BODY_KEY =
  Platform.OS === 'android' ? 'tour.steps.aiActions.bodyAndroid' : 'tour.steps.aiActions.body';

/** Builds the guided tour step list, filtered cleanly by platform & region availability. */
export function buildTourSteps(language = 'he'): TourStep[] {
  const steps: TourStep[] = [
    {
      id: 'hero',
      anchorId: 'list.hero',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.steps.hero.title',
      bodyKey: 'tour.steps.hero.body',
    },
    {
      id: 'quickAdd',
      anchorId: 'list.quickAdd',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.steps.quickAdd.title',
      bodyKey: 'tour.steps.quickAdd.body',
    },
  ];

  if (Platform.OS !== 'web') {
    steps.push({
      id: 'barcode',
      anchorId: 'list.barcode',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.steps.barcode.title',
      bodyKey: 'tour.steps.barcode.body',
    });
  }

  steps.push({
    id: 'aiActions',
    anchorId: 'list.aiActions',
    route: 'shopping-list',
    scrollIntoView: true,
    titleKey: 'tour.steps.aiActions.title',
    bodyKey: AI_ACTIONS_TOUR_BODY_KEY,
  });

  if (isPriceCompareAvailable(language)) {
    steps.push({
      id: 'priceCompare',
      anchorId: 'list.priceCompare',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.steps.priceCompare.title',
      bodyKey: 'tour.steps.priceCompare.body',
    });
  }

  steps.push(
    {
      id: 'filters',
      anchorId: 'list.filters',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.steps.filters.title',
      bodyKey: 'tour.steps.filters.body',
    },
    {
      id: 'addFab',
      anchorId: 'list.addFab',
      route: 'shopping-list',
      titleKey: 'tour.steps.addFab.title',
      bodyKey: 'tour.steps.addFab.body',
    },
    {
      id: 'supermarketFab',
      anchorId: 'list.supermarketFab',
      route: 'shopping-list',
      titleKey: 'tour.steps.supermarketFab.title',
      bodyKey: 'tour.steps.supermarketFab.body',
    },
    {
      id: 'homes',
      anchorId: 'list.homes',
      route: 'shopping-list',
      titleKey: 'tour.steps.homes.title',
      bodyKey: 'tour.steps.homes.body',
    },
    {
      id: 'settings',
      anchorId: 'list.settings',
      route: 'shopping-list',
      titleKey: 'tour.steps.settings.title',
      bodyKey: 'tour.steps.settings.body',
    },
    {
      id: 'invite',
      anchorId: 'settings.invite',
      route: 'settings',
      scrollIntoView: true,
      titleKey: 'tour.steps.invite.title',
      bodyKey: 'tour.steps.invite.body',
    },
    {
      id: 'recurring',
      anchorId: 'settings.recurring',
      route: 'settings',
      scrollIntoView: true,
      titleKey: 'tour.steps.recurring.title',
      bodyKey: 'tour.steps.recurring.body',
    },
    {
      id: 'activity',
      anchorId: 'list.activity',
      route: 'shopping-list',
      titleKey: 'tour.steps.activity.title',
      bodyKey: 'tour.steps.activity.body',
    },
    {
      id: 'history',
      anchorId: 'history.title',
      route: 'history',
      titleKey: 'tour.steps.history.title',
      bodyKey: 'tour.steps.history.body',
    },
    {
      id: 'done',
      route: 'shopping-list',
      titleKey: 'tour.steps.done.title',
      bodyKey: 'tour.steps.done.body',
    },
  );

  return steps;
}

/**
 * Shown once to existing users who already finished the tour before this release.
 * Bump WHATS_NEW_ID (config.ts) when shipping the next wave of features.
 */
export function buildWhatsNewSteps(language = 'he'): TourStep[] {
  const steps: TourStep[] = [];

  if (Platform.OS !== 'web') {
    steps.push({
      id: 'whatsNew.barcode',
      anchorId: 'list.barcode',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.whatsNew.barcode.title',
      bodyKey: 'tour.whatsNew.barcode.body',
    });
  }

  steps.push({
    id: 'whatsNew.itemPhotos',
    anchorId: 'list.addFab',
    route: 'shopping-list',
    titleKey: 'tour.whatsNew.itemPhotos.title',
    bodyKey: 'tour.whatsNew.itemPhotos.body',
  });

  if (isPriceCompareAvailable(language)) {
    steps.push({
      id: 'whatsNew.priceCompare',
      anchorId: 'list.priceCompare',
      route: 'shopping-list',
      scrollIntoView: true,
      titleKey: 'tour.whatsNew.priceCompare.title',
      bodyKey: 'tour.whatsNew.priceCompare.body',
    });
  }

  steps.push({
    id: 'whatsNew.aiTools',
    anchorId: 'list.aiActions',
    route: 'shopping-list',
    scrollIntoView: true,
    titleKey: 'tour.whatsNew.aiTools.title',
    bodyKey: AI_TOOLS_WHATS_NEW_BODY_KEY,
  });

  return steps;
}

export const TOUR_STEPS: TourStep[] = buildTourSteps('he');
export const WHATS_NEW_STEPS: TourStep[] = buildWhatsNewSteps('he');

export function stepsForUser(mode: TourMode = 'full', language = 'he'): TourStep[] {
  return mode === 'whatsNew' ? buildWhatsNewSteps(language) : buildTourSteps(language);
}
