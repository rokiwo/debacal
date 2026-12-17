import React, { useMemo, useState } from 'react';
import { Calendar, CheckSquare, Search, ShoppingCart, X } from 'lucide-react';
import { CalendarDataStore, PartnerId, ScheduleEvent } from '../types/calendar';
import { getLocalTodayStr, isEventVisibleToPartner } from '../utils/presets';
import { resolveShoppingDisplayMemoAndPlace } from '../utils/googleCalendar';
import { useSheetSwipeDismiss } from '../utils/useSheetSwipeDismiss';

interface SearchModalProps {
  store: CalendarDataStore;
  activePartner: PartnerId;
  onClose: () => void;
  onSelectEventDate: (dateStr: string) => void;
  onOpenTasks: (dateStr?: string) => void;
  onOpenShopping: () => void;
}

type SearchScope = 'all' | 'event' | 'task' | 'shopping';

function formatShortDate(dateStr?: string): string {
  if (!dateStr || !dateStr.includes('-')) return '日付指定なし';
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  const w = ['日', '月', '火', '水', '木', '金', '土'][dt.getDay()];
  return `${y}/${m}/${d}(${w})`;
}

export const SearchModal: React.FC<SearchModalProps> = ({
  store,
  activePartner,
  onClose,
  onSelectEventDate,
  onOpenTasks,
  onOpenShopping,
}) => {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('all');
  const swipe = useSheetSwipeDismiss(onClose);
  const todayStr = getLocalTodayStr();

  const visibleItems = useMemo(() => {
    return Object.values(store.events || {}).filter(
      (ev) => ev && !ev.deletedAt && isEventVisibleToPartner(ev, activePartner)
    );
  }, [activePartner, store.events]);

  const normalizedQuery = query.trim().toLowerCase();

  const matchedAll = useMemo(() => {
    const list = normalizedQuery
      ? visibleItems.filter((ev) => {
          const shopResolved = ev.isShoppingItem
            ? resolveShoppingDisplayMemoAndPlace(ev)
            : { displayMemo: ev.memo, displayPlace: undefined };
          const haystack = [
            ev.title || '',
            ev.memo || '',
            shopResolved.displayMemo || '',
            shopResolved.displayPlace || '',
            ev.date || '',
            ev.isShoppingItem ? '買い物 買う' : ev.isTask ? 'タスク' : '予定',
          ]
            .join(' ')
            .toLowerCase();
          return normalizedQuery
            .split(/\s+/)
            .filter(Boolean)
            .every((token) => haystack.includes(token));
        })
      : visibleItems.filter((ev) => {
          // キーワード未入力時は直近の予定・未完了タスク・未購入買い物を表示
          if (ev.isShoppingItem) return !ev.isCompleted;
          if (ev.isTask) return !ev.isCompleted;
          return (ev.endDate || ev.date || '') >= todayStr;
        });

    // 今日に近い予定や新しい順に見やすく並び替え
    return [...list].sort((a, b) => {
      const aDone = a.isCompleted ? 1 : 0;
      const bDone = b.isCompleted ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      if (normalizedQuery) {
        return (b.date || '').localeCompare(a.date || '');
      }
      return (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99');
    });
  }, [normalizedQuery, todayStr, visibleItems]);

  const counts = useMemo(() => {
    let event = 0;
    let task = 0;
    let shopping = 0;
    for (const ev of matchedAll) {
      if (ev.isShoppingItem) shopping++;
      else if (ev.isTask) task++;
      else event++;
    }
    return { all: matchedAll.length, event, task, shopping };
  }, [matchedAll]);

  const filteredResults = useMemo(() => {
    return matchedAll
      .filter((ev) => {
        if (scope === 'shopping') return Boolean(ev.isShoppingItem);
        if (scope === 'task') return Boolean(ev.isTask && !ev.isShoppingItem);
        if (scope === 'event') return !ev.isTask && !ev.isShoppingItem;
        return true;
      })
      .slice(0, 80);
  }, [matchedAll, scope]);

  const handleTapResult = (ev: ScheduleEvent) => {
    if (ev.isShoppingItem) {
      onOpenShopping();
      return;
    }
    if (ev.isTask) {
      onOpenTasks(ev.date);
      return;
    }
    if (ev.date) {
      onSelectEventDate(ev.date);
    } else {
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center pc-modal-backdrop p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={swipe.sheetStyle}
        className="w-full max-w-xl max-h-[90dvh] pc-modal-sheet rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden animate-sheet pb-[env(safe-area-inset-bottom)]"
      >
        <div
          onTouchStart={swipe.handleTouchStart}
          onTouchMove={swipe.handleTouchMove}
          onTouchEnd={swipe.handleTouchEnd}
          className="touch-none select-none"
        >
          <div className="pc-sheet-handle sm:hidden" />
          <div className="pc-modal-header px-4 py-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-full pc-accent-grad text-white flex items-center justify-center shadow-xs shrink-0">
                <Search className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-black text-stone-800 truncate">
                  🔍 予定・タスク・買い物を検索
                </h2>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 active:scale-95 transition-all shrink-0"
              aria-label="閉じる"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 検索入力欄 ＆ 種別フィルタ */}
        <div
          className="px-3.5 py-2.5 space-y-2 shrink-0"
          style={{
            backgroundColor: 'var(--pc-bg-subtle)',
            borderBottom: '1px solid var(--pc-border)',
          }}
        >
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="キーワードで検索（例：病院、牛乳、美容院、2026-11）"
              autoFocus
              className="w-full pl-9 pr-9 py-2.5 rounded-2xl bg-white border border-stone-200 text-xs sm:text-sm font-bold text-stone-800 focus:outline-none focus:border-stone-400 shadow-2xs"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 p-1 rounded-full bg-stone-100 text-stone-500 hover:bg-stone-200"
                aria-label="検索語をクリア"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'all', label: `すべて (${counts.all})` },
                { id: 'event', label: `📅 予定 (${counts.event})` },
                { id: 'task', label: `✅ タスク (${counts.task})` },
                { id: 'shopping', label: `🛒 買い物 (${counts.shopping})` },
              ] as { id: SearchScope; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setScope(tab.id)}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-black whitespace-nowrap transition-all shrink-0 ${
                  scope === tab.id
                    ? 'pc-accent-grad text-white shadow-xs'
                    : 'bg-white text-stone-600 border border-stone-200/90 hover:bg-stone-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* 検索結果リスト */}
        <div className="flex-1 overflow-y-auto p-3.5 space-y-2">
          {!normalizedQuery && (
            <div className="text-[10px] font-extrabold text-stone-400 px-1">
              これからの予定・未完了のタスク＆買い物（タップで移動）
            </div>
          )}

          {filteredResults.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <div className="text-2xl">🔎</div>
              <div className="text-xs font-extrabold text-stone-600">
                該当する予定・タスク・買い物が見つかりませんでした
              </div>
              <div className="text-[10px] font-bold text-stone-400">
                別のキーワードやタブでお試しください
              </div>
            </div>
          ) : (
            filteredResults.map((ev) => {
              const isShop = Boolean(ev.isShoppingItem);
              const isTask = Boolean(ev.isTask && !ev.isShoppingItem);
              const creator = store.metadata.partners[ev.createdBy || 'partnerA'];
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => handleTapResult(ev)}
                  className="w-full text-left p-3 rounded-2xl bg-white border border-stone-200/90 hover:border-stone-300 shadow-2xs active:scale-[0.99] transition-all flex items-start gap-2.5"
                >
                  <div
                    className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      isShop
                        ? 'bg-emerald-100 text-emerald-700'
                        : isTask
                        ? 'bg-purple-100 text-purple-700'
                        : 'pc-accent-soft'
                    }`}
                  >
                    {isShop ? (
                      <ShoppingCart className="w-3.5 h-3.5" />
                    ) : isTask ? (
                      <CheckSquare className="w-3.5 h-3.5" />
                    ) : (
                      <Calendar className="w-3.5 h-3.5" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`font-black text-xs sm:text-sm break-words ${
                          ev.isCompleted ? 'line-through text-stone-400' : 'text-stone-800'
                        }`}
                      >
                        {ev.title}
                      </span>
                      <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded-md bg-stone-100 text-stone-600 shrink-0">
                        {isShop ? '🛒 買い物' : isTask ? '✅ タスク' : '📅 予定'}
                      </span>
                      {ev.isCompleted && (
                        <span className="text-[9px] font-extrabold px-1.5 py-0.2 rounded-md bg-emerald-50 text-emerald-700 shrink-0">
                          完了済
                        </span>
                      )}
                    </div>

                    <div className="text-[10px] font-bold text-stone-500 flex items-center gap-2 flex-wrap">
                      <span>
                        {isShop
                          ? ev.shoppingHasDate && ev.date
                            ? `📅 買う日：${formatShortDate(ev.date)}`
                            : '📅 買う日：指定なし'
                          : `📅 ${formatShortDate(ev.date)}${ev.startTime ? ` ${ev.startTime}` : ''}`}
                      </span>
                      {creator && (
                        <span className="text-stone-400">
                          {creator.avatar} {creator.name}
                        </span>
                      )}
                    </div>

                    {(() => {
                      const shopResolved = isShop
                        ? resolveShoppingDisplayMemoAndPlace(ev)
                        : { displayMemo: ev.memo?.trim() || undefined, displayPlace: undefined };
                      if (!shopResolved.displayMemo && !shopResolved.displayPlace) return null;
                      return (
                        <div className="text-[10px] font-bold text-stone-400 truncate flex items-center gap-2">
                          {shopResolved.displayMemo && (
                            <span>
                              {isShop ? `🔢 ${shopResolved.displayMemo}` : `📝 ${shopResolved.displayMemo}`}
                            </span>
                          )}
                          {isShop && shopResolved.displayPlace && (
                            <span className="text-sky-600">📍 {shopResolved.displayPlace}</span>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </button>
              );
            })
          )}
          {(scope === 'all'
            ? counts.all
            : scope === 'event'
            ? counts.event
            : scope === 'task'
            ? counts.task
            : counts.shopping) > 80 && (
            <div className="text-center text-[11px] font-bold text-stone-400 py-2">
              ※ 上位80件のみ表示しています。キーワードを追加すると絞り込めます。
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
