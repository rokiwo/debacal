import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  Square,
  Plus,
  Trash2,
  X,
  RefreshCw,
  Mic,
  MicOff,
  ShoppingCart,
  RotateCcw,
  Pencil,
  Check,
  ChevronDown,
  ChevronUp,
  MapPin,
} from 'lucide-react';
import {
  CoupleMetadata,
  PartnerId,
  ScheduleEvent,
} from '../types/calendar';
import { getLocalTodayStr, isEventVisibleToPartner } from '../utils/presets';
import {
  extractPlaceFromShoppingMemo,
  resolveShoppingDisplayMemoAndPlace,
  splitShoppingTitleAndQuantity,
} from '../utils/googleCalendar';
import { useSheetSwipeDismiss } from '../utils/useSheetSwipeDismiss';

interface ShoppingListModalProps {
  events: Record<string, ScheduleEvent>;
  activePartner: PartnerId;
  metadata: CoupleMetadata;
  onClose: () => void;
  onSaveEvent: (ev: ScheduleEvent) => void;
  onSaveEvents: (evs: ScheduleEvent[]) => void;
  onDeleteEvent: (id: string) => void;
  onClearBoughtItems: (ids: string[]) => void;
  onToggleTaskComplete: (id: string) => void;
  onSyncGoogleTasks?: () => void;
  onOpenTaskManager?: () => void;
  isSyncing?: boolean;
}

const PLACE_FILTER_ALL = '__all__';
const PLACE_FILTER_NONE = '__none__';

export const ShoppingListModal: React.FC<ShoppingListModalProps> = ({
  events,
  activePartner,
  metadata,
  onClose,
  onSaveEvent,
  onSaveEvents,
  onDeleteEvent,
  onClearBoughtItems,
  onToggleTaskComplete,
  onSyncGoogleTasks,
  onOpenTaskManager,
  isSyncing = false,
}) => {
  const [inputTitle, setInputTitle] = useState('');
  const [inputMemo, setInputMemo] = useState('');
  const [inputPlace, setInputPlace] = useState('');
  const [inputDate, setInputDate] = useState('');
  const [isAddFormOpen, setIsAddFormOpen] = useState(false);
  const [selectedPlaceFilter, setSelectedPlaceFilter] = useState<string>(PLACE_FILTER_ALL);
  const [isListening, setIsListening] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editMemo, setEditMemo] = useState('');
  const [editPlace, setEditPlace] = useState('');
  const [editDate, setEditDate] = useState('');

  const recognitionRef = useRef<any>(null);

  const shoppingItems = useMemo(() => {
    return Object.values(events)
      .filter(
        (ev) =>
          ev &&
          !ev.deletedAt &&
          Boolean(ev.isShoppingItem) &&
          isEventVisibleToPartner(ev, activePartner)
      )
      .sort(
        (a, b) =>
          Number(Boolean(a.isCompleted)) - Number(Boolean(b.isCompleted)) ||
          (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
      );
  }, [activePartner, events]);

  const allUnboughtItems = useMemo(
    () => shoppingItems.filter((item) => !item.isCompleted),
    [shoppingItems]
  );

  // 未購入アイテムから「買う場所」の絞り込み候補を自動集計
  const placeFilterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    let noPlaceCount = 0;
    for (const item of allUnboughtItems) {
      const { displayPlace } = resolveShoppingDisplayMemoAndPlace(item);
      if (displayPlace) {
        counts.set(displayPlace, (counts.get(displayPlace) || 0) + 1);
      } else {
        noPlaceCount++;
      }
    }
    const places = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'))
      .map(([place, count]) => ({ key: place, label: place, count }));
    return { places, noPlaceCount };
  }, [allUnboughtItems]);

  // 絞り込み中の場所が0件になったら自動で「すべて」に戻す
  useEffect(() => {
    if (selectedPlaceFilter === PLACE_FILTER_ALL) return;
    if (selectedPlaceFilter === PLACE_FILTER_NONE) {
      if (placeFilterOptions.noPlaceCount === 0) setSelectedPlaceFilter(PLACE_FILTER_ALL);
      return;
    }
    if (!placeFilterOptions.places.some((p) => p.key === selectedPlaceFilter)) {
      setSelectedPlaceFilter(PLACE_FILTER_ALL);
    }
  }, [placeFilterOptions, selectedPlaceFilter]);

  // 絞り込み中の場所を切り替えたら追加フォームの場所欄も連動させる
  useEffect(() => {
    if (selectedPlaceFilter !== PLACE_FILTER_ALL && selectedPlaceFilter !== PLACE_FILTER_NONE) {
      setInputPlace(selectedPlaceFilter);
    } else {
      setInputPlace('');
    }
  }, [selectedPlaceFilter]);

  const matchesPlaceFilter = (item: ScheduleEvent) => {
    if (selectedPlaceFilter === PLACE_FILTER_ALL) return true;
    const { displayPlace } = resolveShoppingDisplayMemoAndPlace(item);
    if (selectedPlaceFilter === PLACE_FILTER_NONE) return !displayPlace;
    return displayPlace === selectedPlaceFilter;
  };

  const unboughtItems = useMemo(
    () => allUnboughtItems.filter(matchesPlaceFilter),
    [allUnboughtItems, selectedPlaceFilter]
  );
  const boughtItems = useMemo(
    () => shoppingItems.filter((item) => Boolean(item.isCompleted) && matchesPlaceFilter(item)),
    [shoppingItems, selectedPlaceFilter]
  );

  const handleAddItemsFromText = (
    rawText: string,
    memoText = '',
    buyDateStr = '',
    placeText = ''
  ) => {
    const cleaned = rawText
      .replace(/^(?:買い物(?:リスト)?|買う(?:もの)?|購入)[:：\s・]*/i, '')
      .trim();
    if (!cleaned) return;

    // 「、」「,」「／」「改行」で分割してまとめて登録可能（※半角「/」は「キャベツ1/2」等を壊さないため区切りにしない）
    const parts = cleaned
      .split(/[、,，／\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (parts.length === 0) return;

    const nowIso = new Date().toISOString();
    const todayStr = getLocalTodayStr();
    const hasBuyDate = Boolean(buyDateStr.trim());
    const effectiveDate = hasBuyDate ? buyDateStr.trim() : todayStr;
    const toSave: ScheduleEvent[] = [];
    const seenInBatch = new Set<string>();

    for (let i = 0; i < parts.length; i++) {
      const splitRes = splitShoppingTitleAndQuantity(parts[i]);
      const itemTitle = (splitRes.title || parts[i]).trim();
      const normKey = itemTitle.toLowerCase();
      if (!normKey || seenInBatch.has(normKey)) continue;
      seenInBatch.add(normKey);
      const mergedMemo = [splitRes.quantity, memoText.trim()].filter(Boolean).join(' / ');
      const mergedPlace = placeText.trim() || splitRes.place || undefined;
      // すでに購入済み履歴に同じ名前のものがあれば未購入に戻して再利用（登録者・個数・場所は今回の入力で上書き）
      const existingBought = shoppingItems.find(
        (it) => it.isCompleted && it.title.trim().toLowerCase() === normKey
      );
      if (existingBought) {
        toSave.push({
          ...existingBought,
          isCompleted: false,
          date: effectiveDate,
          shoppingHasDate: hasBuyDate,
          memo: mergedMemo || undefined,
          shoppingPlace: mergedPlace,
          createdBy: activePartner,
          updatedAt: nowIso,
        });
        continue;
      }

      // すでに未購入リストに同名がある場合はスキップ（個数・場所・日付に指定があれば追記更新）
      const existingUnbought = shoppingItems.find(
        (it) => !it.isCompleted && it.title.trim().toLowerCase() === normKey
      );
      if (existingUnbought) {
        if (
          (mergedMemo && existingUnbought.memo !== mergedMemo) ||
          (mergedPlace && existingUnbought.shoppingPlace !== mergedPlace) ||
          hasBuyDate
        ) {
          // 新しく場所を上書きするとき、旧メモ内の「📍 ...」が残らないよう取り除く
          const nextMemo = mergedMemo
            ? mergedMemo
            : mergedPlace && existingUnbought.memo
            ? extractPlaceFromShoppingMemo(existingUnbought.memo).memo
            : existingUnbought.memo;
          toSave.push({
            ...existingUnbought,
            memo: nextMemo,
            ...(mergedPlace ? { shoppingPlace: mergedPlace } : {}),
            ...(hasBuyDate ? { date: effectiveDate, shoppingHasDate: true } : {}),
            updatedAt: nowIso,
          });
        }
        continue;
      }

      toSave.push({
        id: `shop_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        date: effectiveDate,
        title: itemTitle,
        categoryId: 'shared',
        color: '#10B981',
        isAllDay: true,
        memo: mergedMemo || undefined,
        shoppingPlace: mergedPlace,
        isTask: true,
        isShoppingItem: true,
        shoppingHasDate: hasBuyDate,
        isCompleted: false,
        notifyTarget: 'both',
        createdBy: activePartner,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    if (toSave.length === 1) {
      onSaveEvent(toSave[0]);
    } else if (toSave.length > 1) {
      onSaveEvents(toSave);
    }
  };

  const handleSubmitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputTitle.trim()) return;
    handleAddItemsFromText(inputTitle, inputMemo, inputDate, inputPlace);
    setInputTitle('');
    setInputMemo('');
    // 場所で絞り込み中なら、続けて同じ場所に追加できるよう場所欄を維持する
    const keptPlace =
      selectedPlaceFilter !== PLACE_FILTER_ALL && selectedPlaceFilter !== PLACE_FILTER_NONE
        ? selectedPlaceFilter
        : '';
    setInputPlace(keptPlace);
    setInputDate('');
  };

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort?.();
        recognitionRef.current?.stop?.();
      } catch {
        // ignore
      }
    };
  }, []);

  const handleToggleVoiceInput = () => {
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert('お使いのブラウザは音声入力に対応していません。キーボードのマイクボタンをご利用ください。');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'ja-JP';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => setIsListening(false);
    recognition.onerror = () => setIsListening(false);
    recognition.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript || '';
      if (transcript.trim()) {
        // 「さとう」「やきとり」など語中の「と」を誤分割しないよう、スペース区切りの「と」のみ読点化
        // また「イオン 牛乳 2本」のようなスペース区切りの場所・個数表現を保持する
        const normalized = transcript.trim().replace(/\s+と\s+/g, '、');
        const activePlace =
          inputPlace.trim() ||
          (selectedPlaceFilter !== PLACE_FILTER_ALL && selectedPlaceFilter !== PLACE_FILTER_NONE
            ? selectedPlaceFilter
            : '');
        handleAddItemsFromText(normalized, inputMemo, inputDate, activePlace);
      }
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const startEditing = (item: ScheduleEvent) => {
    const { displayMemo, displayPlace } = resolveShoppingDisplayMemoAndPlace(item);
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditMemo(displayMemo || '');
    setEditPlace(displayPlace || '');
    setEditDate(item.shoppingHasDate ? item.date : '');
  };

  const saveEdit = (item: ScheduleEvent) => {
    if (!editTitle.trim()) return;
    const hasBuyDate = Boolean(editDate.trim());
    onSaveEvent({
      ...item,
      title: editTitle.trim(),
      memo: editMemo.trim() || undefined,
      shoppingPlace: editPlace.trim() || undefined,
      date: hasBuyDate ? editDate.trim() : item.date || getLocalTodayStr(),
      shoppingHasDate: hasBuyDate,
      updatedAt: new Date().toISOString(),
    });
    setEditingId(null);
  };

  const swipe = useSheetSwipeDismiss(onClose);

  return (
    <div
      className="fixed inset-0 z-50 pc-modal-backdrop flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={swipe.sheetStyle}
        className="pc-modal-sheet w-full max-w-xl rounded-t-[28px] sm:rounded-[28px] max-h-[92dvh] flex flex-col overflow-hidden animate-sheet pb-[env(safe-area-inset-bottom)]"
      >
        <div
          onTouchStart={swipe.handleTouchStart}
          onTouchMove={swipe.handleTouchMove}
          onTouchEnd={swipe.handleTouchEnd}
          className="touch-none select-none shrink-0"
        >
        <div className="pc-sheet-handle sm:hidden" />
        {/* ヘッダー */}
        <div className="pc-modal-header px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-emerald-500 to-teal-400 text-white flex items-center justify-center shadow-xs shrink-0">
              <ShoppingCart className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs sm:text-base font-black text-stone-800 truncate">
                  🛒 買い物・ほしい物リスト
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-black text-[10px] whitespace-nowrap shrink-0">
                  残り {shoppingItems.filter((i) => !i.isCompleted).length}件
                </span>
              </div>
              <p className="text-[10px] text-stone-500 font-bold truncate">
                2人で共有 ＆ Gemini・Google ToDoと自動連携✨
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onSyncGoogleTasks && (
              <button
                type="button"
                onClick={onSyncGoogleTasks}
                disabled={isSyncing}
                className="p-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 active:scale-95 transition-all"
                title="Google ToDoリストと今すぐ同期"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 active:scale-95 transition-all"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        </div>

        {/* メインコンテンツ */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3 text-xs">
          {/* 1. 追加フォーム（アコーディオン・デフォルト閉じでスッキリ） */}
          <div className="bg-white rounded-2xl border-2 border-emerald-200/90 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={() => {
                setIsAddFormOpen((prev) => {
                  const next = !prev;
                  if (
                    next &&
                    !inputPlace &&
                    selectedPlaceFilter !== PLACE_FILTER_ALL &&
                    selectedPlaceFilter !== PLACE_FILTER_NONE
                  ) {
                    setInputPlace(selectedPlaceFilter);
                  }
                  return next;
                });
              }}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-emerald-50/50 transition-colors"
            >
              <span className="font-black text-emerald-800 text-xs flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-emerald-600" />
                <span>買うものを追加する</span>
              </span>
              {isAddFormOpen ? (
                <ChevronUp className="w-4 h-4 text-emerald-600" />
              ) : (
                <ChevronDown className="w-4 h-4 text-emerald-600" />
              )}
            </button>

            {isAddFormOpen && (
              <form
                onSubmit={handleSubmitForm}
                className="px-3 pb-3 pt-2 border-t border-emerald-100 space-y-2.5"
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={inputTitle}
                    onChange={(e) => setInputTitle(e.target.value)}
                    placeholder="買うものを入力（例：牛乳、卵、洗剤）"
                    className="flex-1 px-3 py-2.5 rounded-xl border border-stone-200 bg-[#FFFBF7] font-bold text-stone-800 text-xs sm:text-sm focus:outline-none focus:border-emerald-400"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={handleToggleVoiceInput}
                    className={`p-2.5 rounded-xl font-extrabold flex items-center justify-center transition-all shrink-0 ${
                      isListening
                        ? 'bg-rose-500 text-white animate-pulse shadow-md'
                        : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200'
                    }`}
                    title="声で買い物リストに追加"
                  >
                    {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                  <button
                    type="submit"
                    disabled={!inputTitle.trim()}
                    className="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-black text-xs sm:text-sm flex items-center gap-1 shadow-xs active:scale-95 transition-all shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>追加</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={inputMemo}
                    onChange={(e) => setInputMemo(e.target.value)}
                    placeholder="個数・メモ（空欄OK：例 2本）"
                    className="w-full px-3 py-1.5 rounded-xl border border-stone-200/80 bg-stone-50/70 text-[11px] text-stone-700 focus:outline-none focus:border-emerald-300"
                  />
                  <input
                    type="text"
                    value={inputPlace}
                    onChange={(e) => setInputPlace(e.target.value)}
                    placeholder="📍 場所（空欄OK：例 イオン）"
                    className="w-full px-3 py-1.5 rounded-xl border border-stone-200/80 bg-stone-50/70 text-[11px] text-stone-700 focus:outline-none focus:border-emerald-300"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="flex items-center gap-1 bg-stone-50/80 border border-stone-200/80 rounded-xl px-2 py-1">
                    <span className="text-[10px] font-bold text-stone-500 whitespace-nowrap">
                      📅 買う日(任意):
                    </span>
                    <input
                      type="date"
                      value={inputDate}
                      onChange={(e) => setInputDate(e.target.value)}
                      className="bg-transparent text-[11px] font-bold text-stone-700 focus:outline-none"
                    />
                    {inputDate ? (
                      <button
                        type="button"
                        onClick={() => setInputDate('')}
                        className="text-[10px] text-stone-400 hover:text-rose-500 font-bold px-1"
                        title="日付なしに戻す"
                      >
                        ✕
                      </button>
                    ) : (
                      <span className="text-[10px] text-emerald-700 font-extrabold whitespace-nowrap">
                        日付なし
                      </span>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* 2. 買う場所（お店）で絞り込みバー */}
          {allUnboughtItems.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1 px-1 text-[10px] font-extrabold text-stone-500">
                <MapPin className="w-3 h-3 text-sky-600" />
                <span>買う場所で絞り込み</span>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedPlaceFilter(PLACE_FILTER_ALL)}
                  className={`px-3 py-1.5 rounded-xl font-extrabold text-[11px] shrink-0 transition-all ${
                    selectedPlaceFilter === PLACE_FILTER_ALL
                      ? 'bg-stone-800 text-white shadow-2xs'
                      : 'bg-white text-stone-600 border border-stone-200 hover:bg-stone-50'
                  }`}
                >
                  すべて ({allUnboughtItems.length})
                </button>
                {placeFilterOptions.places.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setSelectedPlaceFilter(p.key)}
                    className={`px-3 py-1.5 rounded-xl font-extrabold text-[11px] shrink-0 transition-all flex items-center gap-1 ${
                      selectedPlaceFilter === p.key
                        ? 'bg-sky-600 text-white shadow-2xs'
                        : 'bg-white text-sky-800 border border-sky-200/90 hover:bg-sky-50'
                    }`}
                  >
                    <span>📍 {p.label}</span>
                    <span className="opacity-80">({p.count})</span>
                  </button>
                ))}
                {placeFilterOptions.noPlaceCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedPlaceFilter(PLACE_FILTER_NONE)}
                    className={`px-3 py-1.5 rounded-xl font-extrabold text-[11px] shrink-0 transition-all ${
                      selectedPlaceFilter === PLACE_FILTER_NONE
                        ? 'bg-stone-700 text-white shadow-2xs'
                        : 'bg-white text-stone-500 border border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    場所なし ({placeFilterOptions.noPlaceCount})
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 3. 買うものリスト（未購入） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <h3 className="font-black text-stone-800 text-xs flex items-center gap-1.5 flex-wrap">
                <span>🛒 買うものリスト</span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
                  {unboughtItems.length}件
                </span>
                {selectedPlaceFilter !== PLACE_FILTER_ALL && (
                  <span className="px-2 py-0.5 rounded-full bg-sky-100 text-sky-800 text-[10px] font-extrabold">
                    {selectedPlaceFilter === PLACE_FILTER_NONE
                      ? '場所なしのみ'
                      : `📍 ${selectedPlaceFilter}`}
                  </span>
                )}
              </h3>
              <span className="text-[10px] text-stone-400 font-bold">
                左の□タップで買ったチェック✅
              </span>
            </div>

            {unboughtItems.length === 0 ? (
              <div className="bg-white rounded-2xl p-6 border border-dashed border-stone-200 text-center space-y-1">
                <div className="text-2xl">🛍️</div>
                <div className="font-extrabold text-stone-600 text-xs">
                  買うものリストは空です✨
                </div>
                <div className="text-[11px] text-stone-400">
                  上の入力欄・マイク🎙️・またはスマホのGeminiから追加できます
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                {unboughtItems.map((item) => {
                  const creator = metadata.partners[item.createdBy || 'partnerA'];
                  const isEditing = editingId === item.id;

                  if (isEditing) {
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-2xl bg-white border-2 border-emerald-400 space-y-2 shadow-xs"
                      >
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-xl border border-stone-200 font-bold text-xs"
                        />
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="text"
                            value={editMemo}
                            onChange={(e) => setEditMemo(e.target.value)}
                            placeholder="個数・メモ（空欄OK）"
                            className="w-full px-2.5 py-1.5 rounded-xl border border-stone-200 text-[11px]"
                          />
                          <input
                            type="text"
                            value={editPlace}
                            onChange={(e) => setEditPlace(e.target.value)}
                            placeholder="📍 買う場所（空欄OK）"
                            className="w-full px-2.5 py-1.5 rounded-xl border border-stone-200 text-[11px]"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2 bg-stone-50 rounded-xl px-2.5 py-1.5 border border-stone-200">
                          <span className="text-[11px] font-bold text-stone-600">
                            📅 買う日（未指定ならGoogleタスクも日付なし）:
                          </span>
                          <div className="flex items-center gap-1">
                            <input
                              type="date"
                              value={editDate}
                              onChange={(e) => setEditDate(e.target.value)}
                              className="text-[11px] font-bold text-stone-700 bg-white px-2 py-0.5 rounded border border-stone-200"
                            />
                            {editDate && (
                              <button
                                type="button"
                                onClick={() => setEditDate('')}
                                className="px-1.5 py-0.5 rounded bg-stone-200 text-stone-600 text-[10px] font-bold"
                              >
                                日付なしにする
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-3 py-1.5 rounded-xl bg-stone-100 text-stone-600 font-bold text-[11px]"
                          >
                            キャンセル
                          </button>
                          <button
                            type="button"
                            onClick={() => saveEdit(item)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold text-[11px] flex items-center gap-1"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>保存</span>
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-2 p-3 rounded-2xl bg-white border border-stone-200/90 hover:border-emerald-300 shadow-2xs transition-all"
                    >
                      <div className="flex-1 flex items-start gap-2.5 text-left min-w-0">
                        <button
                          type="button"
                          onClick={() => onToggleTaskComplete(item.id)}
                          className="mt-0.5 p-1 -m-1 rounded-lg hover:bg-emerald-50 active:scale-90 transition-all shrink-0"
                          title="買ったチェックを入れる"
                          aria-label="買ったチェックを入れる"
                        >
                          <Square className="w-5 h-5 text-emerald-500" />
                        </button>
                        <div className="flex flex-col gap-1 min-w-0 flex-1">
                          {/* 1行目：商品名 */}
                          <div className="w-full flex items-center gap-1.5 flex-wrap">
                            <span className="font-black text-stone-800 text-sm break-words">
                              {item.title}
                            </span>
                          </div>
                          {/* 2行目：個数 ＆ 買う場所（記載がある場合のみ表示・未記載なら空欄） */}
                          {(() => {
                            const { displayMemo, displayPlace } = resolveShoppingDisplayMemoAndPlace(item);
                            if (!displayMemo && !displayPlace) return null;
                            return (
                              <div className="w-full flex items-center gap-1.5 flex-wrap">
                                {displayMemo && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-50 text-emerald-800 border border-emerald-200/70">
                                    🔢 {displayMemo}
                                  </span>
                                )}
                                {displayPlace && (
                                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-sky-50 text-sky-800 border border-sky-200/80">
                                    📍 {displayPlace}
                                  </span>
                                )}
                              </div>
                            );
                          })()}
                          {/* 3行目：買う日 */}
                          <div className="w-full text-[11px] font-bold text-stone-600 flex items-center gap-1">
                            {item.shoppingHasDate && item.date ? (
                              <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 font-extrabold text-[10px]">
                                📅 買う日：{Number(item.date.split('-')[1])}/{Number(item.date.split('-')[2])}
                              </span>
                            ) : (
                              <span className="text-[10px] text-stone-500 font-bold">
                                📅 買う日：指定なし
                              </span>
                            )}
                          </div>
                          {/* 4行目：誰が登録したか */}
                          <div className="w-full text-[10px] text-stone-400 font-bold flex items-center gap-1">
                            <span>
                              {creator ? `${creator.avatar} ${creator.name} が登録` : '登録者：不明'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditing(item)}
                          className="p-1.5 rounded-xl text-stone-400 hover:text-stone-700 hover:bg-stone-100"
                          title="編集"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteEvent(item.id)}
                          className="p-1.5 rounded-xl text-stone-400 hover:text-rose-600 hover:bg-rose-50"
                          title="削除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 5. 購入済み（チェック済み）履歴 ＆ もう一度買う・一括消去 */}
          {boughtItems.length > 0 && (
            <div className="pt-2 border-t border-stone-200/80 space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="font-extrabold text-stone-500 text-xs">
                  ✅ 購入済み（{boughtItems.length}件）
                </span>
                <button
                  type="button"
                  onClick={() => onClearBoughtItems(boughtItems.map((i) => i.id))}
                  className="px-2.5 py-1 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 font-extrabold text-[11px] flex items-center gap-1 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {selectedPlaceFilter === PLACE_FILTER_ALL
                      ? '購入済みをまとめて消去'
                      : '表示中の購入済みを消去'}
                  </span>
                </button>
              </div>

              <div className="space-y-1.5">
                {boughtItems.map((item) => {
                  const { displayMemo, displayPlace } = resolveShoppingDisplayMemoAndPlace(item);
                  return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-stone-100/80 border border-stone-200/70 text-stone-500"
                  >
                    <div className="flex-1 flex items-center gap-2 text-left min-w-0">
                      <button
                        type="button"
                        onClick={() => onToggleTaskComplete(item.id)}
                        className="p-1 -m-1 rounded-lg hover:bg-emerald-50 active:scale-90 transition-all shrink-0"
                        title="未購入（買うものリスト）に戻す"
                        aria-label="未購入に戻す"
                      >
                        <CheckSquare className="w-4 h-4 text-emerald-600" />
                      </button>
                      <span className="line-through font-bold text-xs truncate">
                        {item.title}
                      </span>
                      {displayMemo && (
                        <span className="text-[10px] text-stone-400 truncate">
                          ({displayMemo})
                        </span>
                      )}
                      {displayPlace && (
                        <span className="text-[10px] text-sky-600/80 font-bold shrink-0">
                          📍 {displayPlace}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleTaskComplete(item.id)}
                        className="px-2 py-1 rounded-lg bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold text-[10px] flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>もう一度買う</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteEvent(item.id)}
                        className="p-1 rounded-lg text-stone-400 hover:text-rose-600"
                        title="削除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
