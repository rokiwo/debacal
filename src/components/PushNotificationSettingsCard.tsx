import React, { useEffect, useMemo, useState } from 'react';
import { Bell, BellOff, ChevronDown, Copy, Check, Send, Server } from 'lucide-react';
import {
  CoupleMetadata,
  PartnerId,
  PartnerPushPrefs,
  PushNotificationConfig,
} from '../types/calendar';
import {
  CLOUDFLARE_WORKER_PUSH_RELAY_CODE,
  getAppDisplayName,
  getPushSupportStatus,
  normalizePushNotificationConfig,
  sendLocalTestNotification,
  subscribeDevicePush,
  unsubscribeDevicePush,
} from '../utils/pushNotification';

interface PushNotificationSettingsCardProps {
  activePartner: PartnerId;
  metadata: CoupleMetadata;
  onUpdatePushConfig: (next: PushNotificationConfig) => void;
}

export const PushNotificationSettingsCard: React.FC<PushNotificationSettingsCardProps> = ({
  activePartner,
  metadata,
  onUpdatePushConfig,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [showRelayBox, setShowRelayBox] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const config = useMemo(
    () => normalizePushNotificationConfig(metadata.pushNotificationConfig),
    [metadata.pushNotificationConfig]
  );
  const myPrefs = config[activePartner];
  const myProfile = metadata.partners[activePartner];
  const support = getPushSupportStatus();

  const [relayUrlDraft, setRelayUrlDraft] = useState(config.relayUrl || '');
  const [vapidDraft, setVapidDraft] = useState(config.vapidPublicKey || '');

  useEffect(() => {
    setRelayUrlDraft(config.relayUrl || '');
    setVapidDraft(config.vapidPublicKey || '');
  }, [config.relayUrl, config.vapidPublicKey]);

  const commitMyPrefs = (patch: Partial<PartnerPushPrefs>) => {
    const nowIso = new Date().toISOString();
    onUpdatePushConfig({
      ...config,
      [activePartner]: {
        ...myPrefs,
        ...patch,
        updatedAt: nowIso,
      },
      updatedAt: nowIso,
    });
  };

  const handleToggleMaster = async () => {
    setMsg(null);
    setBusy(true);
    try {
      if (myPrefs.enabled) {
        await unsubscribeDevicePush();
        commitMyPrefs({ enabled: false, subscription: null });
        setMsg({ type: 'ok', text: 'この端末のプッシュ通知をOFFにしました。' });
      } else {
        const sub = await subscribeDevicePush(config.vapidPublicKey || vapidDraft);
        commitMyPrefs({ enabled: true, subscription: sub });
        setMsg({
          type: 'ok',
          text: sub
            ? '✅ プッシュ通知をONにして端末登録を完了しました！'
            : '✅ 通知許可をONにしました！（テスト通知は今すぐ試せます。アプリ終了時の自動受信は下のリレーURL設定で有効になります）',
        });
      }
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : '通知の設定に失敗しました。',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTestNotification = async () => {
    setMsg(null);
    setBusy(true);
    try {
      await sendLocalTestNotification(
        `🔔 ${getAppDisplayName()} テスト通知`,
        `${myProfile.avatar} ${myProfile.name}さんのスマホへ正常に届きました✨`
      );
      setMsg({ type: 'ok', text: '✅ テスト通知を送信しました！通知バーをご確認ください。' });
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'テスト通知の送信に失敗しました。',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRelay = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const nowIso = new Date().toISOString();
      let sub = myPrefs.subscription || null;
      if (myPrefs.enabled && vapidDraft.trim()) {
        sub = await subscribeDevicePush(vapidDraft.trim());
      } else if (!vapidDraft.trim() && sub) {
        await unsubscribeDevicePush();
        sub = null;
      }
      onUpdatePushConfig({
        ...config,
        relayUrl: relayUrlDraft.trim(),
        vapidPublicKey: vapidDraft.trim(),
        [activePartner]: {
          ...myPrefs,
          subscription: sub,
          updatedAt: nowIso,
        },
        updatedAt: nowIso,
      });
      setMsg({ type: 'ok', text: '✅ 通知リレー設定を保存して2人に共有しました！' });
    } catch (err) {
      setMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'リレー設定の保存に失敗しました。',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyWorkerCode = async () => {
    try {
      await navigator.clipboard.writeText(CLOUDFLARE_WORKER_PUSH_RELAY_CODE);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setMsg({ type: 'err', text: 'コピーに失敗しました。' });
    }
  };

  return (
    <div className="bg-white rounded-3xl border-2 border-stone-200/90 shadow-xs overflow-hidden">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-3.5 flex items-center justify-between gap-2 text-left hover:bg-stone-50/70 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-xl pc-accent-soft flex items-center justify-center shrink-0">
            <Bell className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="font-black text-stone-800 text-xs sm:text-sm flex items-center gap-1.5">
              <span>🔔 プッシュ通知設定</span>
              <span
                className={`px-2 py-0.2 rounded-full text-[10px] font-black ${
                  myPrefs.enabled
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-stone-100 text-stone-500'
                }`}
              >
                {myPrefs.enabled ? 'ON' : 'OFF'}
              </span>
            </div>
            <p className="text-[10px] text-stone-400 font-bold truncate">
              {myProfile.avatar} {myProfile.name}の通知種類を個別に設定（Android / iPhone PWA対応）
            </p>
          </div>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-stone-400 shrink-0 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div className="px-4 pb-4 pt-1 space-y-3 border-t border-stone-100">
          {!support.supported && support.reason && (
            <div className="p-2.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold leading-relaxed">
              ⚠️ {support.reason}
            </div>
          )}

          {msg && (
            <div
              className={`p-2.5 rounded-2xl text-[11px] font-bold border ${
                msg.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {msg.text}
            </div>
          )}

          {/* 現在のブラウザ通知ステータス */}
          <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-stone-50 border border-stone-200/80 text-[10px] font-bold text-stone-500">
            <span>ブラウザ通知権限</span>
            <span
              className={
                support.permission === 'granted'
                  ? 'text-emerald-700 font-black'
                  : support.permission === 'denied'
                  ? 'text-rose-600 font-black'
                  : 'text-amber-700 font-black'
              }
            >
              {support.permission === 'granted'
                ? '✅ 許可済 (granted)'
                : support.permission === 'denied'
                ? '🚫 ブロック中 (denied)'
                : support.permission === 'default'
                ? '⚠️ 未許可 (default)'
                : '❌ 非対応'}
            </span>
          </div>

          {/* マスターON/OFF ＆ テスト通知 */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || !support.supported}
              onClick={handleToggleMaster}
              className={`flex-1 py-2.5 px-3 rounded-2xl font-black text-xs flex items-center justify-center gap-1.5 shadow-xs active:scale-95 transition-all disabled:opacity-50 ${
                myPrefs.enabled
                  ? 'bg-stone-100 text-stone-700 hover:bg-stone-200'
                  : 'pc-accent-grad text-white'
              }`}
            >
              {myPrefs.enabled ? (
                <>
                  <BellOff className="w-4 h-4" />
                  <span>通知をOFFにする</span>
                </>
              ) : (
                <>
                  <Bell className="w-4 h-4" />
                  <span>{myProfile.avatar} この端末で通知を受け取る</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={busy || !support.supported}
              onClick={handleTestNotification}
              className="py-2.5 px-3 rounded-2xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-black text-xs flex items-center gap-1 active:scale-95 transition-all disabled:opacity-50 shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>テスト通知</span>
            </button>
          </div>

          {/* 通知の種類ごとのON/OFF設定 */}
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] font-black text-stone-600">
              受け取る通知の種類（{myProfile.avatar} {myProfile.name}）
            </div>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-stone-50 border border-stone-200/80 cursor-pointer">
              <div>
                <div className="font-extrabold text-xs text-stone-800">
                  🛒 相手が買い物リストに追加したとき
                </div>
                <div className="text-[10px] text-stone-400 font-bold">
                  「牛乳(1個)を追加しました」などを即通知
                </div>
              </div>
              <input
                type="checkbox"
                checked={myPrefs.onShoppingAdded}
                onChange={(e) => commitMyPrefs({ onShoppingAdded: e.target.checked })}
                className="w-4 h-4 rounded accent-emerald-600 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-stone-50 border border-stone-200/80 cursor-pointer">
              <div>
                <div className="font-extrabold text-xs text-stone-800">
                  📅 相手が予定を追加・変更したとき
                </div>
                <div className="text-[10px] text-stone-400 font-bold">
                  ※ 自分限定（🔒）の秘密予定は通知されません
                </div>
              </div>
              <input
                type="checkbox"
                checked={myPrefs.onEventAddedOrUpdated}
                onChange={(e) => commitMyPrefs({ onEventAddedOrUpdated: e.target.checked })}
                className="w-4 h-4 rounded accent-emerald-600 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-stone-50 border border-stone-200/80 cursor-pointer">
              <div>
                <div className="font-extrabold text-xs text-stone-800">
                  🗓️ 相手がシフトを更新したとき
                </div>
                <div className="text-[10px] text-stone-400 font-bold">
                  シフト変更をすぐ確認したいときにON
                </div>
              </div>
              <input
                type="checkbox"
                checked={myPrefs.onShiftUpdated}
                onChange={(e) => commitMyPrefs({ onShiftUpdated: e.target.checked })}
                className="w-4 h-4 rounded accent-emerald-600 shrink-0"
              />
            </label>

            <div className="flex items-center justify-between gap-2 p-2.5 rounded-2xl bg-stone-50 border border-stone-200/80">
              <label className="flex items-center gap-2 flex-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={myPrefs.morningSummary}
                  onChange={(e) => commitMyPrefs({ morningSummary: e.target.checked })}
                  className="w-4 h-4 rounded accent-emerald-600 shrink-0"
                />
                <div>
                  <div className="font-extrabold text-xs text-stone-800">
                    🌅 毎朝まとめ通知
                  </div>
                  <div className="text-[10px] text-stone-400 font-bold">
                    今日の2人のシフト・予定・買い物を通知
                  </div>
                </div>
              </label>
              <input
                type="time"
                value={myPrefs.morningSummaryTime || '07:30'}
                onChange={(e) => commitMyPrefs({ morningSummaryTime: e.target.value })}
                className="px-2 py-1 rounded-xl border border-stone-200 bg-white text-xs font-extrabold text-stone-700"
              />
            </div>
          </div>

          {/* 裏方リレー（無料Cloudflare Workers）設定 */}
          <div className="pt-1 border-t border-stone-100">
            <button
              type="button"
              onClick={() => setShowRelayBox(!showRelayBox)}
              className="w-full flex items-center justify-between py-1.5 text-[11px] font-black text-stone-500 hover:text-stone-700"
            >
              <span className="flex items-center gap-1">
                <Server className="w-3.5 h-3.5" />
                <span>
                  裏方リレー設定（無料・相手スマホへ届く仕組み）
                  {config.relayUrl ? ' ✅設定済' : ' 未設定'}
                </span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${showRelayBox ? 'rotate-180' : ''}`}
              />
            </button>

            {showRelayBox && (
              <div className="mt-2 space-y-2 p-3 rounded-2xl bg-stone-50 border border-stone-200/80">
                <p className="text-[10px] text-stone-500 font-bold leading-relaxed">
                  Cloudflare Workers（無料枠）に1回だけリレーを置くと、アプリを閉じていても相手のスマホへ即プッシュ通知が届きます（設定は2人で自動共有されます）。
                </p>
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-stone-600">リレーURL</label>
                  <input
                    type="url"
                    value={relayUrlDraft}
                    onChange={(e) => setRelayUrlDraft(e.target.value)}
                    placeholder="https://debacal-push.xxxx.workers.dev"
                    className="w-full px-2.5 py-2 rounded-xl border border-stone-200 bg-white text-xs font-bold text-stone-800"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-stone-600">VAPID 公開鍵</label>
                  <input
                    type="text"
                    value={vapidDraft}
                    onChange={(e) => setVapidDraft(e.target.value)}
                    placeholder="BEl62iUYgUivxIkv69yViEuiBIa-Ib9..."
                    className="w-full px-2.5 py-2 rounded-xl border border-stone-200 bg-white text-xs font-bold text-stone-800"
                  />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveRelay}
                    className="flex-1 py-2 rounded-xl pc-accent-grad text-white font-black text-xs active:scale-95 transition-all"
                  >
                    リレー設定を保存
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyWorkerCode}
                    className="px-3 py-2 rounded-xl bg-white border border-stone-200 text-stone-700 font-black text-[11px] flex items-center gap-1 active:scale-95 transition-all"
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? 'コピー済' : 'Workerコード'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
