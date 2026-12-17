import React, { useState, useMemo } from 'react';
import {
  ChevronDown,
  CheckSquare,
  Square,
  Calendar as CalendarIcon,
  Plus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ListTodo,
  Lock,
  Pencil,
  ArrowRight,
  Check,
  X,
  RefreshCw,
  ShoppingCart,
} from 'lucide-react';
import { useSheetSwipeDismiss } from '../utils/useSheetSwipeDismiss';
import {
  CalendarCategoryItem,
  CoupleMetadata,
  PartnerId,
  ScheduleEvent,
  ShiftEntry,
  StampPreset,
} from '../types/calendar';
import { getJapaneseHoliday, isEventVisibleToPartner } from '../utils/presets';
import {
  resolveShoppingDisplayMemoAndPlace,
  splitShoppingTitleAndQuantity,
} from '../utils/googleCalendar';

interface TaskManagerModalProps {
  events: Record<string, ScheduleEvent>;
  shifts?: Record<string, ShiftEntry>;
  stamps?: StampPreset[];
  initialSelectedDate?: string;
  activePartner: PartnerId;
  metadata: CoupleMetadata;
  categories?: CalendarCategoryItem[];
  onClose: () => void;
  onSaveEvent: (ev: ScheduleEvent) => void;
  onSaveEvents?: (evs: ScheduleEvent[]) => void;
  onDeleteEvent: (id: string) => void;
  onToggleTaskComplete: (id: string) => void;
  onSyncGoogleTasks?: () => void;
  onOpenShoppingList?: () => void;
  isSyncing?: boolean;
}

type TabType = 'calendar' | 'list';
type ListFilterType = 'all' | 'pending' | 'selectedDate';
type TaskScopeFilter = 'all' | 'personal' | 'shopping';

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

function formatJapaneseDateWithDow(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  const dow = WEEKDAYS[dt.getDay()] || '';
  return `${m}月${d}日(${dow})`;
}

function getNextDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export const TaskManagerModal: React.FC<TaskManagerModalProps> = ({
  events,
  shifts = {},
  stamps = [],
  initialSelectedDate,
  activePartner,
  metadata,
  onClose,
  onSaveEvent,
  onSaveEvents,
  onDeleteEvent,
  onToggleTaskComplete,
  onSyncGoogleTasks,
  onOpenShoppingList,
  isSyncing = false,
}) => {
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const defaultDate = initialSelectedDate || todayStr;
  const [initY, initM] = defaultDate.split('-').map(Number);

  const [activeTab, setActiveTab] = useState<TabType>('calendar');
  const [listFilter, setListFilter] = useState<ListFilterType>('all');
  const [scopeFilter, setScopeFilter] = useState<TaskScopeFilter>('all');
  const [showCompleted, setShowCompleted] = useState(true);

  // カレンダー表示用の年月＆選択日
  const [calYear, setCalYear] = useState(initY || now.getFullYear());
  const [calMonth, setCalMonth] = useState(initM || now.getMonth() + 1);
  const [selectedTaskDate, setSelectedTaskDate] = useState<string>(defaultDate);
  const [dayCardMinimized, setDayCardMinimized] = useState(true);

  // 新規タスク入力フォーム（個人タスク／買い物タスク切替対応）
  const [newTaskIsShopping, setNewTaskIsShopping] = useState(false);
  const [newShoppingHasDate, setNewShoppingHasDate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTime, setNewTime] = useState('');
  const [newMemo, setNewMemo] = useState('');
  const [showDetailInputs, setShowDetailInputs] = useState(false);

  // 既存タスク編集ステート
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editMemo, setEditMemo] = useState('');
  const [editPlace, setEditPlace] = useState('');

  const partnerA = metadata.partners.partnerA;
  const partnerB = metadata.partners.partnerB;
  const myPartner = activePartner === 'partnerB' ? partnerB : partnerA;

  // スタンプ辞書
  const stampMap = useMemo(() => {
    return new Map(stamps.map((s) => [s.id, s]));
  }, [stamps]);

  // 指定日の自分のシフト情報を取得（事務所勤務・研内・日勤などが一目でわかる）
  const getMyShiftForDate = (dateStr: string) => {
    const key = `${dateStr}_${activePartner}`;
    const entry = shifts[key];
    if (!entry || entry.deletedAt) return null;
    const stamp = stampMap.get(entry.stampId);
    const label = entry.customLabel || stamp?.shortLabel || stamp?.label || '';
    if (!label) return null;
    return {
      entry,
      stamp,
      label,
      icon: stamp?.icon || '',
      bgColor: entry.customColor || stamp?.color || '#F3EAFF',
      textColor: stamp?.textColor || '#59318F',
      startTime: entry.startTime || stamp?.startTime || '',
      endTime: entry.endTime || stamp?.endTime || '',
    };
  };

  // 自分の個人タスク（非共有）＋ ふたりの買い物タスク（夫婦共有）を抽出
  const allTasks = useMemo(() => {
    return Object.values(events)
      .filter(
        (ev) =>
          ev &&
          ev.isTask &&
          !ev.deletedAt &&
          isEventVisibleToPartner(ev, activePartner)
      )
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          Number(Boolean(a.isCompleted)) - Number(Boolean(b.isCompleted)) ||
          Number(Boolean(a.isShoppingItem)) - Number(Boolean(b.isShoppingItem)) ||
          (a.startTime || '').localeCompare(b.startTime || '') ||
          (a.createdAt || '').localeCompare(b.createdAt || '')
      );
  }, [activePartner, events]);

  // フィルター適用後のタスク
  const filteredTasks = useMemo(() => {
    return allTasks.filter((t) => {
      if (!showCompleted && t.isCompleted) return false;
      if (scopeFilter === 'personal' && t.isShoppingItem) return false;
      if (scopeFilter === 'shopping' && !t.isShoppingItem) return false;
      return true;
    });
  }, [allTasks, scopeFilter, showCompleted]);

  // 選択中の日のタスク一覧
  const selectedDateTasks = useMemo(() => {
    return filteredTasks.filter((t) => t.date === selectedTaskDate);
  }, [filteredTasks, selectedTaskDate]);

  // 過去の未完了タスク（前の事務所勤務日などで残ったタスク）
  const overdueTasks = useMemo(() => {
    return allTasks.filter((t) => !t.isCompleted && t.date < todayStr);
  }, [allTasks, todayStr]);

  // カレンダーグリッドの日付生成
  const calendarCells = useMemo(() => {
    const firstDay = new Date(calYear, calMonth - 1, 1);
    const lastDay = new Date(calYear, calMonth, 0);
    const startDayOfWeek = firstDay.getDay();
    const totalDays = lastDay.getDate();

    const cells: {
      dateStr: string;
      dayNum: number;
      isCurrentMonth: boolean;
      isToday: boolean;
      holidayName: string | null;
      tasks: ScheduleEvent[];
      myShift: ReturnType<typeof getMyShiftForDate>;
    }[] = [];

    const prevMonthLastDay = new Date(calYear, calMonth - 1, 0).getDate();
    for (let i = startDayOfWeek - 1; i >= 0; i--) {
      const d = prevMonthLastDay - i;
      const m = calMonth === 1 ? 12 : calMonth - 1;
      const y = calMonth === 1 ? calYear - 1 : calYear;
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({
        dateStr,
        dayNum: d,
        isCurrentMonth: false,
        isToday: dateStr === todayStr,
        holidayName: getJapaneseHoliday(dateStr),
        tasks: filteredTasks.filter((t) => t.date === dateStr),
        myShift: getMyShiftForDate(dateStr),
      });
    }

    for (let d = 1; d <= totalDays; d++) {
      const dateStr = `${calYear}-${String(calMonth).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const dayTasks = filteredTasks.filter((t) => t.date === dateStr);
      cells.push({
        dateStr,
        dayNum: d,
        isCurrentMonth: true,
        isToday: dateStr === todayStr,
        holidayName: getJapaneseHoliday(dateStr),
        tasks: dayTasks,
        myShift: getMyShiftForDate(dateStr),
      });
    }

    const remaining = 7 - (cells.length % 7);
    if (remaining < 7) {
      for (let d = 1; d <= remaining; d++) {
        const m = calMonth === 12 ? 1 : calMonth + 1;
        const y = calMonth === 12 ? calYear + 1 : calYear;
        const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        cells.push({
          dateStr,
          dayNum: d,
          isCurrentMonth: false,
          isToday: dateStr === todayStr,
          holidayName: getJapaneseHoliday(dateStr),
          tasks: filteredTasks.filter((t) => t.date === dateStr),
          myShift: getMyShiftForDate(dateStr),
        });
      }
    }

    return cells;
  }, [calYear, calMonth, filteredTasks, shifts, stamps, activePartner, todayStr]);

  // 新規タスク保存（個人タスク＝自分のみ非共有 ／ 買い物タスク＝夫婦共有＆未クリア自動翌日移動）
  const handleCreateTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    const nowIso = new Date().toISOString();
    const isShop = newTaskIsShopping;
    const splitRes = isShop
      ? splitShoppingTitleAndQuantity(newTitle.trim())
      : { title: newTitle.trim(), quantity: undefined, place: undefined };
    const finalTitle = splitRes.title || newTitle.trim();
    const finalMemo = [splitRes.quantity, newMemo.trim()].filter(Boolean).join(' / ') || undefined;
    const targetDate = isShop && !newShoppingHasDate ? todayStr : selectedTaskDate;
    const taskEv: ScheduleEvent = {
      id: `${isShop ? 'shop' : 'task'}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      date: targetDate,
      title: finalTitle,
      categoryId: isShop ? 'shared' : activePartner,
      color: isShop ? '#10B981' : activePartner === 'partnerA' ? '#56CFE1' : '#B388EB',
      isAllDay: isShop ? true : !newTime,
      startTime: isShop ? undefined : newTime || undefined,
      memo: finalMemo,
      isTask: true,
      ...(isShop
        ? {
            isShoppingItem: true,
            ...(splitRes.place ? { shoppingPlace: splitRes.place } : {}),
            shoppingHasDate: newShoppingHasDate,
          }
        : {}),
      isCompleted: false,
      notifyTarget: isShop ? 'both' : activePartner,
      privateFor: isShop ? undefined : activePartner,
      reminderMinutes: isShop ? undefined : 30,
      createdBy: activePartner,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onSaveEvent(taskEv);
    setNewTitle('');
    setNewTime('');
    setNewMemo('');
    setNewShoppingHasDate(false);
    setDayCardMinimized(false);
  };

  // 個人タスク（非共有） ⇔ 買い物タスク（夫婦共有）のワンタップ切替
  const toggleTaskShoppingMode = (t: ScheduleEvent) => {
    const nowIso = new Date().toISOString();
    const nextIsShopping = !t.isShoppingItem;
    onSaveEvent({
      ...t,
      isShoppingItem: nextIsShopping,
      shoppingHasDate: nextIsShopping ? false : undefined,
      categoryId: nextIsShopping ? 'shared' : activePartner,
      color: nextIsShopping ? '#10B981' : activePartner === 'partnerA' ? '#56CFE1' : '#B388EB',
      notifyTarget: nextIsShopping ? 'both' : activePartner,
      privateFor: nextIsShopping ? undefined : activePartner,
      googleTaskSynced: false,
      googleTaskSyncedBy: undefined,
      updatedAt: nowIso,
    });
  };

  // タスク編集の開始
  const startEditTask = (t: ScheduleEvent) => {
    setEditingTaskId(t.id);
    setEditTitle(t.title);
    setEditDate(t.isShoppingItem && !t.shoppingHasDate ? '' : t.date);
    setEditTime(t.startTime || '');
    if (t.isShoppingItem) {
      const { displayMemo, displayPlace } = resolveShoppingDisplayMemoAndPlace(t);
      setEditMemo(displayMemo || '');
      setEditPlace(displayPlace || '');
    } else {
      setEditMemo(t.memo || '');
      setEditPlace('');
    }
  };

  // タスク編集の保存
  const saveEditTask = (t: ScheduleEvent) => {
    if (!editTitle.trim()) return;
    const nowIso = new Date().toISOString();
    const isShop = Boolean(t.isShoppingItem);
    const hasShopDate = Boolean(editDate.trim());
    onSaveEvent({
      ...t,
      title: editTitle.trim(),
      date: hasShopDate ? editDate.trim() : t.date,
      ...(isShop ? { shoppingHasDate: hasShopDate, shoppingPlace: editPlace.trim() || undefined } : {}),
      endDate: undefined,
      isAllDay: isShop ? true : !editTime,
      startTime: isShop ? undefined : editTime || undefined,
      endTime: undefined,
      memo: editMemo.trim() || undefined,
      privateFor: isShop ? undefined : activePartner,
      updatedAt: nowIso,
    });
    setEditingTaskId(null);
  };

  // タスクを別の日（翌日や選択日）へワンタップ繰越
  const moveTaskToDate = (t: ScheduleEvent, targetDate: string) => {
    const nowIso = new Date().toISOString();
    const isShop = Boolean(t.isShoppingItem);
    onSaveEvent({
      ...t,
      date: targetDate,
      ...(isShop ? { shoppingHasDate: true } : {}),
      endDate: undefined,
      privateFor: isShop ? undefined : activePartner,
      updatedAt: nowIso,
    });
  };

  // 過去の未完了タスクをすべて選択中の日（過去日の場合は今日）へ一括移動
  const moveAllOverdueToSelectedDate = () => {
    const carryTargetDate = selectedTaskDate >= todayStr ? selectedTaskDate : todayStr;
    const targets = overdueTasks.filter((t) => t.date !== carryTargetDate);
    if (targets.length === 0) return;
    const nowIso = new Date().toISOString();
    const updatedList: ScheduleEvent[] = targets.map((t) => ({
      ...t,
      date: carryTargetDate,
      ...(t.isShoppingItem ? { shoppingHasDate: true } : {}),
      endDate: undefined,
      privateFor: t.isShoppingItem ? undefined : activePartner,
      updatedAt: nowIso,
    }));
    if (onSaveEvents) {
      onSaveEvents(updatedList);
    } else {
      for (const updated of updatedList) {
        onSaveEvent(updated);
      }
    }
  };

  // 年月送り
  const handlePrevMonth = () => {
    if (calMonth === 1) {
      setCalYear((y) => y - 1);
      setCalMonth(12);
    } else {
      setCalMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (calMonth === 12) {
      setCalYear((y) => y + 1);
      setCalMonth(1);
    } else {
      setCalMonth((m) => m + 1);
    }
  };

  const selectedDateShift = getMyShiftForDate(selectedTaskDate);

  // 一覧タブ用の表示対象タスク
  const listViewTasks = useMemo(() => {
    return filteredTasks.filter((t) => {
      if (listFilter === 'pending') return !t.isCompleted;
      if (listFilter === 'selectedDate') return t.date === selectedTaskDate;
      return true;
    });
  }, [filteredTasks, listFilter, selectedTaskDate]);

  // 一覧タブ用に日付ごとにグループ化
  const groupedListTasks = useMemo(() => {
    const map = new Map<string, ScheduleEvent[]>();
    for (const t of listViewTasks) {
      const arr = map.get(t.date) || [];
      arr.push(t);
      map.set(t.date, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [listViewTasks]);

  const renderTaskRow = (t: ScheduleEvent, showDateBadge = false) => {
    const isEditing = editingTaskId === t.id;

    if (isEditing) {
      return (
        <div
          key={t.id}
          className="p-2.5 rounded-2xl bg-[#FFF9FB] border-2 border-[#FF8FAB] space-y-2 animate-pop"
        >
          <input
            type="text"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            placeholder="タスク名"
            className="w-full px-2.5 py-1.5 rounded-xl border border-stone-300 bg-white font-black text-xs text-stone-800 focus:border-[#FF8FAB] focus:outline-none"
            autoFocus
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="date"
              value={editDate}
              onChange={(e) => setEditDate(e.target.value)}
              className="px-2 py-1 rounded-lg border border-stone-200 bg-white font-bold text-[11px]"
            />
            {t.isShoppingItem && editDate && (
              <button
                type="button"
                onClick={() => setEditDate('')}
                className="px-2 py-1 rounded-lg bg-stone-100 text-stone-600 text-[10px] font-bold"
              >
                日付なし
              </button>
            )}
            {!t.isShoppingItem && (
              <input
                type="time"
                value={editTime}
                onChange={(e) => setEditTime(e.target.value)}
                className="px-2 py-1 rounded-lg border border-stone-200 bg-white font-bold text-[11px]"
              />
            )}
            <input
              type="text"
              value={editMemo}
              onChange={(e) => setEditMemo(e.target.value)}
              placeholder={t.isShoppingItem ? '個数・メモ（空欄OK）' : 'メモ（任意）'}
              className="flex-1 min-w-[110px] px-2 py-1 rounded-lg border border-stone-200 bg-white font-bold text-[11px]"
            />
            {t.isShoppingItem && (
              <input
                type="text"
                value={editPlace}
                onChange={(e) => setEditPlace(e.target.value)}
                placeholder="📍 場所（空欄OK）"
                className="flex-1 min-w-[110px] px-2 py-1 rounded-lg border border-stone-200 bg-white font-bold text-[11px]"
              />
            )}
            <div className="flex items-center gap-1 ml-auto">
              <button
                type="button"
                onClick={() => setEditingTaskId(null)}
                className="px-2.5 py-1 rounded-lg bg-stone-100 text-stone-600 text-[11px] font-black flex items-center gap-0.5"
              >
                <X className="w-3 h-3" />
                <span>取消</span>
              </button>
              <button
                type="button"
                onClick={() => saveEditTask(t)}
                className="px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#FF6B8B] to-[#9B5DE5] text-white text-[11px] font-black flex items-center gap-0.5 shadow-2xs"
              >
                <Check className="w-3 h-3" />
                <span>保存</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    const isShop = Boolean(t.isShoppingItem);

    return (
      <div
        key={t.id}
        className={`px-2.5 py-2 rounded-2xl border transition-all flex items-center justify-between gap-2 ${
          t.isCompleted
            ? 'bg-stone-50/90 border-stone-200 opacity-60'
            : isShop
            ? 'bg-[#F4FBF8] border-emerald-200 hover:border-emerald-400 shadow-2xs'
            : 'bg-white border-stone-200 hover:border-rose-300 shadow-2xs'
        }`}
      >
        <div className="flex items-start gap-2 flex-1 min-w-0">
          <button
            type="button"
            onClick={() => onToggleTaskComplete(t.id)}
            className="mt-0.5 p-1 -m-1 rounded-lg hover:bg-stone-100 active:scale-90 transition-all shrink-0"
            title={t.isCompleted ? '未完了に戻す' : '完了にする'}
            aria-label={t.isCompleted ? '未完了に戻す' : '完了にする'}
          >
            {t.isCompleted ? (
              <CheckSquare className="w-4 h-4 text-emerald-500" />
            ) : (
              <Square className={`w-4 h-4 ${isShop ? 'text-emerald-500' : 'text-rose-400'}`} />
            )}
          </button>
          <div className="min-w-0 flex-1">
            {isShop ? (() => {
              const shopCreator = metadata.partners[t.createdBy || 'partnerA'];
              return (
                <div className="flex flex-col gap-0.5 min-w-0 w-full">
                  {/* 1行目：商品名 */}
                  <div className="w-full flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`font-black text-xs sm:text-sm leading-snug break-words ${
                        t.isCompleted ? 'line-through text-stone-400' : 'text-stone-800'
                      }`}
                    >
                      🛒 {t.title}
                    </span>
                  </div>
                  {/* 2行目：個数 ＆ 場所（記載がある場合のみ表示・未記載なら空欄） */}
                  {(() => {
                    const { displayMemo, displayPlace } = resolveShoppingDisplayMemoAndPlace(t);
                    if (!displayMemo && !displayPlace) return null;
                    return (
                      <div className="w-full flex items-center gap-1 flex-wrap">
                        {displayMemo && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-md bg-emerald-100/80 text-emerald-900 font-extrabold">
                            🔢 {displayMemo}
                          </span>
                        )}
                        {displayPlace && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-md bg-sky-100/80 text-sky-900 font-extrabold">
                            📍 {displayPlace}
                          </span>
                        )}
                      </div>
                    );
                  })()}
                  {/* 3行目：買う日 */}
                  <div className="w-full text-[10px] font-bold text-stone-600 flex items-center gap-1.5">
                    {t.shoppingHasDate && t.date ? (
                      <span className="text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded font-extrabold">
                        📅 買う日：{formatJapaneseDateWithDow(t.date)}
                      </span>
                    ) : (
                      <span className="text-stone-500">📅 買う日：指定なし</span>
                    )}
                  </div>
                  {/* 4行目：誰が登録したか */}
                  <div className="w-full text-[10px] font-bold text-stone-400 flex items-center gap-1.5">
                    <span>
                      {shopCreator ? `${shopCreator.avatar} ${shopCreator.name} が登録` : '登録者：不明'}
                    </span>
                  </div>
                </div>
              );
            })() : (
              <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`font-black text-xs sm:text-sm leading-snug break-words ${
                      t.isCompleted ? 'line-through text-stone-400' : 'text-stone-800'
                    }`}
                  >
                    {t.title}
                  </span>
                  <span className="text-[9px] px-1.5 py-0.2 rounded-full bg-purple-50 text-purple-700 font-extrabold shrink-0">
                    🔒 自分のみ
                  </span>
                </div>
                {(showDateBadge || t.startTime || t.memo || t.googleTaskSynced || t.googleTaskId) && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] font-bold text-stone-500">
                    {showDateBadge && (
                      <span className="text-rose-600 bg-rose-50 px-1.5 py-0.2 rounded font-extrabold">
                        {formatJapaneseDateWithDow(t.date)}
                      </span>
                    )}
                    {t.startTime && (
                      <span className="text-purple-700 bg-purple-50 px-1.5 py-0.2 rounded font-extrabold">
                        ⏰ {t.startTime}
                      </span>
                    )}
                    {(t.googleTaskSynced || t.googleTaskId) && (
                      <span className="bg-emerald-50 text-emerald-700 px-1.5 py-0.2 rounded font-extrabold">
                        ✓ Googleタスク
                      </span>
                    )}
                    {t.memo && <span className="text-stone-500 truncate">📝 {t.memo}</span>}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* 操作ボタン（個人⇔買い物切替・翌日へ繰越・編集・削除） */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => toggleTaskShoppingMode(t)}
            className={`p-1.5 rounded-lg text-[10px] font-black transition-colors ${
              isShop
                ? 'text-emerald-700 bg-emerald-100/70 hover:bg-emerald-200/70'
                : 'text-stone-400 hover:text-emerald-700 hover:bg-emerald-50'
            }`}
            title={isShop ? '自分専用の個人タスクへ変更' : '夫婦共有の買い物タスクへ変更'}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
          </button>
          {!t.isCompleted && (
            <button
              type="button"
              onClick={() => moveTaskToDate(t, getNextDateStr(t.date))}
              className="px-1.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[10px] font-black flex items-center gap-0.5 whitespace-nowrap"
              title="翌日に繰り越す"
            >
              <ArrowRight className="w-3 h-3" />
              <span>翌日へ</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => startEditTask(t)}
            className="p-1.5 rounded-lg text-stone-400 hover:text-purple-600 hover:bg-purple-50"
            title="タスクを編集・日付移動"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteEvent(t.id)}
            className="p-1.5 rounded-lg text-stone-400 hover:text-rose-500 hover:bg-rose-50"
            title="タスクを削除"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const swipe = useSheetSwipeDismiss(onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center pc-modal-backdrop p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={swipe.sheetStyle}
        className="w-full max-w-2xl max-h-[92dvh] pc-modal-sheet rounded-t-[28px] sm:rounded-[28px] flex flex-col overflow-hidden animate-sheet pb-[env(safe-area-inset-bottom)]"
      >
        <div
          onTouchStart={swipe.handleTouchStart}
          onTouchMove={swipe.handleTouchMove}
          onTouchEnd={swipe.handleTouchEnd}
          className="touch-none select-none shrink-0"
        >
        <div className="pc-sheet-handle sm:hidden" />
        {/* ヘッダー */}
        <div className="pc-modal-header px-3.5 py-2.5 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <div className="w-7 h-7 rounded-full pc-accent-grad flex items-center justify-center text-white shadow-xs shrink-0">
              <CheckSquare className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-xs sm:text-base font-black text-stone-800 flex items-center gap-1 min-w-0">
              <span className="truncate">{myPartner.avatar}{myPartner.name}のタスク</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded-full pc-accent-soft font-extrabold whitespace-nowrap shrink-0">
                残 {allTasks.filter((t) => !t.isCompleted).length}件
              </span>
            </h2>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onSyncGoogleTasks && (
              <button
                type="button"
                onClick={onSyncGoogleTasks}
                disabled={isSyncing}
                className="p-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 font-black flex items-center justify-center shrink-0 active:scale-95 disabled:opacity-60 transition-all"
                title="Googleタスクと双方向同期"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setActiveTab('calendar');
                setDayCardMinimized(false);
                setTimeout(() => {
                  const inputEl = document.getElementById('quick-task-title-input');
                  if (inputEl) inputEl.focus();
                }, 50);
              }}
              className="px-2.5 py-1.5 rounded-xl pc-accent-grad text-white text-xs font-black flex items-center gap-0.5 whitespace-nowrap shadow-sm hover:opacity-95 active:scale-95 transition-all"
            >
              <Plus className="w-3.5 h-3.5 stroke-[2.75] shrink-0" />
              <span>タスク追加</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-black flex items-center justify-center shrink-0 active:scale-95"
              title="最小化・閉じる"
            >
              <ChevronDown className="w-5 h-5 stroke-[2.75]" />
            </button>
          </div>
        </div>
        </div>

        {/* タブ切り替えバー（カレンダー / タスク一覧 の2タブで見やすくスッキリ） */}
        <div
          className="px-2.5 py-1.5 flex items-center justify-between gap-1.5"
          style={{
            backgroundColor: 'var(--pc-bg-subtle)',
            borderBottom: '1px solid var(--pc-border)',
          }}
        >
          <div className="flex items-center gap-1 bg-white p-0.5 rounded-xl border border-stone-200 shadow-2xs min-w-0">
            <button
              type="button"
              onClick={() => setActiveTab('calendar')}
              className={`px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-black flex items-center gap-1 whitespace-nowrap transition-all ${
                activeTab === 'calendar'
                  ? 'pc-accent-grad text-white shadow-xs'
                  : 'text-stone-600 hover:bg-stone-50'
              }`}
            >
              <CalendarIcon className="w-3.5 h-3.5 shrink-0" />
              <span>カレンダー</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('list')}
              className={`px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-black flex items-center gap-1 whitespace-nowrap transition-all ${
                activeTab === 'list'
                  ? 'pc-accent-grad text-white shadow-xs'
                  : 'text-stone-600 hover:bg-stone-50'
              }`}
            >
              <ListTodo className="w-3.5 h-3.5 shrink-0" />
              <span>一覧 ({allTasks.filter((t) => !t.isCompleted).length})</span>
            </button>
          </div>

          <label className="flex items-center gap-1 text-[11px] font-extrabold text-stone-600 cursor-pointer whitespace-nowrap shrink-0">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(e) => setShowCompleted(e.target.checked)}
              className="w-3.5 h-3.5 rounded text-rose-500 focus:ring-rose-400"
            />
            <span>完了済も表示</span>
          </label>
        </div>

        {/* 🔒個人タスク（非共有） ／ 🛒買い物タスク（夫婦共有） 種別絞り込みバー */}
        <div className="bg-white px-2.5 py-1.5 border-b border-stone-200/80 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setScopeFilter('all')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black whitespace-nowrap transition-all ${
              scopeFilter === 'all'
                ? 'bg-stone-800 text-white'
                : 'bg-stone-100 text-stone-600 hover:bg-stone-200/70'
            }`}
          >
            すべて ({allTasks.filter((t) => !t.isCompleted).length})
          </button>
          <button
            type="button"
            onClick={() => setScopeFilter('personal')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black whitespace-nowrap flex items-center gap-1 transition-all ${
              scopeFilter === 'personal'
                ? 'bg-purple-600 text-white'
                : 'bg-purple-50 text-purple-700 border border-purple-200'
            }`}
          >
            <Lock className="w-3 h-3" />
            <span>
              個人タスク・非共有 ({allTasks.filter((t) => !t.isShoppingItem && !t.isCompleted).length})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setScopeFilter('shopping')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-black whitespace-nowrap flex items-center gap-1 transition-all ${
              scopeFilter === 'shopping'
                ? 'bg-emerald-600 text-white'
                : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
            }`}
          >
            <ShoppingCart className="w-3 h-3" />
            <span>
              🛒 買い物・夫婦共有 ({allTasks.filter((t) => Boolean(t.isShoppingItem) && !t.isCompleted).length})
            </span>
          </button>
        </div>

        {/* 選択中の日のタスク追加＆一覧アコーディオン（カレンダー表示時のみ表示・起動時は閉じた状態） */}
        {activeTab === 'calendar' && (
        <div className="bg-white border-b-2 border-[#FFE5EC] px-3 py-2 space-y-2">
          <div
            onClick={() => setDayCardMinimized((prev) => !prev)}
            className="flex items-center justify-between gap-2 cursor-pointer select-none"
          >
            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
              <span className="text-xs sm:text-sm font-black text-stone-800">
                📅 {formatJapaneseDateWithDow(selectedTaskDate)} のタスク
              </span>
              {selectedDateShift && (
                <span
                  className="text-[10px] font-black px-2 py-0.5 rounded-full border shrink-0"
                  style={{
                    backgroundColor: selectedDateShift.bgColor,
                    color: selectedDateShift.textColor,
                    borderColor: selectedDateShift.textColor + '33',
                  }}
                >
                  {selectedDateShift.icon} {selectedDateShift.label}
                  {selectedDateShift.startTime ? ` (${selectedDateShift.startTime}〜)` : ''}
                </span>
              )}
              <span className="text-[10px] font-extrabold text-stone-500">
                （未完了 {selectedDateTasks.filter((t) => !t.isCompleted).length} / 全 {selectedDateTasks.length}件）
              </span>
              {dayCardMinimized && overdueTasks.length > 0 && (
                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 shrink-0">
                  📌 過去残 {overdueTasks.length}件
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {selectedTaskDate !== todayStr && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedTaskDate(todayStr);
                    const [ty, tm] = todayStr.split('-').map(Number);
                    setCalYear(ty);
                    setCalMonth(tm);
                    setDayCardMinimized(false);
                  }}
                  className="px-2 py-0.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-600 text-[10px] font-black whitespace-nowrap"
                >
                  今日へ
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDayCardMinimized(!dayCardMinimized);
                }}
                className="p-1 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-600"
                title={dayCardMinimized ? '詳細を開く' : '詳細を閉じる'}
              >
                <ChevronDown
                  className={`w-4 h-4 stroke-[2.5] transition-transform ${
                    !dayCardMinimized ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>
          </div>

          {!dayCardMinimized && (
            <div className="space-y-2 pt-0.5">
              {/* サクサク1行連続タスク追加フォーム（個人タスク／買い物タスク切替付き） */}
              <form onSubmit={handleCreateTask} className="space-y-1.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setNewTaskIsShopping(false)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black flex items-center gap-1 border transition-all ${
                      !newTaskIsShopping
                        ? 'bg-purple-600 text-white border-purple-600'
                        : 'bg-stone-50 text-stone-600 border-stone-200'
                    }`}
                  >
                    <Lock className="w-3 h-3" />
                    <span>個人タスク（共有しない）</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewTaskIsShopping(true)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black flex items-center gap-1 border transition-all ${
                      newTaskIsShopping
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-stone-50 text-stone-600 border-stone-200'
                    }`}
                  >
                    <ShoppingCart className="w-3 h-3" />
                    <span>🛒 買い物タスク（夫婦共有・未完了は翌日移動）</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    id="quick-task-title-input"
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={
                      newTaskIsShopping
                        ? '買うものを入力（未完了なら翌日へ自動移動✨）'
                        : `${formatJapaneseDateWithDow(selectedTaskDate)} の個人タスクを入力...`
                    }
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border-2 border-stone-200 bg-[#FFFBF7] font-black text-xs text-stone-800 focus:border-[#FF8FAB] focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDetailInputs(!showDetailInputs)}
                    className={`px-2 py-2 rounded-xl border text-[10px] font-black whitespace-nowrap shrink-0 ${
                      showDetailInputs || newTime || newMemo || newShoppingHasDate
                        ? 'bg-purple-50 border-purple-300 text-purple-700'
                        : 'bg-stone-50 border-stone-200 text-stone-500'
                    }`}
                  >
                    {newTaskIsShopping ? '買う日/メモ' : '時間/メモ'}
                  </button>
                  <button
                    type="submit"
                    disabled={!newTitle.trim()}
                    className={`px-3.5 py-2 rounded-xl text-white text-xs font-black flex items-center gap-1 whitespace-nowrap shadow-xs disabled:opacity-40 active:scale-95 transition-all shrink-0 ${
                      newTaskIsShopping
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-gradient-to-r from-[#FF6B8B] to-[#9B5DE5]'
                    }`}
                  >
                    <Plus className="w-3.5 h-3.5 stroke-[2.75]" />
                    <span>追加</span>
                  </button>
                </div>

                {showDetailInputs && (
                  <div className="flex items-center gap-1.5 pt-0.5 flex-wrap">
                    <input
                      type="date"
                      value={selectedTaskDate}
                      onChange={(e) => {
                        if (e.target.value) {
                          setSelectedTaskDate(e.target.value);
                          if (newTaskIsShopping) setNewShoppingHasDate(true);
                          const [ny, nm] = e.target.value.split('-').map(Number);
                          if (ny && nm) {
                            setCalYear(ny);
                            setCalMonth(nm);
                          }
                        }
                      }}
                      className="px-2 py-1 rounded-lg border border-stone-200 bg-[#FFFBF7] font-bold text-[11px]"
                    />
                    {!newTaskIsShopping && (
                      <input
                        type="time"
                        value={newTime}
                        onChange={(e) => setNewTime(e.target.value)}
                        className="px-2 py-1 rounded-lg border border-stone-200 bg-[#FFFBF7] font-bold text-[11px]"
                      />
                    )}
                    <input
                      type="text"
                      value={newMemo}
                      onChange={(e) => setNewMemo(e.target.value)}
                      placeholder="メモ（任意）"
                      className="flex-1 min-w-[120px] px-2.5 py-1 rounded-lg border border-stone-200 bg-[#FFFBF7] font-bold text-[11px]"
                    />
                  </div>
                )}
              </form>

              {/* 過去の未完了タスク繰越バナー（前の勤務日にやり残したタスクを1タップで今日/選択日に集約） */}
              {overdueTasks.length > 0 && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px]">
                  <span className="font-extrabold text-amber-900">
                    📌 過去の未完了タスクが {overdueTasks.length}件 残っています
                  </span>
                  <button
                    type="button"
                    onClick={moveAllOverdueToSelectedDate}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-black text-[10px] whitespace-nowrap shadow-2xs active:scale-95"
                  >
                    {formatJapaneseDateWithDow(
                      selectedTaskDate >= todayStr ? selectedTaskDate : todayStr
                    )}
                    へまとめて繰越
                  </button>
                </div>
              )}

              {/* 選択日のタスク一覧（個人タスク／買い物タスクを分けて表示） */}
              <div className="max-h-[28vh] overflow-y-auto space-y-2 pr-0.5">
                {selectedDateTasks.length === 0 ? (
                  <div className="text-center py-2.5 text-[11px] font-bold text-stone-400 bg-stone-50/70 rounded-xl border border-dashed border-stone-200">
                    この日のタスクはまだありません（上の入力欄からすぐ追加できます✨）
                  </div>
                ) : (
                  <>
                    {selectedDateTasks.some((t) => !t.isShoppingItem) && (
                      <div className="space-y-1">
                        <div className="text-[10px] font-black text-purple-700 px-1 flex items-center gap-1">
                          <Lock className="w-3 h-3" />
                          <span>個人タスク（自分のみ・非共有）</span>
                        </div>
                        {selectedDateTasks
                          .filter((t) => !t.isShoppingItem)
                          .map((t) => renderTaskRow(t, false))}
                      </div>
                    )}
                    {selectedDateTasks.some((t) => Boolean(t.isShoppingItem)) && (
                      <div className="space-y-1 pt-0.5">
                        <div className="text-[10px] font-black text-emerald-700 px-1 flex items-center gap-1">
                          <ShoppingCart className="w-3 h-3" />
                          <span>🛒 買い物リストタスク（👫夫婦共有・未完了は翌日へ自動移動）</span>
                        </div>
                        {selectedDateTasks
                          .filter((t) => Boolean(t.isShoppingItem))
                          .map((t) => renderTaskRow(t, false))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        )}

        {/* メインコンテンツエリア */}
        <div className="flex-1 overflow-y-auto p-2.5 sm:p-4">
          {/* 📅 タブ1: 自分のシフト付き・個人タスクカレンダー */}
          {activeTab === 'calendar' && (
            <div className="space-y-2">
              {/* 年月送りヘッダー */}
              <div className="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-xl border border-stone-200 shadow-2xs">
                <button
                  type="button"
                  onClick={handlePrevMonth}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-600"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="text-xs sm:text-sm font-black text-stone-800 flex items-center gap-1.5 min-w-0">
                  <span className="whitespace-nowrap">
                    {calYear}年{calMonth}月
                  </span>
                  <span className="text-[10px] font-bold text-stone-400 truncate">
                    （日付タップで表示・追加）
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleNextMonth}
                  className="p-1 rounded-lg hover:bg-stone-100 text-stone-600"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {/* 曜日ヘッダー */}
              <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-black">
                {WEEKDAYS.map((w, idx) => (
                  <div
                    key={w}
                    className={`py-0.5 rounded-md ${
                      idx === 0
                        ? 'text-rose-500 bg-rose-50/60'
                        : idx === 6
                        ? 'text-sky-600 bg-sky-50/60'
                        : 'text-stone-600 bg-stone-100/60'
                    }`}
                  >
                    {w}
                  </div>
                ))}
              </div>

              {/* カレンダーマス目（自分のシフト＋タスクが表示される個人カレンダー） */}
              <div className="grid grid-cols-7 gap-1">
                {calendarCells.map((cell) => {
                  const isSelected = cell.dateStr === selectedTaskDate;
                  const pendingCount = cell.tasks.filter((t) => !t.isCompleted).length;

                  return (
                    <div
                      key={cell.dateStr}
                      onClick={() => {
                        setSelectedTaskDate(cell.dateStr);
                        const [cy, cm] = cell.dateStr.split('-').map(Number);
                        if (cy && cm) {
                          setCalYear(cy);
                          setCalMonth(cm);
                        }
                        setDayCardMinimized(false);
                      }}
                      className={`min-h-[68px] sm:min-h-[86px] p-1 rounded-xl border flex flex-col justify-between transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[#FFF5F8] border-[#FF6B8B] ring-2 ring-[#FF8FAB]/50 shadow-xs'
                          : !cell.isCurrentMonth
                          ? 'opacity-35 bg-stone-50/60 border-stone-200'
                          : cell.isToday
                          ? 'bg-[#FFF9FB] border-rose-300'
                          : 'bg-white border-stone-200 hover:border-rose-300'
                      }`}
                    >
                      {/* 日付＆自分のシフトバッジ */}
                      <div className="flex items-center justify-between gap-0.5 mb-0.5">
                        <span
                          className={`text-[10px] font-black leading-none shrink-0 ${
                            cell.isToday
                              ? 'w-4 h-4 rounded-full bg-rose-500 text-white flex items-center justify-center'
                              : cell.holidayName
                              ? 'text-rose-500'
                              : 'text-stone-700'
                          }`}
                        >
                          {cell.dayNum}
                        </span>

                        {cell.myShift ? (
                          <span
                            className="px-1 py-0.2 rounded text-[8px] font-black truncate max-w-[38px] sm:max-w-[54px] leading-tight"
                            style={{
                              backgroundColor: cell.myShift.bgColor,
                              color: cell.myShift.textColor,
                            }}
                            title={`${cell.myShift.icon}${cell.myShift.label}`}
                          >
                            {cell.myShift.label}
                          </span>
                        ) : cell.tasks.length > 0 ? (
                          <span className="text-[8px] font-extrabold text-stone-400">
                            {pendingCount > 0 ? `🔴${pendingCount}` : '済'}
                          </span>
                        ) : null}
                      </div>

                      {/* タスク一覧（マス目内プレビュー：チェック枠・タップ完了なし、セルタップで日程選択＆詳細展開） */}
                      <div className="flex-1 space-y-0.5 overflow-hidden">
                        {cell.tasks.slice(0, 3).map((t) => (
                          <div
                            key={t.id}
                            title={t.title}
                            className={`px-1 py-0.5 rounded text-[9px] font-black truncate flex items-center transition-all ${
                              t.isCompleted
                                ? 'bg-stone-100 text-stone-400 line-through'
                                : t.isShoppingItem
                                ? 'bg-emerald-100 text-emerald-800'
                                : activePartner === 'partnerA'
                                ? 'bg-[#E2F9FC] text-[#126875]'
                                : 'bg-[#F3EAFF] text-[#6638A6]'
                            }`}
                          >
                            <span className="truncate">
                              {t.isShoppingItem ? `🛒${t.title}` : t.title}
                            </span>
                          </div>
                        ))}
                        {cell.tasks.length > 3 && (
                          <div className="text-[8px] font-black text-right text-purple-600 pr-0.5">
                            +{cell.tasks.length - 3}件
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 📋 タブ2: タスク一覧（勤務日ごとのグループ表示＆フィルター） */}
          {activeTab === 'list' && (
            <div className="space-y-3">
              {/* 絞り込みピル */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setListFilter('all')}
                  className={`px-3 py-1 rounded-full text-[11px] font-black transition-all ${
                    listFilter === 'all'
                      ? 'bg-stone-800 text-white'
                      : 'bg-white border border-stone-200 text-stone-600'
                  }`}
                >
                  すべて ({filteredTasks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setListFilter('pending')}
                  className={`px-3 py-1 rounded-full text-[11px] font-black transition-all ${
                    listFilter === 'pending'
                      ? 'bg-rose-500 text-white'
                      : 'bg-white border border-stone-200 text-stone-600'
                  }`}
                >
                  未完了のみ ({filteredTasks.filter((t) => !t.isCompleted).length})
                </button>
                <button
                  type="button"
                  onClick={() => setListFilter('selectedDate')}
                  className={`px-3 py-1 rounded-full text-[11px] font-black transition-all ${
                    listFilter === 'selectedDate'
                      ? 'bg-purple-600 text-white'
                      : 'bg-white border border-stone-200 text-stone-600'
                  }`}
                >
                  選択日 ({formatJapaneseDateWithDow(selectedTaskDate)})
                </button>
              </div>

              {groupedListTasks.length === 0 ? (
                <div className="text-center py-10 text-stone-400 space-y-2 bg-white rounded-2xl border border-stone-200/80">
                  <CheckSquare className="w-8 h-8 mx-auto text-stone-300" />
                  <p className="font-extrabold text-xs">該当するタスクはありません</p>
                </div>
              ) : (
                groupedListTasks.map(([dateStr, dayTasks]) => {
                  const shiftInfo = getMyShiftForDate(dateStr);
                  const isTodayGroup = dateStr === todayStr;

                  return (
                    <div
                      key={dateStr}
                      className="bg-white/80 rounded-2xl border border-[#FFE5EC] p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 px-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTaskDate(dateStr);
                            const [ly, lm] = dateStr.split('-').map(Number);
                            if (ly && lm) {
                              setCalYear(ly);
                              setCalMonth(lm);
                            }
                            setDayCardMinimized(false);
                            setActiveTab('calendar');
                          }}
                          className="flex items-center gap-1.5 text-left"
                        >
                          <span className="font-black text-xs text-stone-800">
                            {formatJapaneseDateWithDow(dateStr)}
                          </span>
                          {isTodayGroup && (
                            <span className="text-[9px] font-black px-1.5 py-0.2 rounded-full bg-rose-500 text-white">
                              今日
                            </span>
                          )}
                          {shiftInfo && (
                            <span
                              className="text-[10px] font-black px-2 py-0.2 rounded-full"
                              style={{
                                backgroundColor: shiftInfo.bgColor,
                                color: shiftInfo.textColor,
                              }}
                            >
                              {shiftInfo.icon} {shiftInfo.label}
                            </span>
                          )}
                        </button>
                        <span className="text-[10px] font-extrabold text-stone-400">
                          残 {dayTasks.filter((t) => !t.isCompleted).length} / {dayTasks.length}件
                        </span>
                      </div>

                      <div className="space-y-2">
                        {dayTasks.some((t) => !t.isShoppingItem) && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-black text-purple-700 px-1 flex items-center gap-1">
                              <Lock className="w-3 h-3" />
                              <span>個人タスク（自分のみ・非共有）</span>
                            </div>
                            {dayTasks
                              .filter((t) => !t.isShoppingItem)
                              .map((t) => renderTaskRow(t, false))}
                          </div>
                        )}
                        {dayTasks.some((t) => Boolean(t.isShoppingItem)) && (
                          <div className="space-y-1.5">
                            <div className="text-[10px] font-black text-emerald-700 px-1 flex items-center gap-1">
                              <ShoppingCart className="w-3 h-3" />
                              <span>🛒 買い物リストタスク（👫夫婦共有・未完了は翌日へ自動移動）</span>
                            </div>
                            {dayTasks
                              .filter((t) => Boolean(t.isShoppingItem))
                              .map((t) => renderTaskRow(t, false))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
