import { auth } from './firebase';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function isQuotaExceededError(error: unknown): boolean {
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return msg.includes('quota exceeded') || msg.includes('resource-exhausted');
}

export function getReadableFirestoreError(error: unknown, fallback = 'Database request failed. Please try again.'): string {
  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();
  if (isQuotaExceededError(error)) {
    return 'Daily database read quota reached. Please try again later.';
  }
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return 'Access denied: you do not have permission to perform this action.';
  }
  if (lower.includes('offline') || lower.includes('network') || lower.includes('failed to get document')) {
    return 'Network unavailable. Showing cached data if available or retry when back online.';
  }
  if (lower.includes('not-found') || lower.includes('no document to update')) {
    return 'The requested record could not be found.';
  }
  return fallback;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errorMessage = error instanceof Error ? error.message : String(error);

  if (isQuotaExceededError(error) && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('firestore-quota-exceeded'));
  }

  // Gracefully handle browser sandbox/offline state and skip emitting console.error
  if (errorMessage.toLowerCase().includes('offline') || errorMessage.toLowerCase().includes('failed to get document')) {
    console.warn(`[Firestore Status Warning]: Operating in offline mode. Details: ${errorMessage} on path: ${path}`);
    return;
  }

  const errInfo: FirestoreErrorInfo = {
    error: errorMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));

  // Do not throw for list/get operations to prevent unhandled async rejections in effects
  if (operationType === OperationType.LIST || operationType === OperationType.GET) {
    return;
  }

  throw new Error(JSON.stringify(errInfo));
}
