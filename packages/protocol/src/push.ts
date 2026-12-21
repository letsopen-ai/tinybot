/** Web Push types shared by the Hub and the browser app. */

/** A push subscription exactly as the browser serializes it. */
export interface ApiPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Whether Web Push is available on this server for the signed-in device. */
export interface ApiPushConfig {
  /** False when the Hub has no master key to protect its VAPID private key. */
  available: boolean;
  /** VAPID public key for PushManager.subscribe; null when unavailable. */
  publicKey: string | null;
  /** Subscriptions for the signed-in device. */
  deviceSubscriptions: number;
  /** True when the browser endpoint passed to GET /api/push is stored for this device. */
  deviceSubscribed: boolean;
  /** Subscriptions for the owner across every signed-in device. */
  subscriptions: number;
  /** Whether routine and long-chat finish/failure notifications are on. */
  runNotifications?: boolean;
}

export interface ApiPushSubscriptionResult {
  subscribed: boolean;
  deviceSubscriptions: number;
  subscriptions: number;
}

export interface ApiPushTestResult {
  sent: number;
  failed: number;
}
