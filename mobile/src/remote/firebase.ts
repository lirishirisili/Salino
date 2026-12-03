import { initializeApp } from 'firebase/app';
import { initializeAuth, getReactNativePersistence } from 'firebase/auth';
import { initializeFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { getStorage } from 'firebase/storage';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { firebaseConfig } from './firebaseConfig';

const app = initializeApp(firebaseConfig);

export const auth = initializeAuth(app, {
  persistence: getReactNativePersistence(AsyncStorage),
});

// IMPORTANT: On React Native / Android, Firestore's default WebChannel streaming
// transport frequently hangs for tens of seconds on certain networks before
// falling back. Enabling auto-detection lets it switch to long-polling quickly
// when streaming is unavailable, eliminating the "stuck on loading after Google
// sign-in" symptom that goes away only after killing & relaunching the app.
export const db = initializeFirestore(app, {
  experimentalAutoDetectLongPolling: true,
});

/** Cloud Functions instance (europe-west1) — mirrors Android AppModule wiring. */
export const functions = getFunctions(app, 'europe-west1');

/** Price comparison runs in Tel Aviv (me-west1), next to the chains' price portals. */
export const pricesFunctions = getFunctions(app, 'me-west1');

export const storage = getStorage(app);

export default app;
