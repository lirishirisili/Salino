import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  where,
  limit,
  arrayUnion,
  arrayRemove,
  Timestamp,
  Unsubscribe,
  writeBatch,
  type CollectionReference,
} from 'firebase/firestore';
import { db } from './firebase';
import { ShoppingItem, Household, HouseholdMember, ActivityLog, RecurringItem } from '../models';
import type { NotificationPreferences } from '../models/types';

// Collection references
export const usersCol = () => collection(db, 'users');
export const householdsCol = () => collection(db, 'households');
export const itemsCol = (householdId: string) =>
  collection(db, 'households', householdId, 'items');
export const membersCol = (householdId: string) =>
  collection(db, 'households', householdId, 'members');
export const activityCol = (householdId: string) =>
  collection(db, 'households', householdId, 'activity');
export const recurringCol = (householdId: string) =>
  collection(db, 'households', householdId, 'recurringItems');
/** Invite-code index (`inviteCodes/{code}` → `{ householdId }`). Rules allow `get` only, never listing. */
export const inviteCodeDoc = (code: string) => doc(db, 'inviteCodes', code);

// Shopping items listener
export const subscribeToItems = (
  householdId: string,
  onData: (items: ShoppingItem[]) => void,
  onError?: (error: Error) => void
): Unsubscribe => {
  const q = query(itemsCol(householdId), orderBy('updatedAt', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: ShoppingItem[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as ShoppingItem[];
      onData(items);
    },
    onError
  );
};

// Household listener
export const subscribeToHousehold = (
  householdId: string,
  onData: (household: Household) => void,
  onError?: (error: Error) => void,
  /** Server confirmed the home doc no longer exists (e.g. an ended trip home was deleted). */
  onMissing?: () => void
): Unsubscribe => {
  const ref = doc(db, 'households', householdId);
  return onSnapshot(
    ref,
    (snapshot) => {
      if (snapshot.exists()) {
        onData({ id: snapshot.id, ...snapshot.data() } as Household);
      } else if (!snapshot.metadata.fromCache) {
        onMissing?.();
      }
    },
    onError
  );
};

// Members listener
export const subscribeToMembers = (
  householdId: string,
  onData: (members: HouseholdMember[]) => void,
  onError?: (error: Error) => void
): Unsubscribe => {
  const q = query(membersCol(householdId));
  return onSnapshot(
    q,
    (snapshot) => {
      const members: HouseholdMember[] = snapshot.docs.map((d) => ({
        userId: d.id,
        ...d.data(),
      })) as HouseholdMember[];
      onData(members);
    },
    onError
  );
};

/** Upper bound on activity logs streamed to the client. */
export const ACTIVITY_FEED_LIMIT = 100;

// Activity feed listener
export const subscribeToActivity = (
  householdId: string,
  onData: (logs: ActivityLog[]) => void,
  onError?: (error: Error) => void
): Unsubscribe => {
  const q = query(
    activityCol(householdId),
    orderBy('createdAt', 'desc'),
    limit(ACTIVITY_FEED_LIMIT)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const logs: ActivityLog[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as ActivityLog[];
      onData(logs);
    },
    onError
  );
};

// Recurring items listener
export const subscribeToRecurringItems = (
  householdId: string,
  onData: (items: RecurringItem[]) => void,
  onError?: (error: Error) => void
): Unsubscribe => {
  const q = query(recurringCol(householdId), where('enabled', '==', true));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: RecurringItem[] = snapshot.docs.map((d) => ({
        id: d.id,
        ...d.data(),
      })) as RecurringItem[];
      onData(items);
    },
    onError
  );
};

// Local-only and undefined fields must never reach Firestore setDoc/updateDoc.
function stripLocalAndUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'localImageUri' || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

// CRUD operations
export const firestoreAddItem = async (householdId: string, item: Omit<ShoppingItem, 'id'> & { id: string }) => {
  const ref = doc(db, 'households', householdId, 'items', item.id);
  await setDoc(ref, stripLocalAndUndefined(item as unknown as Record<string, unknown>));
};

export const firestoreUpdateItem = async (
  householdId: string,
  itemId: string,
  data: Partial<ShoppingItem>
) => {
  const ref = doc(db, 'households', householdId, 'items', itemId);
  await updateDoc(ref, {
    ...stripLocalAndUndefined(data as unknown as Record<string, unknown>),
    updatedAt: Timestamp.now(),
  });
};

export const firestoreDeleteItem = async (householdId: string, itemId: string) => {
  const ref = doc(db, 'households', householdId, 'items', itemId);
  await deleteDoc(ref);
};

export const firestoreLogActivity = async (householdId: string, log: Omit<ActivityLog, 'id'> & { id: string }) => {
  const ref = doc(db, 'households', householdId, 'activity', log.id);
  await setDoc(ref, stripLocalAndUndefined(log as unknown as Record<string, unknown>));
};

export const firestoreUpsertRecurring = async (
  householdId: string,
  item: RecurringItem
) => {
  const ref = doc(db, 'households', householdId, 'recurringItems', item.id);
  await setDoc(ref, stripLocalAndUndefined(item as unknown as Record<string, unknown>), { merge: true });
};

export const firestoreDeleteRecurring = async (householdId: string, itemId: string) => {
  const ref = doc(db, 'households', householdId, 'recurringItems', itemId);
  await deleteDoc(ref);
};

// Household operations
export const firestoreCreateHousehold = async (household: Household, member: HouseholdMember) => {
  const batch = writeBatch(db);
  const hRef = doc(db, 'households', household.id);
  batch.set(hRef, household);
  const mRef = doc(db, 'households', household.id, 'members', member.userId);
  batch.set(mRef, member);
  if (household.inviteCode) {
    batch.set(inviteCodeDoc(household.inviteCode), { householdId: household.id });
  }
  await batch.commit();
};

/**
 * Publishes a home's invite code to the index so others can join with it.
 * Homes created before the index existed are backfilled this way by any member.
 */
export const firestorePublishInviteCode = async (householdId: string, inviteCode: string) => {
  await setDoc(inviteCodeDoc(inviteCode), { householdId });
};

export const firestoreGetHousehold = async (householdId: string): Promise<Household | null> => {
  const ref = doc(db, 'households', householdId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() } as Household;
};

export const firestoreJoinHousehold = async (householdId: string, member: HouseholdMember) => {
  const ref = doc(db, 'households', householdId, 'members', member.userId);
  await setDoc(ref, member);
};

export const firestoreLeaveHousehold = async (householdId: string, userId: string) => {
  const ref = doc(db, 'households', householdId, 'members', userId);
  await deleteDoc(ref);
};

export const firestoreIsHouseholdMember = async (
  householdId: string,
  userId: string
): Promise<boolean> => {
  const ref = doc(db, 'households', householdId, 'members', userId);
  const snap = await getDoc(ref);
  return snap.exists();
};

/** Server-only membership check. Throws on network failure — never invents "not a member". */
export const firestoreIsHouseholdMemberFromServer = async (
  householdId: string,
  userId: string
): Promise<boolean> => {
  const ref = doc(db, 'households', householdId, 'members', userId);
  const snap = await getDocFromServer(ref);
  return snap.exists();
};

export const firestoreUpdateHouseholdName = async (householdId: string, name: string) => {
  const ref = doc(db, 'households', householdId);
  await updateDoc(ref, { name });
};

/** Moves a temporary home's end date and re-arms the server's reminder / expired pushes. */
export const firestoreExtendHousehold = async (householdId: string, expiresAt: Timestamp) => {
  const ref = doc(db, 'households', householdId);
  await updateDoc(ref, { expiresAt, reminderSentAt: null, expiredNotifiedAt: null });
};

// Membership list on the user profile (home switcher)
export const firestoreAddUserHousehold = async (userId: string, householdId: string) => {
  const ref = doc(db, 'users', userId);
  await setDoc(ref, { householdIds: arrayUnion(householdId) }, { merge: true });
};

export const firestoreRemoveUserHousehold = async (userId: string, householdId: string) => {
  const ref = doc(db, 'users', userId);
  await setDoc(ref, { householdIds: arrayRemove(householdId) }, { merge: true });
};

// User profile
export const firestoreGetUser = async (userId: string) => {
  const ref = doc(db, 'users', userId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
};

const SERVER_READ_ATTEMPTS = 4;
const SERVER_READ_RETRY_DELAY_MS = 250;

/**
 * Read user doc from the server (not cache) with retries — mirrors native
 * `fetchUserSnapshotFromServer` with 4 attempts and backoff.
 *
 * Returns `null` if the document does not exist (valid server answer).
 * Throws only on exhausted retries.
 */
export const firestoreGetUserFromServer = async (
  userId: string,
): Promise<Record<string, unknown> | null> => {
  const ref = doc(db, 'users', userId);
  let lastError: unknown;
  for (let attempt = 0; attempt < SERVER_READ_ATTEMPTS; attempt++) {
    try {
      const snap = await getDocFromServer(ref);
      if (!snap.exists()) return null;
      return { id: snap.id, ...snap.data() };
    } catch (e) {
      lastError = e;
      if (attempt < SERVER_READ_ATTEMPTS - 1) {
        await new Promise((r) => setTimeout(r, SERVER_READ_RETRY_DELAY_MS * (attempt + 1)));
      }
    }
  }
  throw lastError;
};

export const firestoreSetUser = async (userId: string, data: Record<string, unknown>) => {
  const ref = doc(db, 'users', userId);
  await setDoc(ref, data, { merge: true });
};

export const firestoreDeleteUser = async (userId: string) => {
  await deleteDoc(doc(db, 'users', userId));
};

// Push notification token + preferences
export const firestoreAddFcmToken = async (userId: string, token: string) => {
  const ref = doc(db, 'users', userId);
  await setDoc(ref, { fcmTokens: arrayUnion(token) }, { merge: true });
};

export const firestoreRemoveFcmToken = async (userId: string, token: string) => {
  const ref = doc(db, 'users', userId);
  await updateDoc(ref, { fcmTokens: arrayRemove(token) });
};

export const firestoreUpdateNotificationPrefs = async (
  userId: string,
  prefs: Partial<NotificationPreferences>
) => {
  const ref = doc(db, 'users', userId);
  // Use dotted paths so toggling one key does not wipe the rest of the map
  // (Firestore merge replaces nested maps as a whole).
  const payload: Record<string, unknown> = {};
  (Object.keys(prefs) as (keyof NotificationPreferences)[]).forEach((key) => {
    payload[`notificationPreferences.${key}`] = prefs[key];
  });
  await updateDoc(ref, payload);
};

export const firestoreSetHouseholdMuted = async (
  userId: string,
  householdId: string,
  muted: boolean
) => {
  const ref = doc(db, 'users', userId);
  await setDoc(
    ref,
    { mutedHouseholdIds: muted ? arrayUnion(householdId) : arrayRemove(householdId) },
    { merge: true }
  );
};

export const firestoreSetUserLanguage = async (userId: string, language: string) => {
  const ref = doc(db, 'users', userId);
  await setDoc(ref, { language }, { merge: true });
};

export const firestoreGetMemberCount = async (householdId: string): Promise<number> => {
  const snap = await getDocs(membersCol(householdId));
  return snap.size;
};

async function deleteCollection(ref: CollectionReference): Promise<void> {
  const snap = await getDocs(ref);
  if (snap.empty) return;
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  if (snap.size >= 500) {
    await deleteCollection(ref);
  }
}

/**
 * Removes household document and all subcollections (items, members, activity, recurring).
 * Order matters under the membership rules: everything that needs membership goes
 * first, the user's own member doc goes last.
 */
export const firestoreDeleteHousehold = async (householdId: string): Promise<void> => {
  const hRef = doc(db, 'households', householdId);
  const snap = await getDoc(hRef);
  const inviteCode = snap.exists() ? (snap.data()?.inviteCode as string | undefined) : undefined;
  await deleteCollection(itemsCol(householdId));
  await deleteCollection(activityCol(householdId));
  await deleteCollection(recurringCol(householdId));
  // Clean Storage before deleting members so storage.rules membership checks still pass.
  await import('../services/itemImageService')
    .then((m) => m.deleteAllHouseholdItemImages(householdId))
    .catch(() => undefined);
  await deleteDoc(hRef);
  if (inviteCode) {
    await deleteDoc(inviteCodeDoc(inviteCode)).catch(() => undefined);
  }
  await deleteCollection(membersCol(householdId));
};

// Find household by invite code
export const firestoreFindByInviteCode = async (inviteCode: string): Promise<Household | null> => {
  const indexSnap = await getDoc(inviteCodeDoc(inviteCode));
  const householdId = indexSnap.exists()
    ? (indexSnap.data()?.householdId as string | undefined)
    : undefined;
  if (householdId) {
    const household = await firestoreGetHousehold(householdId);
    // A stale index entry (code rotated / home deleted) is not a match.
    if (household && household.inviteCode === inviteCode) return household;
    return null;
  }
  // Legacy lookup for homes whose code was never published to the index. The
  // membership rules deny this query, so it only helps until they are deployed.
  try {
    const q = query(householdsCol(), where('inviteCode', '==', inviteCode), limit(1));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const d = snap.docs[0];
    return { id: d.id, ...d.data() } as Household;
  } catch {
    return null;
  }
};
