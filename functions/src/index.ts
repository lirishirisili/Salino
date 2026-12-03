import { GoogleGenerativeAI, SchemaType } from "@google/generative-ai";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getMessaging, Message } from "firebase-admin/messaging";
import { getStorage } from "firebase-admin/storage";
import { defineSecret } from "firebase-functions/params";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import {
  onDocumentCreated,
  onDocumentUpdated,
} from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import {
  ITEM_ADDED_BATCH_WINDOW_MS,
  isHouseholdMuted,
  isPreferenceEnabled,
  joinItemNames,
  recurringItemsToRemind,
  type PreferenceKey,
} from "./notificationLogic";

initializeApp();

export {
  geocodePriceStores,
  ingestPricesCarrefour,
  ingestPricesHazihinam,
  ingestPricesRamilevy,
  ingestPricesRegional,
  ingestPricesShufersal,
  prices,
  pricesOps,
  pricesOpsHttp,
} from "./prices/functions";

const geminiApiKey = defineSecret("GEMINI_API_KEY");
const GEMINI_MODEL = "gemini-2.0-flash";

const VALID_CATEGORIES = [
  "DAIRY",
  "VEGETABLES",
  "FRUITS",
  "MEAT_FISH",
  "BAKERY",
  "CLEANING",
  "PANTRY",
  "SNACKS",
  "BEVERAGES",
  "PHARMACY",
  "OTHER",
] as const;

const AI_CATEGORIES = [...VALID_CATEGORIES, "UNKNOWN"] as const;

const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ITEM_NAME_LENGTH = 120;

function normalizeItemName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function cacheDocId(normalized: string): string {
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 31 + normalized.charCodeAt(i)) | 0;
  }
  return `n_${(hash >>> 0).toString(16)}`;
}

async function checkRateLimit(uid: string): Promise<void> {
  const db = getFirestore();
  const ref = db.collection("aiCategoryRateLimit").doc(uid);
  const now = Date.now();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    const windowStart = (data?.windowStart as Timestamp | undefined)?.toMillis() ?? 0;
    let count = (data?.count as number | undefined) ?? 0;

    if (now - windowStart > RATE_LIMIT_WINDOW_MS) {
      count = 0;
      tx.set(ref, {
        count: 1,
        windowStart: Timestamp.fromMillis(now),
      });
      return;
    }

    if (count >= RATE_LIMIT_MAX) {
      throw new HttpsError(
        "resource-exhausted",
        "Category AI rate limit exceeded. Try again later."
      );
    }

    tx.set(
      ref,
      {
        count: count + 1,
        windowStart: Timestamp.fromMillis(windowStart || now),
      },
      { merge: true }
    );
  });
}

async function readCache(normalized: string): Promise<string | null> {
  const db = getFirestore();
  const doc = await db.collection("categoryAiCache").doc(cacheDocId(normalized)).get();
  if (!doc.exists) return null;

  const data = doc.data();
  const category = data?.category as string | undefined;
  const cachedAt = (data?.cachedAt as Timestamp | undefined)?.toMillis() ?? 0;
  if (!category || Date.now() - cachedAt > CACHE_TTL_MS) return null;
  if (!VALID_CATEGORIES.includes(category as (typeof VALID_CATEGORIES)[number])) return null;
  return category;
}

async function writeCache(normalized: string, category: string): Promise<void> {
  const db = getFirestore();
  await db
    .collection("categoryAiCache")
    .doc(cacheDocId(normalized))
    .set({
      normalizedName: normalized,
      category,
      cachedAt: FieldValue.serverTimestamp(),
    });
}

async function classifyWithGemini(itemName: string, apiKey: string): Promise<string | null> {
  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: GEMINI_MODEL,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: {
        type: SchemaType.OBJECT,
        properties: {
          category: {
            type: SchemaType.STRING,
            format: "enum",
            enum: [...AI_CATEGORIES],
          },
          confidence: {
            type: SchemaType.STRING,
            format: "enum",
            enum: ["high", "low"],
          },
        },
        required: ["category", "confidence"],
      },
    },
  });

  const prompt = `You classify grocery shopping list item names for a supermarket shopping list.

Categories (use the exact token):
${VALID_CATEGORIES.join(", ")}

Rules:
- Input may be Hebrew, English, Arabic, Russian, French, or Spanish.
- The app already matched obvious items locally. You only see names that were NOT confidently matched.
- If you are not highly confident, return category UNKNOWN and confidence low. Never guess.
- Do not assign a category based on spelling similarity alone.
- Non-grocery items (clothing, electronics, etc.) → UNKNOWN.
- OTHER only when the item is clearly a generic grocery product and you are highly confident.
- Return JSON only.`;

  const result = await model.generateContent({
    contents: [{ role: "user", parts: [{ text: `${prompt}\n\nItem: "${itemName}"` }] }],
  });

  const text = result.response.text();
  if (!text) return null;

  let parsed: { category?: string; confidence?: string };
  try {
    parsed = JSON.parse(text) as { category?: string; confidence?: string };
  } catch {
    return null;
  }

  if (parsed.confidence !== "high") return null;
  if (parsed.category === "UNKNOWN") return null;
  if (!parsed.category || !VALID_CATEGORIES.includes(parsed.category as (typeof VALID_CATEGORIES)[number])) {
    return null;
  }

  return parsed.category;
}

export const classifyItemCategory = onCall(
  {
    secrets: [geminiApiKey],
    region: "europe-west1",
    maxInstances: 10,
  },
  async (request) => {
    if (!request.auth?.uid) {
      throw new HttpsError("unauthenticated", "Sign in required.");
    }

    const itemName = typeof request.data?.itemName === "string" ? request.data.itemName.trim() : "";
    if (itemName.length < 2) {
      throw new HttpsError("invalid-argument", "itemName must be at least 2 characters.");
    }
    if (itemName.length > MAX_ITEM_NAME_LENGTH) {
      throw new HttpsError("invalid-argument", "itemName is too long.");
    }

    const normalized = normalizeItemName(itemName);
    const uid = request.auth.uid;

    await checkRateLimit(uid);

    const cached = await readCache(normalized);
    if (cached) {
      return { category: cached };
    }

    const apiKey = geminiApiKey.value();
    if (!apiKey) {
      throw new HttpsError("failed-precondition", "Gemini API key is not configured.");
    }

    const category = await classifyWithGemini(itemName, apiKey);
    if (!category) {
      return { category: null };
    }

    await writeCache(normalized, category);
    return { category };
  }
);

// ---------------------------------------------------------------------------
// Push notifications
// ---------------------------------------------------------------------------

const NOTIFICATION_REGION = "europe-west1";
const NOTIFICATION_CHANNEL_ID = "shopping_updates";

type NotificationType =
  | "itemAdded"
  | "urgentItem"
  | "shoppingComplete"
  | "memberJoined"
  | "recurringDue"
  | "householdExpiringSoon"
  | "householdExpired";

/** Trip-home lifecycle notices: always sent, not behind the per-type opt-in toggles. */
const SYSTEM_NOTIFICATION_TYPES: ReadonlySet<NotificationType> = new Set([
  "householdExpiringSoon",
  "householdExpired",
]);

const SUPPORTED_LANGS = ["en", "he", "ar", "fr", "es", "ru", "am"] as const;

/** Localized app name, mirrors app.json branding per language. */
const APP_NAME: Record<string, string> = {
  en: "Haserli",
  he: "חסרלי",
  ar: "حصرلي",
  fr: "Haserli",
  es: "Haserli",
  ru: "Хасерли",
  am: "ሃሰርሊ",
};

/** Localized notification body templates. {{name}} and {{item}} are replaced. */
const NOTIFICATION_BODIES: Record<NotificationType, Record<string, string>> = {
  itemAdded: {
    en: "{{name}} added: {{item}}",
    he: "{{name}} הוסיף/ה: {{item}}",
    ar: "{{name}} أضاف: {{item}}",
    fr: "{{name}} a ajouté : {{item}}",
    es: "{{name}} añadió: {{item}}",
    ru: "{{name}} добавил(а): {{item}}",
    am: "{{name}} ጨመረ፦ {{item}}",
  },
  urgentItem: {
    en: "{{name}} added an urgent item: {{item}}",
    he: "{{name}} הוסיף/ה פריט דחוף: {{item}}",
    ar: "{{name}} أضاف عنصرًا عاجلاً: {{item}}",
    fr: "{{name}} a ajouté un article urgent : {{item}}",
    es: "{{name}} añadió un artículo urgente: {{item}}",
    ru: "{{name}} добавил(а) срочный товар: {{item}}",
    am: "{{name}} አስቸኳይ ንጥል ጨመረ፦ {{item}}",
  },
  shoppingComplete: {
    en: "{{name}} finished the shopping!",
    he: "{{name}} סיים/ה את הקניות!",
    ar: "{{name}} أنهى التسوق!",
    fr: "{{name}} a terminé les courses !",
    es: "¡{{name}} terminó las compras!",
    ru: "{{name}} завершил(а) покупки!",
    am: "{{name}} ግዢውን ጨረሰ!",
  },
  memberJoined: {
    en: "{{name}} joined the household",
    he: "{{name}} הצטרף/ה למשק הבית",
    ar: "{{name}} انضم إلى المنزل",
    fr: "{{name}} a rejoint le foyer",
    es: "{{name}} se unió al hogar",
    ru: "{{name}} присоединился(ась) к семье",
    am: "{{name}} ወደ ቤተሰቡ ተቀላቀለ",
  },
  recurringDue: {
    en: "Time to buy again: {{item}}",
    he: "הגיע הזמן לקנות שוב: {{item}}",
    ar: "حان وقت الشراء مجددًا: {{item}}",
    fr: "C'est le moment de racheter : {{item}}",
    es: "Toca volver a comprar: {{item}}",
    ru: "Пора снова купить: {{item}}",
    am: "እንደገና የሚገዛበት ጊዜ ደርሷል፦ {{item}}",
  },
  // {{name}} is the home's name for the two trip-home notices.
  householdExpiringSoon: {
    en: "\"{{name}}\" ends within 24 hours. The creator can extend it in the app.",
    he: "\"{{name}}\" מסתיים בעוד פחות מיממה. יוצר הבית יכול להאריך אותו באפליקציה.",
    ar: "\"{{name}}\" ينتهي خلال 24 ساعة. يمكن للمنشئ تمديده في التطبيق.",
    fr: "« {{name}} » se termine dans moins de 24 heures. Le créateur peut le prolonger dans l'app.",
    es: "\"{{name}}\" termina en menos de 24 horas. El creador puede extenderlo en la app.",
    ru: "«{{name}}» закончится в течение 24 часов. Создатель может продлить его в приложении.",
    am: "\"{{name}}\" በ24 ሰዓት ውስጥ ያበቃል። ፈጣሪው በመተግበሪያው ማራዘም ይችላል።",
  },
  householdExpired: {
    en: "\"{{name}}\" has ended. The list stays viewable for 30 days.",
    he: "\"{{name}}\" הסתיים. הרשימה תישאר לצפייה עוד 30 יום.",
    ar: "انتهى \"{{name}}\". تبقى القائمة متاحة للعرض لمدة 30 يومًا.",
    fr: "« {{name}} » est terminé. La liste reste consultable 30 jours.",
    es: "\"{{name}}\" ha terminado. La lista se puede ver durante 30 días.",
    ru: "«{{name}}» завершён. Список можно просматривать ещё 30 дней.",
    am: "\"{{name}}\" አብቅቷል። ዝርዝሩ ለ30 ቀናት ሊታይ ይችላል።",
  },
};

/** Several items added in one batch window. {{count}} and {{items}} are replaced. */
const ITEMS_ADDED_BODIES: Record<string, string> = {
  en: "{{name}} added {{count}} items: {{items}}",
  he: "{{name}} הוסיף/ה {{count}} פריטים: {{items}}",
  ar: "{{name}} أضاف {{count}} عناصر: {{items}}",
  fr: "{{name}} a ajouté {{count}} articles : {{items}}",
  es: "{{name}} añadió {{count}} artículos: {{items}}",
  ru: "{{name}} добавил(а) {{count}} товаров: {{items}}",
  am: "{{name}} {{count}} ንጥሎችን ጨመረ፦ {{items}}",
};

function normalizeLang(lang: unknown): string {
  if (typeof lang !== "string") return "en";
  const short = lang.trim().toLowerCase().split(/[-_]/)[0];
  return (SUPPORTED_LANGS as readonly string[]).includes(short) ? short : "en";
}

type PushParams = { name: string; item?: string; items?: string[] };

function buildBody(type: NotificationType, lang: string, params: PushParams): string {
  const items = params.items ?? [];
  if (type === "itemAdded" && items.length > 1) {
    const template = ITEMS_ADDED_BODIES[lang] ?? ITEMS_ADDED_BODIES.en;
    return template
      .replace("{{name}}", params.name)
      .replace("{{count}}", String(new Set(items.map((i) => i.trim())).size))
      .replace("{{items}}", joinItemNames(items, lang));
  }
  if (items.length > 0) {
    params = { ...params, item: joinItemNames(items, lang) };
  }
  const table = NOTIFICATION_BODIES[type];
  const template = table[lang] ?? table.en;
  return template
    .replace("{{name}}", params.name)
    .replace("{{item}}", params.item ?? "");
}

/**
 * Sends a localized push notification to every household member (except
 * `excludeUid`) who has enabled the given notification type. Invalid tokens are
 * pruned from the recipient's profile.
 */
async function sendToHouseholdMembers(
  householdId: string,
  excludeUid: string,
  type: NotificationType,
  params: PushParams
): Promise<void> {
  const db = getFirestore();

  const membersSnap = await db
    .collection("households")
    .doc(householdId)
    .collection("members")
    .get();

  const recipientIds = membersSnap.docs
    .map((d) => d.id)
    .filter((id) => id && id !== excludeUid);

  // Users in several homes (e.g. home + a trip) need to know which list changed.
  const householdName = await db
    .collection("households")
    .doc(householdId)
    .get()
    .then((snap) => (snap.data()?.name as string | undefined)?.trim() || "")
    .catch(() => "");
  const isSystemNotice = SYSTEM_NOTIFICATION_TYPES.has(type);

  if (recipientIds.length === 0) {
    console.info(`[push] ${type} household=${householdId}: no recipients (solo or empty)`);
    return;
  }

  const messages: Message[] = [];
  const tokenOwners: { uid: string; token: string }[] = [];
  let skippedNoToken = 0;
  let skippedPrefsOff = 0;

  await Promise.all(
    recipientIds.map(async (uid) => {
      const userSnap = await db.collection("users").doc(uid).get();
      if (!userSnap.exists) return;

      const data = userSnap.data() ?? {};
      const tokens: string[] = Array.isArray(data.fcmTokens)
        ? (data.fcmTokens as unknown[]).filter(
            (t): t is string => typeof t === "string" && t.length > 0
          )
        : [];
      if (tokens.length === 0) {
        skippedNoToken += 1;
        return;
      }

      // Unset preferences use the defaults (notificationLogic.DEFAULT_ON); trip-home
      // notices are always sent. A muted home sends nothing but those notices.
      if (
        !isSystemNotice &&
        (!isPreferenceEnabled(data.notificationPreferences, type as PreferenceKey) ||
          isHouseholdMuted(data.mutedHouseholdIds, householdId))
      ) {
        skippedPrefsOff += 1;
        return;
      }

      const lang = normalizeLang(data.language);
      const appName = APP_NAME[lang] ?? APP_NAME.en;
      const homeCount = Array.isArray(data.householdIds) ? data.householdIds.length : 1;
      const title =
        homeCount > 1 && householdName && !isSystemNotice
          ? `${appName} · ${householdName}`
          : appName;
      const body = buildBody(type, lang, params);

      for (const token of tokens) {
        messages.push({
          token,
          notification: { title, body },
          data: { type, householdId },
          android: {
            priority: type === "urgentItem" ? "high" : "normal",
            // Same tag replaces the previous "items added" notice for this home
            // instead of stacking one per batch.
            ...(type === "itemAdded" ? { collapseKey: `${householdId}:itemAdded` } : {}),
            notification: {
              channelId: NOTIFICATION_CHANNEL_ID,
              priority: type === "urgentItem" ? "high" : "default",
              ...(type === "itemAdded" ? { tag: `${householdId}:itemAdded` } : {}),
            },
          },
          apns: {
            headers: {
              "apns-priority": "10",
              ...(type === "itemAdded"
                ? { "apns-collapse-id": `${householdId}:itemAdded`.slice(0, 64) }
                : {}),
            },
            payload: {
              aps: {
                alert: { title, body },
                sound: "default",
                // Groups a home's notices together in Notification Center.
                "thread-id": householdId,
              },
            },
          },
        });
        tokenOwners.push({ uid, token });
      }
    })
  );

  if (messages.length === 0) {
    console.info(
      `[push] ${type} household=${householdId}: 0 messages ` +
        `(recipients=${recipientIds.length}, noToken=${skippedNoToken}, prefsOff=${skippedPrefsOff})`
    );
    return;
  }

  const response = await getMessaging().sendEach(messages);
  const failCount = response.responses.filter((r) => !r.success).length;
  console.info(
    `[push] ${type} household=${householdId}: sent=${response.successCount} failed=${failCount} ` +
      `(noToken=${skippedNoToken}, prefsOff=${skippedPrefsOff})`
  );

  const invalidByUser: Record<string, string[]> = {};
  response.responses.forEach((resp, idx) => {
    if (resp.success) return;
    console.warn(
      `[push] send fail uid=${tokenOwners[idx]?.uid} code=${resp.error?.code} msg=${resp.error?.message}`
    );
    const code = resp.error?.code;
    if (
      code === "messaging/invalid-registration-token" ||
      code === "messaging/registration-token-not-registered"
    ) {
      const owner = tokenOwners[idx];
      (invalidByUser[owner.uid] ??= []).push(owner.token);
    }
  });

  await Promise.all(
    Object.entries(invalidByUser).map(([uid, tokens]) =>
      db
        .collection("users")
        .doc(uid)
        .update({ fcmTokens: FieldValue.arrayRemove(...tokens) })
        .catch(() => undefined)
    )
  );
}

/** Resolves a member display name, falling back to the members collection. */
async function resolveMemberName(
  householdId: string,
  uid: string | undefined,
  fallbackName: string | undefined
): Promise<string> {
  if (fallbackName && fallbackName.trim().length > 0) return fallbackName;
  if (!uid) return "Someone";
  try {
    const memberSnap = await getFirestore()
      .collection("households")
      .doc(householdId)
      .collection("members")
      .doc(uid)
      .get();
    const name = memberSnap.data()?.displayName as string | undefined;
    if (name && name.trim().length > 0) return name;
  } catch {
    // ignore lookup failures
  }
  return "Someone";
}

/** A batch older than this was abandoned (its flusher crashed); start a new one. */
const STALE_BATCH_MS = ITEM_ADDED_BATCH_WINDOW_MS * 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Collects "item added" pushes from one person to one home into a single push.
 * The first add of a window creates `pushBatches/{home}_{user}` and becomes the
 * flusher: it waits out the window, then sends one notice with every name the
 * later adds appended. Server-only collection (rules deny clients).
 */
async function batchItemAdded(
  householdId: string,
  addedBy: string,
  name: string,
  itemName: string
): Promise<void> {
  const db = getFirestore();
  const batchRef = db.collection("pushBatches").doc(`${householdId}_${addedBy || "unknown"}`);

  const isFlusher = await db.runTransaction(async (tx) => {
    const snap = await tx.get(batchRef);
    const data = snap.data();
    const startedAt = (data?.startedAt as Timestamp | undefined)?.toMillis() ?? 0;
    if (snap.exists && Date.now() - startedAt < STALE_BATCH_MS) {
      const items = Array.isArray(data?.items) ? (data?.items as string[]) : [];
      tx.update(batchRef, { items: [...items, itemName] });
      return false;
    }
    tx.set(batchRef, { householdId, addedBy, items: [itemName], startedAt: Timestamp.now() });
    return true;
  });
  if (!isFlusher) return;

  await sleep(ITEM_ADDED_BATCH_WINDOW_MS);

  const items = await db.runTransaction(async (tx) => {
    const snap = await tx.get(batchRef);
    if (!snap.exists) return [] as string[];
    tx.delete(batchRef);
    const list = snap.data()?.items;
    return Array.isArray(list) ? (list as string[]) : [];
  });
  if (items.length === 0) return;

  await sendToHouseholdMembers(householdId, addedBy, "itemAdded", {
    name,
    item: items[0],
    items,
  });
}

export const onItemAdded = onDocumentCreated(
  {
    document: "households/{householdId}/items/{itemId}",
    region: NOTIFICATION_REGION,
    maxInstances: 10,
    // The batch flusher waits ITEM_ADDED_BATCH_WINDOW_MS before sending.
    timeoutSeconds: 120,
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const item = snap.data();
    if (!item) return;

    const householdId = event.params.householdId;
    const addedBy = (item.addedBy as string | undefined) ?? "";
    const name = await resolveMemberName(
      householdId,
      addedBy,
      item.addedByName as string | undefined
    );
    const itemName = (item.name as string | undefined) ?? "";

    // Urgent items go out at once; regular adds are batched.
    if (item.isUrgent === true) {
      await sendToHouseholdMembers(householdId, addedBy, "urgentItem", { name, item: itemName });
      return;
    }
    await batchItemAdded(householdId, addedBy, name, itemName);
  }
);

export const onItemUpdated = onDocumentUpdated(
  {
    document: "households/{householdId}/items/{itemId}",
    region: NOTIFICATION_REGION,
    maxInstances: 10,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    // Only react when an item transitions into BOUGHT.
    if (before.status === after.status) return;
    if (after.status !== "BOUGHT") return;

    const householdId = event.params.householdId;
    const db = getFirestore();

    const itemsSnap = await db
      .collection("households")
      .doc(householdId)
      .collection("items")
      .get();

    if (itemsSnap.empty) return;
    const allBought = itemsSnap.docs.every(
      (d) => (d.data().status as string | undefined) === "BOUGHT"
    );
    if (!allBought) return;

    const boughtBy = (after.boughtBy as string | undefined) ?? "";
    const name = await resolveMemberName(
      householdId,
      boughtBy,
      after.boughtByName as string | undefined
    );

    await sendToHouseholdMembers(householdId, boughtBy, "shoppingComplete", {
      name,
    });
  }
);

export const onMemberJoined = onDocumentCreated(
  {
    document: "households/{householdId}/members/{userId}",
    region: NOTIFICATION_REGION,
    maxInstances: 10,
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;

    const member = snap.data();
    if (!member) return;

    const householdId = event.params.householdId;
    const userId = event.params.userId;
    const name = (member.displayName as string | undefined) ?? "Someone";

    // When a household is created the owner is the only member, so there are no
    // other recipients and nothing is sent.
    await sendToHouseholdMembers(householdId, userId, "memberJoined", { name });
  }
);

/**
 * Daily: one push per home listing its recurring items that came due and are not
 * already on the list. Each item is reminded once per due date (`remindedForDueAt`).
 * Needs the collection-group index on `nextDueAt` (firestore.indexes.json).
 */
export const remindRecurringItemsDue = onSchedule(
  {
    schedule: "0 9 * * *",
    timeZone: "Asia/Jerusalem",
    region: NOTIFICATION_REGION,
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const dueSnap = await db
      .collectionGroup("recurringItems")
      .where("nextDueAt", "<=", Timestamp.now())
      .get();

    const byHousehold = new Map<string, FirebaseFirestore.QueryDocumentSnapshot[]>();
    for (const doc of dueSnap.docs) {
      const data = doc.data();
      if (data.enabled !== true) continue;
      const dueMs = (data.nextDueAt as Timestamp | undefined)?.toMillis();
      const remindedMs = (data.remindedForDueAt as Timestamp | undefined)?.toMillis();
      if (!dueMs || remindedMs === dueMs) continue;
      const householdId = doc.ref.parent.parent?.id;
      if (!householdId) continue;
      const list = byHousehold.get(householdId) ?? [];
      list.push(doc);
      byHousehold.set(householdId, list);
    }

    for (const [householdId, docs] of byHousehold) {
      try {
        const activeSnap = await db
          .collection("households")
          .doc(householdId)
          .collection("items")
          .where("status", "==", "ACTIVE")
          .get();
        const activeNames = activeSnap.docs.map((d) => String(d.data().name ?? ""));
        const names = recurringItemsToRemind(
          docs.map((d) => ({
            name: String(d.data().name ?? ""),
            normalizedName: d.data().normalizedName as string | undefined,
          })),
          activeNames
        );
        if (names.length > 0) {
          await sendToHouseholdMembers(householdId, "", "recurringDue", {
            name: "",
            item: names[0],
            items: names,
          });
        }
        const batch = db.batch();
        for (const d of docs) {
          batch.update(d.ref, { remindedForDueAt: d.data().nextDueAt });
        }
        await batch.commit();
      } catch (e) {
        console.warn(`[recurringDue] household=${householdId} failed`, e);
      }
    }
  }
);

// ---------------------------------------------------------------------------
// Temporary (trip) homes
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
/** Ended trip homes stay readable this long before being deleted (mirrors the app). */
const TEMP_HOME_GRACE_DAYS = 30;

/**
 * Removes a deleted home from each former member's profile, moving anyone who
 * had it active to another of their homes (or none → household setup).
 */
async function detachHouseholdFromUsers(householdId: string, memberIds: string[]): Promise<void> {
  const db = getFirestore();
  await Promise.all(
    memberIds.map((uid) =>
      db
        .runTransaction(async (tx) => {
          const ref = db.collection("users").doc(uid);
          const snap = await tx.get(ref);
          if (!snap.exists) return;
          const data = snap.data() ?? {};
          const remaining = (Array.isArray(data.householdIds) ? data.householdIds : []).filter(
            (id: unknown): id is string => typeof id === "string" && id !== householdId
          );
          const update: Record<string, unknown> = {
            householdIds: FieldValue.arrayRemove(householdId),
          };
          if (data.activeHouseholdId === householdId) {
            update.activeHouseholdId = remaining[0] ?? null;
          }
          tx.update(ref, update);
        })
        .catch((e) => console.warn(`[tempHomes] detach uid=${uid} household=${householdId} failed`, e))
    )
  );
}

/**
 * Hourly: reminds members a day before a trip home ends, tells them when it has
 * ended (the app then shows it read-only), and deletes it after the grace period.
 */
export const processTemporaryHouseholds = onSchedule(
  {
    schedule: "every 60 minutes",
    region: NOTIFICATION_REGION,
    timeoutSeconds: 300,
  },
  async () => {
    const db = getFirestore();
    const nowMs = Date.now();
    const snap = await db
      .collection("households")
      .where("expiresAt", "<=", Timestamp.fromMillis(nowMs + DAY_MS))
      .get();

    let reminded = 0;
    let ended = 0;
    let deleted = 0;

    for (const doc of snap.docs) {
      try {
        // Re-read inside a transaction: the owner may have extended the trip since
        // the query ran, and an extend clears the markers this job relies on.
        const action = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(doc.ref);
          const data = fresh.data();
          const expiresAt = data?.expiresAt as Timestamp | null | undefined;
          if (!data || !expiresAt || typeof expiresAt.toMillis !== "function") return null;
          const endMs = expiresAt.toMillis();
          const name = (data.name as string | undefined)?.trim() || "";
          if (endMs + TEMP_HOME_GRACE_DAYS * DAY_MS <= nowMs) {
            return { kind: "delete" as const, name };
          }
          if (endMs <= nowMs) {
            if (data.expiredNotifiedAt) return null;
            tx.update(doc.ref, { expiredNotifiedAt: FieldValue.serverTimestamp() });
            return { kind: "ended" as const, name };
          }
          if (endMs <= nowMs + DAY_MS && !data.reminderSentAt) {
            tx.update(doc.ref, { reminderSentAt: FieldValue.serverTimestamp() });
            return { kind: "remind" as const, name };
          }
          return null;
        });
        if (!action) continue;

        if (action.kind === "delete") {
          // Detach first: it is idempotent, so a crash before the delete is retried
          // next run, whereas a deleted home is never found again.
          const membersSnap = await doc.ref.collection("members").get();
          await detachHouseholdFromUsers(
            doc.id,
            membersSnap.docs.map((m) => m.id)
          );
          await getStorage()
            .bucket("salino-aaf86.firebasestorage.app")
            .deleteFiles({ prefix: `households/${doc.id}/items/` })
            .catch((e) => console.warn(`[tempHomes] storage cleanup household=${doc.id} failed`, e));
          await db.recursiveDelete(doc.ref);
          deleted += 1;
        } else if (action.kind === "ended") {
          await sendToHouseholdMembers(doc.id, "", "householdExpired", { name: action.name });
          ended += 1;
        } else {
          await sendToHouseholdMembers(doc.id, "", "householdExpiringSoon", { name: action.name });
          reminded += 1;
        }
      } catch (e) {
        console.error(`[tempHomes] household=${doc.id} failed`, e);
      }
    }

    console.info(
      `[tempHomes] scanned=${snap.size} reminded=${reminded} ended=${ended} deleted=${deleted}`
    );
  }
);
