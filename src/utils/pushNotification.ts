import {
  PartnerId,
  PartnerPushPrefs,
  PushNotificationConfig,
  StoredPushSubscription,
} from '../types/calendar';

export type PushNotificationKind = 'shopping' | 'event' | 'shift' | 'test';

export function createDefaultPartnerPushPrefs(): PartnerPushPrefs {
  return {
    enabled: false,
    onShoppingAdded: true,
    onEventAddedOrUpdated: true,
    onShiftUpdated: false,
    morningSummary: true,
    morningSummaryTime: '07:30',
    subscription: null,
  };
}

export function normalizePushNotificationConfig(
  raw?: Partial<PushNotificationConfig> | null
): PushNotificationConfig {
  const defA = createDefaultPartnerPushPrefs();
  const defB = createDefaultPartnerPushPrefs();
  return {
    relayUrl: raw?.relayUrl?.trim() || '',
    vapidPublicKey: raw?.vapidPublicKey?.trim() || '',
    partnerA: { ...defA, ...(raw?.partnerA || {}) },
    partnerB: { ...defB, ...(raw?.partnerB || {}) },
    updatedAt: raw?.updatedAt,
  };
}

export interface PushSupportInfo {
  supported: boolean;
  isIos: boolean;
  isStandalone: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}

export function getPushSupportStatus(): PushSupportInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return { supported: false, isIos: false, isStandalone: false, permission: 'unsupported' };
  }
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);

  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    return {
      supported: false,
      isIos,
      isStandalone,
      permission: 'unsupported',
      reason: isIos && !isStandalone
        ? 'iPhoneではSafariの「共有 → ホーム画面に追加」からデバカレを開くとプッシュ通知が使えます。'
        : 'このブラウザはプッシュ通知に対応していません。',
    };
  }

  if (isIos && !isStandalone) {
    return {
      supported: false,
      isIos: true,
      isStandalone: false,
      permission: Notification.permission,
      reason: 'iPhoneではホーム画面に追加した「デバカレ」アプリから開くと通知をONにできます。',
    };
  }

  return {
    supported: true,
    isIos,
    isStandalone,
    permission: Notification.permission,
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function ensureServiceWorkerReady(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration('./');
  if (existing) {
    return navigator.serviceWorker.ready;
  }
  await navigator.serviceWorker.register('./sw.js');
  return navigator.serviceWorker.ready;
}

export async function requestNotificationPermissionOnly(): Promise<NotificationPermission> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    throw new Error('このブラウザは通知に対応していません。');
  }
  return Notification.requestPermission();
}

export async function subscribeDevicePush(
  vapidPublicKey?: string
): Promise<StoredPushSubscription | null> {
  const perm = await requestNotificationPermissionOnly();
  if (perm !== 'granted') {
    throw new Error('通知が許可されませんでした。スマホのブラウザ／アプリ設定から通知を許可してください。');
  }

  const reg = await ensureServiceWorkerReady();
  const cleanKey = (vapidPublicKey || '').trim();
  if (!cleanKey || !('pushManager' in reg)) {
    // リレー/VAPID未設定でも、通知許可＋テスト通知までは端末単体で有効化可能
    return null;
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cleanKey) as unknown as BufferSource,
    });
  }
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return null;
  }
  return {
    endpoint: json.endpoint,
    keys: {
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
    },
    updatedAt: new Date().toISOString(),
  };
}

export async function unsubscribeDevicePush(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration('./');
  if (!reg || !('pushManager' in reg)) return;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await sub.unsubscribe().catch(() => {});
  }
}

/**
 * 端末単体で今すぐ通知が届くか確認できるテスト通知（Service Worker経由でAndroid/iPhone PWA両対応）
 */
export async function sendLocalTestNotification(
  title = '🔔 デバカレ テスト通知',
  body = 'プッシュ通知の表示は正常に動作しています✨'
): Promise<void> {
  const perm = await requestNotificationPermissionOnly();
  if (perm !== 'granted') {
    throw new Error('通知が許可されていません。端末の設定で通知を許可してください。');
  }
  const reg = await ensureServiceWorkerReady();
  await reg.showNotification(title, {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: 'debacal-test',
    data: { url: './' },
  });
}

/**
 * 買い物追加・予定追加・シフト更新時に、相手パートナーの通知設定（種類ON/OFF）を確認してリレーへ送信
 */
export async function notifyPartnerViaPush(params: {
  config?: PushNotificationConfig;
  senderPartner: PartnerId;
  kind: PushNotificationKind;
  title: string;
  body: string;
}): Promise<boolean> {
  const cfg = normalizePushNotificationConfig(params.config);
  if (!cfg.relayUrl) return false;

  const targetPartner: PartnerId = params.senderPartner === 'partnerA' ? 'partnerB' : 'partnerA';
  const targetPrefs = cfg[targetPartner];
  if (!targetPrefs?.enabled || !targetPrefs.subscription?.endpoint) {
    return false;
  }

  if (params.kind === 'shopping' && !targetPrefs.onShoppingAdded) return false;
  if (params.kind === 'event' && !targetPrefs.onEventAddedOrUpdated) return false;
  if (params.kind === 'shift' && !targetPrefs.onShiftUpdated) return false;

  try {
    const res = await fetch(cfg.relayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: targetPrefs.subscription,
        payload: {
          title: params.title,
          body: params.body,
          tag: `debacal-${params.kind}`,
          url: './',
        },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export const CLOUDFLARE_WORKER_PUSH_RELAY_CODE = `// Cloudflare Workers 無料枠用 DebaCal Web Push リレー
// 環境変数（Secrets）に以下3つを設定してください：
//   VAPID_PUBLIC_KEY  /  VAPID_PRIVATE_KEY  /  VAPID_SUBJECT (例: mailto:example@gmail.com)
// ※ npm パッケージ "@block65/webcrypto-web-push" を使う最小構成です
import { buildPushPayload } from '@block65/webcrypto-web-push';

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: cors });

    try {
      const { subscription, payload } = await request.json();
      const vapid = {
        subject: env.VAPID_SUBJECT || 'mailto:debacal@example.com',
        publicKey: env.VAPID_PUBLIC_KEY,
        privateKey: env.VAPID_PRIVATE_KEY,
      };
      const req = await buildPushPayload(
        { data: JSON.stringify(payload), options: { ttl: 3600 } },
        subscription,
        vapid
      );
      const pushRes = await fetch(subscription.endpoint, req);
      return new Response(JSON.stringify({ ok: pushRes.ok, status: pushRes.status }), {
        status: pushRes.ok ? 200 : 502,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: String(err) }), {
        status: 500,
        headers: { ...cors, 'Content-Type': 'application/json' },
      });
    }
  },
};
`;
