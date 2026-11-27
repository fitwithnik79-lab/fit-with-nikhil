import { getMessaging, getToken, onMessage, isSupported } from 'firebase/messaging';
import { doc, updateDoc, arrayUnion, collection, addDoc, serverTimestamp } from 'firebase/firestore';
import app, { db } from './firebase';

export async function sendInAppNotification(clientId: string, title: string, message: string, type: 'message' | 'workout' | 'feedback' | 'general', relatedId?: string) {
  try {
    await addDoc(collection(db, 'notifications'), {
      clientId,
      title,
      message,
      type,
      relatedId: relatedId || null,
      isRead: false,
      createdAt: serverTimestamp()
    });
  } catch (error) {
    console.error('Error sending in-app notification:', error);
  }
}

export async function triggerPushNotification(userId: string, title: string, body: string, data?: any) {
  try {
    await fetch('/api/notifications/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, title, body, data })
    });
  } catch (error) {
    console.error('Failed to trigger push notification:', error);
  }
}

export async function requestNotificationPermission(userId: string) {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return null;
    const supported = await isSupported().catch(() => false);
    if (!supported) return null;

    const messaging = getMessaging(app);
    const permission = await Notification.requestPermission();

    if (permission === 'granted') {
      const token = await getToken(messaging, {
        vapidKey: 'BM6a-y_oF9Y_X7pWz8_Vz-5-3-X-X_X_X_X_X_X_X_X_X'
      });

      if (token) {
        const userRef = doc(db, 'users', userId);
        await updateDoc(userRef, {
          fcmTokens: arrayUnion(token)
        });
        return token;
      }
    }
  } catch (error) {
    console.warn('Notification token registration skipped or failed:', error);
  }
  return null;
}

export function onForegroundMessage(): () => void {
  let unsubscribe: (() => void) | null = null;
  let cancelled = false;

  if (typeof window !== 'undefined') {
    isSupported()
      .then((supported) => {
        if (!supported || cancelled) return;
        const messaging = getMessaging(app);
        unsubscribe = onMessage(messaging, (payload) => {
          if (payload.notification && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            new Notification(payload.notification.title || 'New Notification', {
              body: payload.notification.body,
            });
          }
        });
      })
      .catch(() => {});
  }

  return () => {
    cancelled = true;
    if (unsubscribe) unsubscribe();
  };
}
