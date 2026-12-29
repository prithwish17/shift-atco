import { supabase } from '@/integrations/supabase/client';

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;
const SAVE_SUBSCRIPTION_ENDPOINT = '/api/save-subscription';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    !!VAPID_PUBLIC_KEY
  );
}

export function isNotificationPermissionSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (!isNotificationPermissionSupported()) return 'unsupported';
  return Notification.permission;
}

/**
 * The key the server signs with. The one built into this bundle goes stale if
 * the server's is ever replaced, and pushes to a mismatched device are refused.
 */
async function serverKey(): Promise<string | null> {
  try {
    const response = await fetch('/api/functions/send-notification', { signal: AbortSignal.timeout(5000) });
    const { publicKey } = response.ok ? await response.json() : { publicKey: null };
    if (typeof publicKey === 'string' && publicKey) return publicKey;
  } catch { /* Offline or unavailable. */ }
  return null;
}

async function saveSubscriptionToBackend(subscription: PushSubscription, userId: string, accessToken: string) {
  const keys = subscription.toJSON().keys;

  if (!keys?.p256dh || !keys?.auth) {
    throw new Error('Missing push subscription keys');
  }

  const payload = {
    user_id: userId,
    endpoint: subscription.endpoint,
    keys: {
      p256dh: keys.p256dh,
      auth: keys.auth,
    },
  };

  const response = await fetch(SAVE_SUBSCRIPTION_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("Could not register this device. Please reconnect.");
  const { id } = await response.json();
  if (!id) throw new Error("Device registration was not confirmed.");
  return id as string;
}

export async function subscribeToPush(): Promise<string | null> {
  if (!isPushSupported()) {
    if (!VAPID_PUBLIC_KEY) throw new Error('Push notification configuration (VAPID key) is missing. Contact admin.');
    if (!('serviceWorker' in navigator)) throw new Error('Service workers are not supported on this browser.');
    if (!('PushManager' in window)) throw new Error('Push notifications are not supported on this browser.');
    return null;
  }
  if (getNotificationPermissionState() !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session?.user || !session.access_token) {
      throw new Error('You must be signed in to enable notifications on this device.');
    }

    if (import.meta.env.DEV) throw new Error("Use the deployed app to test push notifications.");
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Service worker is not ready. Reload the app.")), 10000)),
    ]);

    // Check if already subscribed
    let subscription = await registration.pushManager.getSubscription();
    const currentKey = await serverKey();
    const applicationServerKey = urlBase64ToUint8Array(currentKey ?? VAPID_PUBLIC_KEY!);
    const key = subscription?.options.applicationServerKey;
    // Only the server's own answer may retire a working subscription. The bundled
    // key can be the stale one.
    if (subscription && ((currentKey && key && new Uint8Array(key).join() !== applicationServerKey.join()) ||
      (subscription.expirationTime != null && subscription.expirationTime <= Date.now()))) {
      await unsubscribeFromPush();
      subscription = null;
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }

    return await saveSubscriptionToBackend(subscription, session.user.id, session.access_token);
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[Push] Subscription failed:', err);
    throw err instanceof Error ? err : new Error('Push subscription failed');
  }
}

export async function unsubscribeFromPush(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;

  try {
    const registration = await navigator.serviceWorker.getRegistration('/');
    if (!registration) return;

    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return;

    const { data: { user } } = await supabase.auth.getUser();

    // Unsubscribe from browser push
    await subscription.unsubscribe();

    // Remove from DB
    if (user) {
      await supabase
        .from('push_subscriptions' as any)
        .delete()
        .eq('user_id', user.id)
        .eq('endpoint', subscription.endpoint);
    }
  } catch (err) {
    if (import.meta.env.DEV) console.warn('[Push] Unsubscribe failed:', err);
  }
}
