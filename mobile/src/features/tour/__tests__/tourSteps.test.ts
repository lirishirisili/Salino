import { WHATS_NEW_ID } from '../config';
import { stepsForUser } from '../tourSteps';

import he from '../../../i18n/locales/he.json';
import en from '../../../i18n/locales/en.json';
import ar from '../../../i18n/locales/ar.json';
import ru from '../../../i18n/locales/ru.json';
import fr from '../../../i18n/locales/fr.json';
import es from '../../../i18n/locales/es.json';
import am from '../../../i18n/locales/am.json';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ regionCode: 'US' }]),
}));

const LOCALES: Record<string, Record<string, string>> = {
  he,
  en,
  ar,
  ru,
  fr,
  es,
  am,
};

describe('tourSteps & What\'s New configuration', () => {
  it('uses the updated release WHATS_NEW_ID', () => {
    expect(WHATS_NEW_ID).toBe('barcode_photos_prices_v1');
  });

  it('includes barcode, itemPhotos, priceCompare, and aiTools for Israeli users in What\'s New', () => {
    const steps = stepsForUser('whatsNew', 'he');
    const ids = steps.map((s) => s.id);
    expect(ids).toEqual([
      'whatsNew.barcode',
      'whatsNew.itemPhotos',
      'whatsNew.priceCompare',
      'whatsNew.aiTools',
    ]);
  });

  it('omits priceCompare when price comparison is unavailable for locale/region', () => {
    const whatsNewEn = stepsForUser('whatsNew', 'en').map((s) => s.id);
    expect(whatsNewEn).not.toContain('whatsNew.priceCompare');
    expect(whatsNewEn).toContain('whatsNew.barcode');
    expect(whatsNewEn).toContain('whatsNew.itemPhotos');
    expect(whatsNewEn).toContain('whatsNew.aiTools');

    const fullEn = stepsForUser('full', 'en').map((s) => s.id);
    expect(fullEn).not.toContain('priceCompare');
    expect(fullEn).toContain('barcode');
    expect(fullEn).toContain('aiActions');
    expect(fullEn).toContain('recurring');
  });

  it('includes all major features in the full guided tour for Hebrew', () => {
    const steps = stepsForUser('full', 'he');
    const ids = steps.map((s) => s.id);
    expect(ids).toEqual([
      'hero',
      'quickAdd',
      'barcode',
      'aiActions',
      'priceCompare',
      'filters',
      'addFab',
      'supermarketFab',
      'homes',
      'settings',
      'invite',
      'recurring',
      'activity',
      'history',
      'done',
    ]);
  });

  it('has non-empty translations for every tour & whatsNew step in all 7 locales', () => {
    const allSteps = [
      ...stepsForUser('full', 'he'),
      ...stepsForUser('whatsNew', 'he'),
    ];
    for (const [lang, dict] of Object.entries(LOCALES)) {
      expect(typeof dict['tour.replayWhatsNew']).toBe('string');
      expect(dict['tour.replayWhatsNew'].trim().length).toBeGreaterThan(0);

      for (const step of allSteps) {
        expect({ lang, key: step.titleKey, val: dict[step.titleKey] }).toEqual({
          lang,
          key: step.titleKey,
          val: expect.stringMatching(/\S/),
        });
        expect({ lang, key: step.bodyKey, val: dict[step.bodyKey] }).toEqual({
          lang,
          key: step.bodyKey,
          val: expect.stringMatching(/\S/),
        });
      }
    }
  });
});
