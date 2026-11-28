import React, { useMemo, useState } from 'react';
import {
  Heart,
  X,
  Settings,
  Sparkles,
  Calendar,
  Maximize2,
  CheckSquare,
  Square,
  ShoppingCart,
  Lock,
  Clock,
} from 'lucide-react';
import { CalendarDataStore, PartnerId, WelcomeImageConfig } from '../types/calendar';
import {
  DEFAULT_CATEGORIES,
  formatMinutesShort,
  getJapaneseHoliday,
  getShiftHolidayWorkMinutes,
  getShiftOvertimeMinutes,
  isEventVisibleToPartner,
  isShiftConsideredHoliday,
  resolveCategoryInfo,
} from '../utils/presets';
import { loadDedicatedWelcomePhoto } from '../utils/storage';

interface WelcomeImageModalProps {
  store: CalendarDataStore;
  config: WelcomeImageConfig;
  activePartner: PartnerId;
  isPreview?: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
  onUpdateConfig?: (newConfig: WelcomeImageConfig) => void;
  onToggleTaskComplete?: (eventId: string) => void;
}

export const WelcomeImageModal: React.FC<WelcomeImageModalProps> = ({
  store,
  config,
  activePartner,
  isPreview = false,
  onClose,
  onOpenSettings,
  onUpdateConfig,
  onToggleTaskComplete,
}) => {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dontShowToday, setDontShowToday] = useState(false);

  // 📸 複数のお気に入り写真リストを保持し、起動のたびにランダムで1枚を表示する
  const initialPhotos = useMemo(() => {
    if (config.photos && config.photos.length > 0) return config.photos.filter(Boolean);
    return config.dataUrl ? [config.dataUrl] : [];
  }, [config.dataUrl, config.photos]);

  const [photoPool, setPhotoPool] = useState<string[]>(initialPhotos);
  const [photoIndex, setPhotoIndex] = useState<number>(() =>
    initialPhotos.length > 1 ? Math.floor(Math.random() * initialPhotos.length) : 0
  );

  React.useEffect(() => {
    let cancelled = false;
    if (initialPhotos.length > 0) {
      setPhotoPool(initialPhotos);
      setPhotoIndex((prev) => (prev < initialPhotos.length ? prev : 0));
    } else {
      loadDedicatedWelcomePhoto().then((saved) => {
        if (cancelled || !saved) return;
        const loadedList =
          saved.photos && saved.photos.length > 0
            ? saved.photos.filter(Boolean)
            : saved.dataUrl
            ? [saved.dataUrl]
            : [];
        if (loadedList.length > 0) {
          setPhotoPool(loadedList);
          setPhotoIndex(
            loadedList.length > 1 ? Math.floor(Math.random() * loadedList.length) : 0
          );
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [initialPhotos]);

  const displayPhotoUrl = photoPool[photoIndex] || photoPool[0] || '';

  const handleShufflePhoto = () => {
    if (photoPool.length <= 1) return;
    let nextIdx = photoIndex;
    for (let i = 0; i < 6 && nextIdx === photoIndex; i++) {
      nextIdx = Math.floor(Math.random() * photoPool.length);
    }
    if (nextIdx === photoIndex) {
      nextIdx = (photoIndex + 1) % photoPool.length;
    }
    setPhotoIndex(nextIdx);
  };

  const today = new Date();
  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  const day = today.getDate();
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const dayOfWeekStr = ['日', '月', '火', '水', '木', '金', '土'][today.getDay()];
  const holidayName = getJapaneseHoliday(dateStr);

  const partnerA = store.metadata.partners.partnerA;
  const partnerB = store.metadata.partners.partnerB;

  const stampMap = new Map(store.stamps.map((s) => [s.id, s]));

  const shiftA = store.shifts[`${dateStr}_partnerA`];
  const shiftB = store.shifts[`${dateStr}_partnerB`];
  const activeShiftA = shiftA && !shiftA.deletedAt ? shiftA : undefined;
  const activeShiftB = shiftB && !shiftB.deletedAt ? shiftB : undefined;
  const stampA = activeShiftA ? stampMap.get(activeShiftA.stampId) : undefined;
  const stampB = activeShiftB ? stampMap.get(activeShiftB.stampId) : undefined;

  const isBothOff =
    isShiftConsideredHoliday(activeShiftA, stampA) &&
    isShiftConsideredHoliday(activeShiftB, stampB);

  const categories = store.categories && store.categories.length > 0 ? store.categories : DEFAULT_CATEGORIES;

  // 📅 今日の予定（タスク・買い物を除く通常予定、自分に見えるもののみ）
  const todayScheduleEvents = useMemo(() => {
    return Object.values(store.events || {})
      .filter((ev) => {
        if (!ev || ev.deletedAt || ev.isTask || ev.isShoppingItem) return false;
        if (!isEventVisibleToPartner(ev, activePartner)) return false;
        const end = ev.endDate && ev.endDate >= ev.date ? ev.endDate : ev.date;
        return ev.date <= dateStr && end >= dateStr;
      })
      .sort((a, b) => {
        if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
        return (a.startTime || '').localeCompare(b.startTime || '');
      });
  }, [activePartner, dateStr, store.events]);

  // 🔒 今日の自分の個人タスク（非共有：今日以前で未完了のものを含む）
  const todayPersonalTasks = useMemo(() => {
    return Object.values(store.events || {})
      .filter((ev) => {
        if (!ev || ev.deletedAt || !ev.isTask || ev.isShoppingItem || ev.isCompleted) return false;
        if (!isEventVisibleToPartner(ev, activePartner)) return false;
        return ev.date <= dateStr;
      })
      .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || ''));
  }, [activePartner, dateStr, store.events]);

  // 🛒 今日の買い物タスク（👫夫婦共有：今日以前で未完了のもの）
  const todayShoppingTasks = useMemo(() => {
    return Object.values(store.events || {})
      .filter((ev) => {
        if (!ev || ev.deletedAt || !ev.isShoppingItem || ev.isCompleted) return false;
        if (!isEventVisibleToPartner(ev, activePartner)) return false;
        return !ev.date || ev.date <= dateStr;
      })
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }, [activePartner, dateStr, store.events]);

  const handleClose = () => {
    if (!isPreview && dontShowToday && onUpdateConfig) {
      onUpdateConfig({
        ...config,
        lastShownDate: dateStr,
      });
    }
    onClose();
  };

  const renderShiftBadge = (
    partnerId: PartnerId,
    name: string,
    avatar: string,
    shift: typeof activeShiftA,
    stamp: typeof stampA,
    defaultColor: string
  ) => {
    const label = shift?.customLabel || stamp?.label || 'シフト未定';
    const sub = Boolean(shift?.subCustomLabel || shift?.subStampId);
    const isOwn = partnerId === activePartner;
    const ot = isOwn ? getShiftOvertimeMinutes(shift) : 0;
    const hw = isOwn ? getShiftHolidayWorkMinutes(shift) : 0;

    return (
      <div
        style={stamp ? { backgroundColor: stamp.color, color: stamp.textColor } : { backgroundColor: defaultColor }}
        className="flex-1 px-2.5 py-1.5 rounded-xl border border-stone-200/50 shadow-2xs text-left"
      >
        <div className="text-[10px] opacity-75 font-black flex items-center gap-1">
          <span>{avatar}</span>
          <span>{name}</span>
        </div>
        <div className="font-extrabold text-xs sm:text-sm flex items-center gap-1 mt-0.5 truncate">
          <span>{stamp?.icon || ''}</span>
          <span>{label}</span>
          {sub && <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-300 text-stone-900 font-black shadow-2xs">夜バ</span>}
          {hw > 0 && <span className="text-[10px] px-1 rounded bg-rose-500 text-white">休出{formatMinutesShort(hw)}</span>}
          {hw === 0 && ot > 0 && <span className="text-[10px] px-1 rounded bg-rose-500 text-white">+{formatMinutesShort(ot)}</span>}
        </div>
        {(shift?.startTime || stamp?.startTime) && (
          <div className="text-[10px] opacity-80 font-bold mt-0.5">
            {shift?.startTime || stamp?.startTime}〜{shift?.endTime || stamp?.endTime}
          </div>
        )}
      </div>
    );
  };

  // 全画面写真ビュー
  if (isFullscreen && displayPhotoUrl) {
    return (
      <div
        onClick={() => setIsFullscreen(false)}
        className="fixed inset-0 z-[80] bg-black/95 flex flex-col items-center justify-center p-2 cursor-pointer animate-fade-in"
      >
        <button
          type="button"
          onClick={() => setIsFullscreen(false)}
          className="absolute top-4 right-4 p-2 rounded-full bg-white/20 hover:bg-white/30 text-white z-10"
        >
          <X className="w-6 h-6" />
        </button>
        <img
          src={displayPhotoUrl}
          alt="お気に入り写真"
          className="max-h-[90vh] max-w-[95vw] object-contain rounded-2xl shadow-2xl"
        />
        <div className="absolute bottom-6 text-white/80 text-xs font-bold bg-black/50 px-3 py-1.5 rounded-full">
          画面タップで戻る
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[70] bg-stone-900/70 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border-2 border-pink-200/90 overflow-hidden flex flex-col max-h-[92vh] animate-pop"
      >
        {/* ヘッダー */}
        <div className="bg-gradient-to-r from-[#FFE5EC] via-[#FFF0F5] to-[#F3EAFF] px-4 py-3 border-b border-pink-200/80 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xl">🐻💕🐰</span>
            <div>
              <div className="text-xs font-black text-[#9E2A47] flex items-center gap-1">
                <span>ペアカレ</span>
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/80 text-rose-500 font-bold">
                  お気に入りフォト📸
                </span>
              </div>
              <div className="text-[11px] text-stone-600 font-bold">
                {config.message || '今日も一日お疲れ様💕'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {onOpenSettings && (
              <button
                type="button"
                onClick={() => {
                  onOpenSettings();
                }}
                className="p-1.5 rounded-full hover:bg-white/60 text-stone-600 transition-colors"
                title="写真や表示設定を変更"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-full hover:bg-white/60 text-stone-600 transition-colors"
              title="閉じる"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* スクロール可能なメイン領域（写真 ＋ 今日のシフト ＋ 今日の予定 ＋ 今日のやることリスト） */}
        <div className="flex-1 overflow-y-auto">
          {/* メイン写真エリア */}
          {displayPhotoUrl ? (
            <div className="relative bg-stone-100 h-44 sm:h-52 overflow-hidden flex items-center justify-center group">
              <img
                src={displayPhotoUrl}
                alt="起動時お気に入り写真"
                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-102 cursor-pointer"
                onClick={() => setIsFullscreen(true)}
              />
              {photoPool.length > 1 && (
                <button
                  type="button"
                  onClick={handleShufflePhoto}
                  className="absolute bottom-2 left-2 px-2.5 py-1 rounded-xl bg-black/60 hover:bg-black/80 text-white text-[11px] font-black flex items-center gap-1 backdrop-blur-xs shadow-md active:scale-95"
                  title="登録した写真から別の写真をランダム表示"
                >
                  <span>🎲</span>
                  <span>
                    別の写真 ({photoIndex + 1}/{photoPool.length})
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsFullscreen(true)}
                className="absolute bottom-2 right-2 px-2.5 py-1 rounded-xl bg-black/60 hover:bg-black/80 text-white text-[11px] font-black flex items-center gap-1 backdrop-blur-xs shadow-md"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>拡大</span>
              </button>
            </div>
          ) : (
            onOpenSettings && (
              <div className="px-4 py-2 bg-[#FFF9FB] border-b border-pink-100 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-stone-500 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-pink-400" />
                  <span>お気に入り写真を設定できます</span>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenSettings()}
                  className="px-2.5 py-1 rounded-lg bg-[#FFE5EC] hover:bg-[#FF8FAB] text-[#9E2A47] hover:text-white text-[10px] font-black transition-colors"
                >
                  写真を選ぶ📸
                </button>
              </div>
            )
          )}

          {/* 今日の日付 ＆ 2人のシフト ＆ 今日の予定 ＆ 今日のやることリスト */}
          <div className="p-3.5 space-y-3 bg-white">
            <div className="flex items-center justify-between gap-1 flex-wrap">
              <div className="flex items-center gap-1.5 font-black text-stone-800 text-sm">
                <Calendar className="w-4 h-4 text-[#FF8FAB]" />
                <span>
                  今日：{month}月{day}日({dayOfWeekStr})
                </span>
                {holidayName && <span className="text-xs text-rose-500 font-bold">（{holidayName}）</span>}
              </div>
              {isBothOff && (
                <span className="px-2 py-0.5 rounded-full bg-pink-100 text-pink-700 text-[11px] font-black">
                  💕 今日は2人ともお休み！
                </span>
              )}
            </div>

            <div className="flex items-stretch gap-2">
              {renderShiftBadge('partnerA', partnerA.name, partnerA.avatar, activeShiftA, stampA, '#E2F9FC')}
              {renderShiftBadge('partnerB', partnerB.name, partnerB.avatar, activeShiftB, stampB, '#F3EAFF')}
            </div>

            {/* 📅 今日の予定 */}
            <div className="rounded-2xl bg-[#FFFBF7] border border-stone-200/80 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-stone-800 flex items-center gap-1">
                  <span>📅 今日の予定</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">
                    {todayScheduleEvents.length}件
                  </span>
                </span>
              </div>
              {todayScheduleEvents.length === 0 ? (
                <div className="text-[11px] font-bold text-stone-400 py-0.5">
                  今日の予定はありません✨
                </div>
              ) : (
                <div className="space-y-1">
                  {todayScheduleEvents.map((ev) => {
                    const cat = resolveCategoryInfo(ev.categoryId, categories, store.metadata);
                    return (
                      <div
                        key={ev.id}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-xl bg-white border border-stone-200/70 text-xs"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: ev.color || cat.accentColor }}
                        />
                        <span className="text-[10px] font-extrabold text-stone-500 whitespace-nowrap shrink-0 flex items-center gap-0.5">
                          <Clock className="w-3 h-3 text-stone-400" />
                          {ev.isAllDay || !ev.startTime
                            ? '終日'
                            : `${ev.startTime}${ev.endTime ? `〜${ev.endTime}` : ''}`}
                        </span>
                        <span className="font-black text-stone-800 truncate flex-1">
                          {ev.title}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ✅ 今日のやることリスト（個人タスク ／ 夫婦共有買い物タスク） */}
            <div className="rounded-2xl bg-[#F8FAFC] border border-stone-200/80 p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-stone-800 flex items-center gap-1">
                  <span>✅ 今日のやることリスト</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-purple-100 text-purple-700 text-[10px] font-black">
                    残 {todayPersonalTasks.length + todayShoppingTasks.length}件
                  </span>
                </span>
                {onToggleTaskComplete && (todayPersonalTasks.length > 0 || todayShoppingTasks.length > 0) && (
                  <span className="text-[10px] font-bold text-stone-400">左の□タップで完了✓</span>
                )}
              </div>

              {todayPersonalTasks.length === 0 && todayShoppingTasks.length === 0 ? (
                <div className="text-[11px] font-bold text-stone-400 py-0.5">
                  今日の未完了タスク・買い物はありません🎉
                </div>
              ) : (
                <div className="space-y-2">
                  {/* 1. 自分の個人タスク（非共有） */}
                  {todayPersonalTasks.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-black text-purple-700 flex items-center gap-1">
                        <Lock className="w-3 h-3" />
                        <span>自分のタスク（非共有・{todayPersonalTasks.length}件）</span>
                      </div>
                      {todayPersonalTasks.map((t) => (
                        <div
                          key={t.id}
                          className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-xl bg-white border border-purple-200/70"
                        >
                          <button
                            type="button"
                            onClick={() => onToggleTaskComplete && onToggleTaskComplete(t.id)}
                            className="p-1 -m-1 rounded-lg hover:bg-purple-50 active:scale-90 transition-all shrink-0"
                            title="完了にする"
                            aria-label="完了にする"
                          >
                            <Square className="w-4 h-4 text-purple-500" />
                          </button>
                          <span className="font-extrabold text-xs text-stone-800 truncate flex-1">
                            {t.title}
                          </span>
                          {t.date < dateStr && (
                            <span className="text-[9px] font-black px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 shrink-0">
                              繰越
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 2. 買い物リストタスク（夫婦共有） */}
                  {todayShoppingTasks.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-black text-emerald-700 flex items-center gap-1">
                        <ShoppingCart className="w-3 h-3" />
                        <span>🛒 買い物タスク（👫夫婦共有・{todayShoppingTasks.length}件）</span>
                      </div>
                      {todayShoppingTasks.map((t) => {
                        const shopCatId =
                          t.shoppingCategory ||
                          (/牛乳|卵|たまご|パン|米|肉|魚|野菜|納豆|豆腐|チーズ|バター|お茶|水|醤油|味噌|七味|鰹節|チョコ|お菓子/.test(t.title)
                            ? 'food'
                            : /ペーパー|ティッシュ|洗剤|ブライト|柔軟剤|シャンプー|歯磨き|化粧水|ゴミ袋|ラップ|スポンジ|マスク/.test(t.title)
                            ? 'daily'
                            : 'other');
                        const shopCatBadge =
                          shopCatId === 'food'
                            ? { label: '🥦 食材', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
                            : shopCatId === 'daily'
                            ? { label: '🧻 日用品', cls: 'bg-sky-50 text-sky-700 border-sky-200' }
                            : { label: '🎁 ほしい物', cls: 'bg-purple-50 text-purple-700 border-purple-200' };
                        const shopCreator = store.metadata.partners[t.createdBy || 'partnerA'];
                        return (
                          <div
                            key={t.id}
                            className="w-full text-left flex items-start gap-2 px-2.5 py-2 rounded-xl bg-[#F4FBF8] border border-emerald-200/80"
                          >
                            <button
                              type="button"
                              onClick={() => onToggleTaskComplete && onToggleTaskComplete(t.id)}
                              className="mt-0.5 p-1 -m-1 rounded-lg hover:bg-emerald-100 active:scale-90 transition-all shrink-0"
                              title="買ったチェックを入れる"
                              aria-label="買ったチェックを入れる"
                            >
                              <Square className="w-4 h-4 text-emerald-500" />
                            </button>
                            <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                              {/* 1行目：商品名・種別 */}
                              <div className="w-full flex items-center gap-1.5 flex-wrap">
                                <span className="font-extrabold text-xs text-stone-800 break-words">
                                  🛒 {t.title}
                                </span>
                                <span className={`text-[9px] px-1.5 py-0.2 rounded-md font-bold border shrink-0 ${shopCatBadge.cls}`}>
                                  {shopCatBadge.label}
                                </span>
                              </div>
                              {/* 2行目：個数（未指定は1個） */}
                              <div className="w-full flex items-center">
                                <span className="text-[10px] font-extrabold text-emerald-800 bg-emerald-100/80 px-1.5 py-0.2 rounded">
                                  {t.memo?.trim() || '1個'}
                                </span>
                              </div>
                              {/* 3行目：買う日 */}
                              <div className="w-full text-[10px] font-bold text-stone-600 flex items-center gap-1">
                                {t.shoppingHasDate && t.date ? (
                                  <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-extrabold">
                                    📅 買う日：{Number(t.date.split('-')[1])}/{Number(t.date.split('-')[2])}
                                  </span>
                                ) : (
                                  <span className="text-stone-500">📅 買う日：指定なし</span>
                                )}
                              </div>
                              {/* 4行目：誰が登録したか */}
                              <div className="w-full text-[10px] font-bold text-stone-400 flex items-center gap-1">
                                <span>
                                  {shopCreator ? `${shopCreator.avatar} ${shopCreator.name} が登録` : '登録者：不明'}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* フッター操作ボタン（常時下部に固定） */}
        <div className="px-3.5 py-2.5 bg-white border-t border-stone-100 flex items-center justify-between gap-2 shrink-0">
          {!isPreview && (
            <label className="flex items-center gap-1.5 text-[11px] text-stone-500 font-bold cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dontShowToday}
                onChange={(e) => setDontShowToday(e.target.checked)}
                className="rounded border-stone-300 text-rose-500 focus:ring-rose-400 w-3.5 h-3.5"
              />
              <span>今日はもう表示しない</span>
            </label>
          )}

          <button
            type="button"
            onClick={handleClose}
            className="flex-1 py-2.5 px-4 rounded-2xl bg-gradient-to-r from-[#FF8FAB] to-[#B388EB] hover:from-[#FF758F] hover:to-[#9E6EE6] text-white font-black text-xs sm:text-sm shadow-md active:scale-95 transition-all flex items-center justify-center gap-1.5"
          >
            <Heart className="w-4 h-4 fill-white" />
            <span>カレンダーを開く</span>
          </button>
        </div>
      </div>
    </div>
  );
};
