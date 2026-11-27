import { collection, query, where, orderBy, limit, getDocs } from 'firebase/firestore';
import { db, auth } from './firebase';
import { fetchWithCache, invalidateCache } from './firestoreCache';
import {
  ExerciseLibraryItem,
  MessageTemplate,
  NutritionTemplate,
  UserProfile,
  Workout,
  Feedback,
  NutritionPlan
} from '../types';
import { normalizeExerciseName } from './vaultExerciseHelper';

export const CACHE_KEYS = {
  EXERCISE_LIBRARY: 'catalog:exerciseLibrary',
  TEMPLATES: 'catalog:templates',
  NUTRITION_TEMPLATES: 'catalog:nutritionTemplates',
  MESSAGE_TEMPLATES: 'catalog:messageTemplates',
  FREQUENT_FOODS: 'catalog:frequentFoods',
  ADMIN_PROFILE: 'catalog:adminProfile',
  CLIENT_WORKOUTS: (uid: string) => `client:${uid}:workouts`,
  CLIENT_FEEDBACK: (uid: string) => `client:${uid}:feedback`,
  CLIENT_NUTRITION: (uid: string) => `client:${uid}:nutrition`,
};

function requireAuth(): boolean {
  return !!auth.currentUser;
}

export async function fetchExerciseLibrary(forceRefresh = false): Promise<ExerciseLibraryItem[]> {
  if (!requireAuth()) return [];
  return fetchWithCache(
    CACHE_KEYS.EXERCISE_LIBRARY,
    async () => {
      const [globalSnap, legacySnap] = await Promise.all([
        getDocs(query(collection(db, 'global_exercise_library'), orderBy('name', 'asc'))),
        getDocs(query(collection(db, 'exerciseLibrary'), orderBy('name', 'asc'))).catch(() => null),
      ]);

      const combinedMap = new Map<string, ExerciseLibraryItem>();
      if (legacySnap) {
        legacySnap.docs.forEach((d) => {
          const item = { id: d.id, ...d.data() } as ExerciseLibraryItem;
          const norm = normalizeExerciseName(item.name);
          if (norm) combinedMap.set(norm, item);
        });
      }
      globalSnap.docs.forEach((d) => {
        const item = { id: d.id, ...d.data() } as ExerciseLibraryItem;
        const norm = normalizeExerciseName(item.name);
        if (norm) combinedMap.set(norm, item);
      });

      return Array.from(combinedMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    },
    { forceRefresh }
  );
}

export async function fetchAllTemplates(forceRefresh = false): Promise<any[]> {
  if (!requireAuth()) return [];
  return fetchWithCache(
    CACHE_KEYS.TEMPLATES,
    async () => {
      const snap = await getDocs(query(collection(db, 'templates'), orderBy('createdAt', 'desc')));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    { forceRefresh }
  );
}

export async function fetchNutritionTemplates(forceRefresh = false): Promise<NutritionTemplate[]> {
  if (!requireAuth()) return [];
  return fetchWithCache(
    CACHE_KEYS.NUTRITION_TEMPLATES,
    async () => {
      const snap = await getDocs(query(collection(db, 'nutritionTemplates'), orderBy('name', 'asc')));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() } as NutritionTemplate));
    },
    { forceRefresh }
  );
}

export async function fetchMessageTemplates(forceRefresh = false): Promise<MessageTemplate[]> {
  if (!requireAuth()) return [];
  return fetchWithCache(
    CACHE_KEYS.MESSAGE_TEMPLATES,
    async () => {
      const snap = await getDocs(query(collection(db, 'messageTemplates'), orderBy('createdAt', 'desc')));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() } as MessageTemplate));
    },
    { forceRefresh }
  );
}

export async function fetchFrequentFoods(forceRefresh = false): Promise<{ id: string; name: string; notes: string }[]> {
  if (!requireAuth()) return [];
  return fetchWithCache(
    CACHE_KEYS.FREQUENT_FOODS,
    async () => {
      const snap = await getDocs(query(collection(db, 'frequentFoods'), orderBy('usageCount', 'desc'), limit(15)));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() } as any));
    },
    { forceRefresh }
  );
}

export async function fetchAdminProfile(forceRefresh = false): Promise<UserProfile | null> {
  if (!requireAuth()) return null;
  return fetchWithCache(
    CACHE_KEYS.ADMIN_PROFILE,
    async () => {
      const q = query(collection(db, 'users'), where('role', '==', 'admin'), limit(5));
      const snap = await getDocs(q);
      if (!snap.empty) {
        const adminDoc = snap.docs.find((d) => d.data().email?.toLowerCase() === 'fitwithnik79@gmail.com') || snap.docs[0];
        return { uid: adminDoc.id, ...adminDoc.data() } as UserProfile;
      }
      const q2 = query(
        collection(db, 'users'),
        where('email', 'in', ['fitwithnik79@gmail.com', 'FitWithNik79@gmail.com', 'FITWITHNIK79@gmail.com']),
        limit(1)
      );
      const snap2 = await getDocs(q2);
      if (!snap2.empty) {
        return { uid: snap2.docs[0].id, ...snap2.docs[0].data() } as UserProfile;
      }
      return null;
    },
    { ttlMs: 15 * 60 * 1000, forceRefresh }
  );
}

export async function fetchClientWorkouts(clientUid: string, forceRefresh = false): Promise<Workout[]> {
  if (!requireAuth() || !clientUid) return [];
  return fetchWithCache(
    CACHE_KEYS.CLIENT_WORKOUTS(clientUid),
    async () => {
      const snap = await getDocs(
        query(collection(db, 'workouts'), where('clientId', '==', clientUid))
      );
      return snap.docs
        .map((d) => ({ id: d.id, ...d.data() } as Workout))
        .sort((a, b) => {
          const dateA = a.scheduledDate?.toString() || '';
          const dateB = b.scheduledDate?.toString() || '';
          return dateB.localeCompare(dateA);
        });
    },
    { ttlMs: 60 * 1000, forceRefresh }
  );
}

export async function fetchClientFeedback(clientUid: string, forceRefresh = false): Promise<Feedback[]> {
  if (!requireAuth() || !clientUid) return [];
  return fetchWithCache(
    CACHE_KEYS.CLIENT_FEEDBACK(clientUid),
    async () => {
      const snap = await getDocs(
        query(collection(db, 'feedback'), where('clientId', '==', clientUid), orderBy('createdAt', 'desc'), limit(100))
      );
      return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Feedback));
    },
    { ttlMs: 60 * 1000, forceRefresh }
  );
}

export async function fetchClientActiveNutritionPlan(clientUid: string, forceRefresh = false): Promise<NutritionPlan | null> {
  if (!requireAuth() || !clientUid) return null;
  return fetchWithCache(
    CACHE_KEYS.CLIENT_NUTRITION(clientUid),
    async () => {
      const snap = await getDocs(
        query(collection(db, 'nutritionPlans'), where('clientId', '==', clientUid), where('isActive', '==', true), limit(1))
      );
      if (snap.empty) return null;
      return { id: snap.docs[0].id, ...snap.docs[0].data() } as NutritionPlan;
    },
    { ttlMs: 60 * 1000, forceRefresh }
  );
}

export function invalidateClientCaches(clientUid: string) {
  invalidateCache(`client:${clientUid}:`);
}
