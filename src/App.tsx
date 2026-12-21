import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDataStore,
  CloudSyncConfig,
  FilterCategoryId,
  GoogleCalendarSyncConfig,
  PartnerId,
  ScheduleEvent,
  ShiftEntry,
  StampPreset,
  WelcomeImageConfig,
  PushNotificationConfig,
} from './types/calendar';
import { notifyPartnerViaPush } from './utils/pushNotification';
import {
  loadGoogleCalendarSyncConfig,
  saveGoogleCalendarSyncConfig,
  syncWithGoogleCalendar,
} from './utils/googleCalendar';
import {
  createInitialDataStore,
  createUploaded2026NovShifts,
  DEFAULT_CATEGORIES,
  DEFAULT_STAMP_PRESETS,
  SAYA_DEFAULT_STAMPS,
  formatMinutesToJa,
  getLocalTodayStr,
  getShiftHolidayWorkMinutes,
  getShiftOvertimeMinutes,
  getEffectivePrivateFor,
  isEventVisibleToPartner,
  isShiftConsideredHoliday,
  LEGACY_DEFAULT_STAMP_IDS,
  rolloverUnfinishedShoppingTasks,
} from './utils/presets';
import { hashPasscode } from './utils/crypto';
import {
  buildRestoredStoreFromBackup,
  getActivePartnerId,
  getSavedPassHash,
  loadLocalStore,
  loadSyncConfig,
  mergeCalendarStores,
  saveDedicatedWelcomePhoto,
  loadDedicatedWelcomePhoto,
  saveLocalBackupSnapshot,
  saveLocalStore,
  saveSyncConfig,
  setActivePartnerId,
  setSavedPassHash,
  syncWithGitHub,
  getSavedSharedKeyword,
  setSavedSharedKeyword,
  isSharedKeywordValid,
  setCustomKeywordDef,
  getCustomKeywordDef,
} from './utils/storage';
import { MonthlyOvertimeSummary, TopHeader } from './components/TopHeader';
import {
  AppThemeId,
  applyThemeToDocument,
  loadSavedThemeId,
  saveAndApplyTheme,
} from './utils/theme';
import { MonthlyCalendarGrid } from './components/MonthlyCalendarGrid';
import { StampDrawer, StampDrawerTab } from './components/StampDrawer';
import { DayDetailModal } from './components/DayDetailModal';
import { SettingsAndSyncModal } from './components/SettingsAndSyncModal';
import { ShiftStampManagerModal } from './components/ShiftStampManagerModal';
import { ShiftImageOcrModal } from './components/ShiftImageOcrModal';
import { VoiceEventModal } from './components/VoiceEventModal';
import { WidgetCompactView, WidgetGuideModal } from './components/WidgetModalAndView';
import { CategoryManagerModal } from './components/CategoryManagerModal';
import { ExportPartnerMode, ShiftExportModal } from './components/ShiftExportModal';
import { TaskManagerModal } from './components/TaskManagerModal';
import { ShoppingListModal } from './components/ShoppingListModal';
import { SearchModal } from './components/SearchModal';
import { WelcomeImageModal } from './components/WelcomeImageModal';
import { SharedKeywordModal } from './components/SharedKeywordModal';
import { PartnerEventsModal } from './components/PartnerEventsModal';
import { ConfirmOvertimeCard } from './components/ConfirmOvertimeCard';
import { ErrorBoundary } from './components/ErrorBoundary';

// 日付文字列 "YYYY-MM-DD" に deltaDays 日を加算した "YYYY-MM-DD" を返す
function addDaysToDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export const App: React.FC = () => {
  const now = new Date();
  const initialDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(now.getDate()).padStart(2, '0')}`;

  const [store, setStoreState] = useState<CalendarDataStore>(() => createInitialDataStore());
  const latestStoreRef = useRef<CalendarDataStore>(store);
  const setStore = useCallback((next: CalendarDataStore) => {
    latestStoreRef.current = next;
    setStoreState(next);
  }, []);
  const [isLoaded, setIsLoaded] = useState(false);

  // 🎨 UIテーマ着せ替え（デバッグ版先行：さくら / グレージュ / ミント / スカイ / ミッドナイト）
  const [uiTheme, setUiTheme] = useState<AppThemeId>(() => {
    const saved = loadSavedThemeId();
    applyThemeToDocument(saved);
    return saved;
  });
  const handleChangeUiTheme = useCallback((nextTheme: AppThemeId) => {
    setUiTheme(nextTheme);
    saveAndApplyTheme(nextTheme);
  }, []);

  // デフォルトで「📅月間カレンダー」画面で起動（ウィジェットはヘッダーの「🏠ウィジェット」ボタンから閲覧可能）
  const [isWidgetMode, setIsWidgetMode] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'widget' || params.get('widget') === '1';
  });

  // 表示中の年月・選択日
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const yearMonthRef = useRef<{ year: number; month: number }>({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
  });
  yearMonthRef.current = { year, month };
  const [selectedDate, setSelectedDateState] = useState(initialDateStr);
  const selectedDateRef = useRef<string>(initialDateStr);
  const setSelectedDate = useCallback((next: string | ((prev: string) => string)) => {
    const resolved = typeof next === 'function' ? next(selectedDateRef.current) : next;
    selectedDateRef.current = resolved;
    setSelectedDateState(resolved);
  }, []);

  // 操作中のパートナー（夫 / 妻）
  const [activePartner, setActivePartner] = useState<PartnerId>(() => getActivePartnerId());

  // フィルタ＆表示モード（コンパクト3件表示をデフォルトにし、ヘッダーから全件表示へ切替可能）
  const [filterCategory, setFilterCategory] = useState<FilterCategoryId>('all');
  const [isExpandedView, setIsExpandedView] = useState<boolean>(false);
  const [showShiftTimeInCell, setShowShiftTimeInCell] = useState<boolean>(false);

  // シフト連続入力ドロワー状態 ＆ 連続翌日移動ON/OFF
  const [stampDrawerOpen, setStampDrawerOpen] = useState<boolean>(false);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [stampDrawerTab, setStampDrawerTab] = useState<StampDrawerTab>(() =>
    getActivePartnerId() === 'partnerB' ? 'partnerB_shift' : 'partnerA_shift'
  );
  const [selectedStampId, setSelectedStampId] = useState<string | null>(() =>
    getActivePartnerId() === 'partnerB' ? 'shift_b_day' : null
  );

  // 各種モーダル開閉状態
  const [dayDetailOpen, setDayDetailOpen] = useState<boolean>(false);
  const [openEventFormDirectly, setOpenEventFormDirectly] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [shiftManagerOpen, setShiftManagerOpen] = useState<boolean>(false);
  const [shiftManagerPartner, setShiftManagerPartner] = useState<PartnerId>('partnerA');
  const [categoryManagerOpen, setCategoryManagerOpen] = useState<boolean>(false);
  const [imageOcrOpen, setImageOcrOpen] = useState<boolean>(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState<boolean>(false);
  const [widgetGuideOpen, setWidgetGuideOpen] = useState<boolean>(false);
  const [shiftExportOpen, setShiftExportOpen] = useState<boolean>(false);
  const [shiftExportMode, setShiftExportMode] = useState<ExportPartnerMode>('partnerA');
  const [taskManagerOpen, setTaskManagerOpen] = useState<boolean>(false);
  const [shoppingListOpen, setShoppingListOpen] = useState<boolean>(false);
  const [searchModalOpen, setSearchModalOpen] = useState<boolean>(false);
  const [welcomeModalOpen, setWelcomeModalOpen] = useState<boolean>(false);
  const [welcomePreviewConfig, setWelcomePreviewConfig] = useState<WelcomeImageConfig | null>(null);
  const [partnerEventsModalOpen, setPartnerEventsModalOpen] = useState<boolean>(false);

  // クラウド同期状態（特定の合言葉が入力された場合のみ共有同期が有効になる）
  const [savedSharedKeyword, setSavedSharedKeywordState] = useState<string | null>(() => getSavedSharedKeyword());
  const [sharedKeywordModalOpen, setSharedKeywordModalOpen] = useState<boolean>(false);
  const [savedPassHash, setSavedPassHashState] = useState<string | null>(null);
  const [sessionPassword, setSessionPassword] = useState<string>('');
  const [syncConfig, setSyncConfig] = useState<CloudSyncConfig>(() => loadSyncConfig());
  const [gcalSyncConfig, setGcalSyncConfig] = useState<GoogleCalendarSyncConfig>(() =>
    loadGoogleCalendarSyncConfig()
  );
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const activeSyncCountRef = useRef<number>(0);
  const beginSync = useCallback(() => {
    activeSyncCountRef.current += 1;
    setIsSyncing(true);
  }, []);
  const endSync = useCallback(() => {
    activeSyncCountRef.current = Math.max(0, activeSyncCountRef.current - 1);
    if (activeSyncCountRef.current === 0) {
      setIsSyncing(false);
    }
  }, []);

  // トースト通知メッセージ
  const [toastText, setToastText] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastText(msg);
  }, []);

  useEffect(() => {
    if (!toastText) return;
    const timer = setTimeout(() => setToastText(null), 2400);
    return () => clearTimeout(timer);
  }, [toastText]);

  // 📱 スマホの戻る操作（Androidの戻るボタン / iPhoneの画面端スワイプ戻る）でアプリが終了せずモーダルやドロワーが閉じるようにするHistory API連動ナビゲーション
  const dayDetailOpenRef = useRef(dayDetailOpen);
  const settingsOpenRef = useRef(settingsOpen);
  const shiftManagerOpenRef = useRef(shiftManagerOpen);
  const categoryManagerOpenRef = useRef(categoryManagerOpen);
  const imageOcrOpenRef = useRef(imageOcrOpen);
  const voiceModalOpenRef = useRef(voiceModalOpen);
  const widgetGuideOpenRef = useRef(widgetGuideOpen);
  const shiftExportOpenRef = useRef(shiftExportOpen);
  const taskManagerOpenRef = useRef(taskManagerOpen);
  const shoppingListOpenRef = useRef(shoppingListOpen);
  const searchModalOpenRef = useRef(searchModalOpen);
  const welcomeModalOpenRef = useRef(welcomeModalOpen);
  const sharedKeywordModalOpenRef = useRef(sharedKeywordModalOpen);
  const partnerEventsModalOpenRef = useRef(partnerEventsModalOpen);
  const stampDrawerOpenRef = useRef(stampDrawerOpen);
  const isWidgetModeRef = useRef(isWidgetMode);
  const lastBackPressTimeRef = useRef<number>(0);
  const pendingInternalBackCountRef = useRef<number>(0);

  useEffect(() => { dayDetailOpenRef.current = dayDetailOpen; }, [dayDetailOpen]);
  useEffect(() => { settingsOpenRef.current = settingsOpen; }, [settingsOpen]);
  useEffect(() => { shiftManagerOpenRef.current = shiftManagerOpen; }, [shiftManagerOpen]);
  useEffect(() => { categoryManagerOpenRef.current = categoryManagerOpen; }, [categoryManagerOpen]);
  useEffect(() => { imageOcrOpenRef.current = imageOcrOpen; }, [imageOcrOpen]);
  useEffect(() => { voiceModalOpenRef.current = voiceModalOpen; }, [voiceModalOpen]);
  useEffect(() => { widgetGuideOpenRef.current = widgetGuideOpen; }, [widgetGuideOpen]);
  useEffect(() => { shiftExportOpenRef.current = shiftExportOpen; }, [shiftExportOpen]);
  useEffect(() => { taskManagerOpenRef.current = taskManagerOpen; }, [taskManagerOpen]);
  useEffect(() => { shoppingListOpenRef.current = shoppingListOpen; }, [shoppingListOpen]);
  useEffect(() => { searchModalOpenRef.current = searchModalOpen; }, [searchModalOpen]);
  useEffect(() => { welcomeModalOpenRef.current = welcomeModalOpen; }, [welcomeModalOpen]);
  useEffect(() => { sharedKeywordModalOpenRef.current = sharedKeywordModalOpen; }, [sharedKeywordModalOpen]);
  useEffect(() => { partnerEventsModalOpenRef.current = partnerEventsModalOpen; }, [partnerEventsModalOpen]);
  useEffect(() => { stampDrawerOpenRef.current = stampDrawerOpen; }, [stampDrawerOpen]);
  useEffect(() => { isWidgetModeRef.current = isWidgetMode; }, [isWidgetMode]);

  // 新しいモーダルや画面レイヤーを開く際に履歴を1つ進める
  const pushNavLayer = useCallback((layerName: string) => {
    try {
      window.history.pushState({ futarical_layer: layerName, time: Date.now() }, '');
    } catch {
      // ignore
    }
  }, []);

  // 現在のモーダルから別のモーダルへ遷移する際に履歴を置き換える
  const replaceNavLayer = useCallback((layerName: string) => {
    try {
      window.history.replaceState({ futarical_layer: layerName, time: Date.now() }, '');
    } catch {
      // ignore
    }
  }, []);

  // UI上の「閉じる / ✕」ボタンを押した時のクローズ処理（履歴スタックも正常に巻き戻す）
  const closeNavLayer = useCallback((closeAction: () => void) => {
    closeAction();
    try {
      if (window.history.state && window.history.state.futarical_layer) {
        pendingInternalBackCountRef.current += 1;
        window.history.back();
      }
    } catch {
      // ignore
    }
  }, []);

  // モーダル・ドロワー・画面の開閉ラッパー関数
  const openDayDetailModal = useCallback(
    (dateStr: string, directEventForm = false) => {
      setSelectedDate(dateStr);
      const [ny, nm] = dateStr.split('-').map(Number);
      setYear(ny);
      setMonth(nm);
      setOpenEventFormDirectly(directEventForm);
      setDayDetailOpen(true);
      pushNavLayer('dayDetail');
    },
    [pushNavLayer]
  );

  const openSettingsModal = useCallback(() => {
    setSettingsOpen(true);
    pushNavLayer('settings');
  }, [pushNavLayer]);

  const openShiftManagerModal = useCallback(
    (partnerId?: PartnerId) => {
      setShiftManagerPartner(partnerId || activePartner);
      setShiftManagerOpen(true);
      pushNavLayer('shiftManager');
    },
    [activePartner, pushNavLayer]
  );

  const openCategoryManagerModal = useCallback(() => {
    setCategoryManagerOpen(true);
    pushNavLayer('categoryManager');
  }, [pushNavLayer]);

  const openImageOcrModal = useCallback(() => {
    setImageOcrOpen(true);
    pushNavLayer('imageOcr');
  }, [pushNavLayer]);

  const openVoiceModal = useCallback(
    (dateStr?: string) => {
      if (dateStr) setSelectedDate(dateStr);
      setVoiceModalOpen(true);
      pushNavLayer('voice');
    },
    [pushNavLayer]
  );

  const openWidgetGuideModal = useCallback(() => {
    setWidgetGuideOpen(true);
    pushNavLayer('widgetGuide');
  }, [pushNavLayer]);

  const openShiftExportModal = useCallback(
    (defaultMode?: ExportPartnerMode) => {
      if (defaultMode) setShiftExportMode(defaultMode);
      setShiftExportOpen(true);
      pushNavLayer('shiftExport');
    },
    [pushNavLayer]
  );

  const openStampDrawer = useCallback(() => {
    setStampDrawerOpen(true);
    pushNavLayer('stampDrawer');
  }, [pushNavLayer]);

  const openTaskManagerModal = useCallback(() => {
    setTaskManagerOpen(true);
    pushNavLayer('taskManager');
  }, [pushNavLayer]);

  const openShoppingListModal = useCallback(() => {
    setShoppingListOpen(true);
    pushNavLayer('shoppingList');
  }, [pushNavLayer]);

  const openSearchModal = useCallback(() => {
    setSearchModalOpen(true);
    pushNavLayer('search');
  }, [pushNavLayer]);

  const openWelcomeModal = useCallback(() => {
    setWelcomePreviewConfig(null);
    setWelcomeModalOpen(true);
    pushNavLayer('welcomeModal');
  }, [pushNavLayer]);

  const openSharedKeywordModal = useCallback(() => {
    setSharedKeywordModalOpen(true);
    pushNavLayer('sharedKeyword');
  }, [pushNavLayer]);

  const openPartnerEventsModal = useCallback(() => {
    setPartnerEventsModalOpen(true);
    pushNavLayer('partnerEvents');
  }, [pushNavLayer]);

  const enterCalendarMode = useCallback(() => {
    closeNavLayer(() => setIsWidgetMode(false));
  }, [closeNavLayer]);

  // Android戻るボタン／iPhone戻るスワイプ（popstate）のインターセプト処理
  useEffect(() => {
    try {
      window.history.replaceState({ futarical_root: true }, '');
      window.history.pushState({ futarical_home: true }, '');
    } catch {
      // ignore
    }

    const handlePopState = () => {
      // 内部の✕ボタン等でhistory.back()が呼ばれた場合はhandlePopStateの処理をスキップ
      if (pendingInternalBackCountRef.current > 0) {
        pendingInternalBackCountRef.current -= 1;
        return;
      }

      // 1. 最前面のモーダルを1つだけ閉じる
      if (sharedKeywordModalOpenRef.current) {
        setSharedKeywordModalOpen(false);
        return;
      }
      if (welcomeModalOpenRef.current) {
        setWelcomeModalOpen(false);
        setWelcomePreviewConfig(null);
        return;
      }
      if (voiceModalOpenRef.current) {
        setVoiceModalOpen(false);
        return;
      }
      if (shiftManagerOpenRef.current) {
        setShiftManagerOpen(false);
        return;
      }
      if (categoryManagerOpenRef.current) {
        setCategoryManagerOpen(false);
        return;
      }
      if (imageOcrOpenRef.current) {
        setImageOcrOpen(false);
        return;
      }
      if (widgetGuideOpenRef.current) {
        setWidgetGuideOpen(false);
        return;
      }
      if (shiftExportOpenRef.current) {
        setShiftExportOpen(false);
        return;
      }
      if (taskManagerOpenRef.current) {
        setTaskManagerOpen(false);
        return;
      }
      if (shoppingListOpenRef.current) {
        setShoppingListOpen(false);
        return;
      }
      if (searchModalOpenRef.current) {
        setSearchModalOpen(false);
        return;
      }
      if (settingsOpenRef.current) {
        setSettingsOpen(false);
        return;
      }
      if (dayDetailOpenRef.current) {
        setDayDetailOpen(false);
        setOpenEventFormDirectly(false);
        return;
      }
      if (partnerEventsModalOpenRef.current) {
        setPartnerEventsModalOpen(false);
        return;
      }

      // 2. もしシフト入力ドロワーが開いていれば閉じる
      if (stampDrawerOpenRef.current) {
        setStampDrawerOpen(false);
        return;
      }

      // 3. もしウィジェット画面（isWidgetMode）ならカレンダー画面に戻る
      if (isWidgetModeRef.current) {
        setIsWidgetMode(false);
        return;
      }

      // 4. ホーム画面での誤終了防止（2度押し離脱ガード）
      const now = Date.now();
      if (now - lastBackPressTimeRef.current < 2000) {
        // 2秒以内に再度戻るが押されたらブラウザ履歴に従って終了
        window.history.back();
      } else {
        lastBackPressTimeRef.current = now;
        showToast('💡 もう一度「戻る」を押すとアプリを終了します');
        try {
          window.history.pushState({ futarical_home: true }, '');
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [showToast]);

  // 初回ロード（IndexedDB / localStorage から復元＋夫の12種シフトプリセット＆妻の空リスト自動適用＋#key招待リンク自動解除）
  useEffect(() => {
    let mounted = true;

    // 1. URLハッシュに #key=... が含まれていれば、パートナー招待リンクとして自動ロック解除＆保存しURL欄から消去
    let inviteKeyFromHash = '';
    if (window.location.hash.startsWith('#key=')) {
      try {
        inviteKeyFromHash = decodeURIComponent(window.location.hash.slice(5)).trim();
        window.history.replaceState(
          window.history.state,
          '',
          window.location.pathname + window.location.search
        );
      } catch {
        // ignore
      }
    }

    loadLocalStore().then(async (loaded) => {
      if (!mounted) return;

      // ご要望：「パスワードロック機能いらないや」を自動適用（既存のロックハッシュをクリア）
      const DISABLE_PASSCODE_FLAG = 'paircal_disable_passcode_lock_20261104_v1';
      if (localStorage.getItem(DISABLE_PASSCODE_FLAG) !== '1') {
        localStorage.removeItem('futarical_pass_hash_v1');
        setSavedPassHash(null);
        setSavedPassHashState(null);
        localStorage.setItem(DISABLE_PASSCODE_FLAG, '1');
      }

      let activeSessionPass = '';
      if (inviteKeyFromHash && inviteKeyFromHash.length >= 4) {
        setSessionPassword(inviteKeyFromHash);
        activeSessionPass = inviteKeyFromHash;
      }

      // ご要望：「既存の予定データとシフトデータを削除しておいてほしい」を自動適用
      const CLEAR_SHIFTS_AND_EVENTS_FLAG = 'futarical_clear_all_shifts_and_events_20261103_v2';
      const shouldClearAll = localStorage.getItem(CLEAR_SHIFTS_AND_EVENTS_FLAG) !== '1';

      // ご要望：「夫の方の12種の勤務リストを登録し、妻の方は空にしておく」を自動適用
      const HUSBAND_12_SHIFTS_FLAG = 'futarical_husband_shifts_preset_20261104_v4';
      const shouldApplyHusband12Presets =
        localStorage.getItem(HUSBAND_12_SHIFTS_FLAG) !== '1';

      // 添付の2026年11月ナスカレ勤務表（30日分）を自動適用
      const NURSECAL_2026_11_FLAG = 'futarical_nursecal_202611_preset_v1';
      const shouldApplyNursecal202611 =
        localStorage.getItem(NURSECAL_2026_11_FLAG) !== '1';

      // ご要望：「さやの方のシフト入力テンプレ（10種＋休み・有休）」を自動適用
      const SAYA_10_SHIFTS_FLAG = 'paircal_saya_shifts_preset_20261104_v2';
      const shouldApplySayaPresets =
        localStorage.getItem(SAYA_10_SHIFTS_FLAG) !== '1';

      // ご要望：「ゆうと側の勤務表だけ全部消す＆ゆうと側の勤務簡単入力リストも消す（さや側は触らない）」を自動適用
      const CLEAR_YUUTO_SHIFTS_AND_STAMPS_FLAG =
        'paircal_clear_yuuto_shifts_and_stamps_20261115_v1';
      const shouldClearYuutoShiftsAndStamps =
        localStorage.getItem(CLEAR_YUUTO_SHIFTS_AND_STAMPS_FLAG) !== '1';

      const cleanedLoadedStamps = (loaded.stamps || [])
        .filter((s) => s.type === 'shift' && !LEGACY_DEFAULT_STAMP_IDS.has(s.id))
        .map((s) => ({ ...s, partnerId: s.partnerId || 'partnerA' }));

      // 既存のスタンプデータがある場合はユーザーのカスタム編集・アイコンを最優先で維持！
      let nextStamps =
        cleanedLoadedStamps.length > 0
          ? cleanedLoadedStamps
          : [...DEFAULT_STAMP_PRESETS];

      if (shouldClearYuutoShiftsAndStamps) {
        // ゆうと側（partnerA）の勤務簡単入力リストのみ削除し、さや側（partnerB）はそのまま保持
        nextStamps = nextStamps.filter((s) => s.partnerId === 'partnerB');
      }

      let nextMetadata = loaded.metadata;
      if (shouldApplySayaPresets && !nextStamps.some((s) => s.partnerId === 'partnerB')) {
        // さや（partnerB）のスタンプが未登録の場合のみ初期テンプレを投入
        const nonPartnerBStamps = nextStamps.filter((s) => s.partnerId !== 'partnerB');
        nextStamps = [...nonPartnerBStamps, ...SAYA_DEFAULT_STAMPS];
      }

      if (nextMetadata?.partners?.partnerB?.name === '妻') {
        nextMetadata = {
          ...nextMetadata,
          partners: {
            ...nextMetadata.partners,
            partnerB: {
              ...nextMetadata.partners.partnerB,
              name: 'さや',
            },
          },
        };
      }

      // ご要望：「夫→ゆうとに名前変更」を自動適用
      const YUUTO_NAME_FLAG = 'paircal_yuuto_name_preset_20261105_v1';
      let hasRenamedToYuuto = false;
      if (localStorage.getItem(YUUTO_NAME_FLAG) !== '1') {
        if (!nextMetadata?.partners?.partnerA?.name || nextMetadata.partners.partnerA.name === '夫') {
          nextMetadata = {
            ...nextMetadata,
            partners: {
              ...nextMetadata.partners,
              partnerA: {
                ...nextMetadata.partners.partnerA,
                name: 'ゆうと',
              },
            },
          };
          hasRenamedToYuuto = true;
        }
        localStorage.setItem(YUUTO_NAME_FLAG, '1');
      }

      // カテゴリ名の「夫予定」も「ゆうと予定」に自動追従
      const nextCategories = (loaded.categories && loaded.categories.length > 0
        ? loaded.categories
        : DEFAULT_CATEGORIES
      ).map((cat) => {
        if (cat.id === 'partnerA' && (cat.label === '夫予定' || cat.shortLabel === '夫予定')) {
          return {
            ...cat,
            label: 'ゆうと予定',
            shortLabel: 'ゆうと予定',
          };
        }
        return cat;
      });

      const isFreshEmptyStore =
        Object.keys(loaded.shifts || {}).length === 0 &&
        Object.keys(loaded.events || {}).length === 0;
      const baseShifts = shouldClearAll ? {} : loaded.shifts || {};
      // ゆうと側シフト削除フラグと同時に立つ新規端末では、2026年11月シフトを一時生成して最新トゥームストーン化しない
      const nextShiftsRaw =
        shouldApplyNursecal202611 && !shouldClearYuutoShiftsAndStamps
          ? { ...baseShifts, ...createUploaded2026NovShifts('partnerA', nextStamps) }
          : baseShifts;

      // 過去の二重登録バグの修復 ＆ 未来日の残業・休日出勤をすべて固定で仮予定に補正
      let shiftsRepaired = false;
      const nextShifts = { ...nextShiftsRaw };
      const todayStr = getLocalTodayStr();
      for (const [k, s] of Object.entries(nextShifts)) {
        if (!s || s.deletedAt) continue;
        const otMin = getShiftOvertimeMinutes(s);
        const hwMin = getShiftHolidayWorkMinutes(s);
        let modified = false;
        let patched = { ...s };

        if (hwMin > 0 && otMin > 0) {
          // 休出フラグまたは同額重複の場合は休出として残業を0にリセット
          patched = {
            ...patched,
            isHolidayWork: true,
            overtimeMinutes: 0,
            overtimeHours: 0,
            overtimeStartTime: undefined,
            overtimeEndTime: undefined,
          };
          modified = true;
        }

        // 💡 ユーザー要望：未来日（今日より後）に入っている残業・休日出勤は、固定で仮予定（未確定）に補正
        if (s.date > todayStr) {
          const hasOt = (patched.overtimeMinutes && patched.overtimeMinutes > 0) || (patched.overtimeHours && patched.overtimeHours > 0);
          const hasHw = patched.isHolidayWork || (patched.holidayWorkMinutes && patched.holidayWorkMinutes > 0) || (patched.holidayWorkHours && patched.holidayWorkHours > 0) || patched.stampId === 'shift_hol_work';

          if (hasOt && !patched.isTentativeOvertime) {
            patched.isTentativeOvertime = true;
            patched.overtimeStatus = 'tentative';
            modified = true;
          }
          if (hasHw && !patched.isTentativeHolidayWork) {
            patched.isTentativeHolidayWork = true;
            patched.holidayWorkStatus = 'tentative';
            modified = true;
          }
        }

        if (modified) {
          patched.updatedAt = new Date().toISOString();
          nextShifts[k] = patched;
          shiftsRepaired = true;
        }
      }

      const nowIso = new Date().toISOString();

      // ご要望：ゆうと側（partnerA）の勤務表（シフトデータ）だけすべて論理削除し、さや側（partnerB）は一切触らない
      // （新規端末の空ストアではトゥームストーンを作らず、クラウド上の既存シフトを保護する）
      let didTombstoneYuutoShifts = false;
      if (shouldClearYuutoShiftsAndStamps && !isFreshEmptyStore) {
        for (const [k, s] of Object.entries(nextShifts)) {
          if (!s || s.deletedAt) continue;
          if (s.partnerId === 'partnerA' || k.endsWith('_partnerA')) {
            nextShifts[k] = {
              ...s,
              overtimeMinutes: 0,
              overtimeHours: 0,
              holidayWorkMinutes: 0,
              holidayWorkHours: 0,
              isHolidayWork: false,
              subStampId: undefined,
              subCustomLabel: undefined,
              updatedAt: nowIso,
              deletedAt: nowIso,
            };
            didTombstoneYuutoShifts = true;
          }
        }
      }

      const hasAnyPresetChange =
        shouldApplyHusband12Presets ||
        (shouldApplyNursecal202611 && !shouldClearYuutoShiftsAndStamps) ||
        shouldApplySayaPresets ||
        didTombstoneYuutoShifts ||
        hasRenamedToYuuto ||
        shiftsRepaired;

      const rawInitialStore: CalendarDataStore = {
        ...loaded,
        metadata: nextMetadata || loaded.metadata,
        shifts: nextShifts,
        events: shouldClearAll ? {} : loaded.events || {},
        daySupports: shouldClearAll ? {} : loaded.daySupports || {},
        categories: nextCategories,
        stamps: nextStamps,
        updatedAt:
          hasAnyPresetChange && !isFreshEmptyStore
            ? nowIso
            : loaded.updatedAt || (isFreshEmptyStore ? '' : nowIso),
      };
      const rolledInitial = rolloverUnfinishedShoppingTasks(rawInitialStore);
      const nextStore = rolledInitial.nextStore;
      const didRolloverOnLoad = rolledInitial.rolledCount > 0;

      if (shouldClearAll) {
        localStorage.setItem(CLEAR_SHIFTS_AND_EVENTS_FLAG, '1');
      }
      if (shouldApplyHusband12Presets) {
        localStorage.setItem(HUSBAND_12_SHIFTS_FLAG, '1');
      }
      if (shouldApplyNursecal202611) {
        localStorage.setItem(NURSECAL_2026_11_FLAG, '1');
      }
      if (shouldApplySayaPresets) {
        localStorage.setItem(SAYA_10_SHIFTS_FLAG, '1');
      }
      if (shouldClearYuutoShiftsAndStamps) {
        localStorage.setItem(CLEAR_YUUTO_SHIFTS_AND_STAMPS_FLAG, '1');
      }
      // 🔑 共有キーワード（合言葉）の認証状態をチェック
      let currentKeyword = getSavedSharedKeyword();
      if (!currentKeyword && inviteKeyFromHash && isSharedKeywordValid(inviteKeyFromHash)) {
        setSavedSharedKeyword(inviteKeyFromHash);
        currentKeyword = inviteKeyFromHash;
      }
      setSavedSharedKeywordState(currentKeyword);

      // 合言葉が未入力の場合（初回起動・未共有端末）もローカル保存済みの予定・シフトは保持したまま起動
      if (!currentKeyword) {
        if (shouldClearAll || hasAnyPresetChange || didRolloverOnLoad) {
          await saveLocalStore(nextStore, activeSessionPass || undefined);
        }
        setStore(nextStore);
        const guestGcalCfg = loadGoogleCalendarSyncConfig(
          nextStore.metadata?.googleCalendarSyncConfig
        );
        setGcalSyncConfig(guestGcalCfg);
        setIsLoaded(true);
        // 初回ロード完了後にふんわり合言葉入力モーダルを開く
        setTimeout(() => {
          if (mounted) {
            openSharedKeywordModal();
          }
        }, 350);
        return;
      }

      if (shouldClearAll || hasAnyPresetChange || didRolloverOnLoad) {
        await saveLocalStore(nextStore, activeSessionPass || undefined);
      }

      // 🛡️ 起動時自動バックアップ（同期で万が一消えても復元できるようローカル保存）
      void saveLocalBackupSnapshot(nextStore, '起動時自動', { minIntervalMs: 30 * 60 * 1000 });

      setStore(nextStore);
      const initialGcalCfg = loadGoogleCalendarSyncConfig(
        nextStore.metadata?.googleCalendarSyncConfig
      );
      setGcalSyncConfig(initialGcalCfg);
      setIsLoaded(true);

      // 合言葉認証済みの端末のみクラウドから最新データを自動マージ取得 ＋ Googleカレンダー双方向同期
      const initialCfg = loadSyncConfig();
      setSyncConfig(initialCfg);
      let currentWorkingStore = nextStore;
      if (initialCfg.enabled && initialCfg.githubToken && !cloudSyncInFlightRef.current) {
        cloudSyncInFlightRef.current = true;
        beginSync();
        try {
          const { mergedStore } = await syncWithGitHub(
            nextStore,
            initialCfg,
            activeSessionPass || undefined
          );
          if (mounted) {
            // 起動中の操作で入力されたシフト等を上書きしないよう、最新の latestStoreRef.current と差分マージ＋未完了買い物タスクの翌日自動繰越
            const rawMerged = mergeCalendarStores(latestStoreRef.current, mergedStore);
            currentWorkingStore = rolloverUnfinishedShoppingTasks(rawMerged).nextStore;
            setStore(currentWorkingStore);
            await saveLocalStore(currentWorkingStore, activeSessionPass || undefined);
            if (currentWorkingStore.metadata?.googleCalendarSyncConfig) {
              const mergedGcalCfg = loadGoogleCalendarSyncConfig(
                currentWorkingStore.metadata.googleCalendarSyncConfig
              );
              setGcalSyncConfig(mergedGcalCfg);
              saveGoogleCalendarSyncConfig(mergedGcalCfg);
            }
          }
        } catch {
          // オフライン時はローカルデータを維持
        } finally {
          cloudSyncInFlightRef.current = false;
          endSync();
          if (mounted && cloudSyncPendingRef.current) {
            cloudSyncPendingRef.current = false;
            setTimeout(() => {
              void runSerializedCloudSyncRef.current();
            }, 250);
          }
        }
      }

      // 🔄 起動時にGoogleカレンダー＆Geminiの予定も自動で双方向同期
      const activeGcalCfg = loadGoogleCalendarSyncConfig(
        currentWorkingStore.metadata?.googleCalendarSyncConfig
      );
      if (
        mounted &&
        activeGcalCfg.enabled &&
        activeGcalCfg.autoSync &&
        (activeGcalCfg.partnerAGasUrl || activeGcalCfg.partnerBGasUrl) &&
        !gcalSyncInFlightRef.current
      ) {
        gcalSyncInFlightRef.current = true;
        beginSync();
        try {
          const gcalRes = await syncWithGoogleCalendar(
            latestStoreRef.current,
            activeGcalCfg,
            getActivePartnerId()
          );
          if (mounted) {
            // Googleカレンダー同期中に入力されたシフト等を絶対に消さないよう最新ストアとマージ
            const safeAfterGcal = mergeCalendarStores(latestStoreRef.current, gcalRes.nextStore);
            setStore(safeAfterGcal);
            if (safeAfterGcal.metadata?.googleCalendarSyncConfig) {
              setGcalSyncConfig(safeAfterGcal.metadata.googleCalendarSyncConfig);
            }
            await saveLocalStore(safeAfterGcal, activeSessionPass || undefined);
            lastFocusGoogleSyncAtRef.current = Date.now();
            if (gcalRes.needsMirrorFollowUp) {
              gcalSyncPendingRef.current = true;
            }
            if (
              (gcalRes.importedCount > 0 || gcalRes.updatedCount > 0 || gcalRes.pushedCount > 0) &&
              initialCfg.enabled &&
              initialCfg.githubToken &&
              !cloudSyncInFlightRef.current
            ) {
              cloudSyncInFlightRef.current = true;
              try {
                const { mergedStore } = await syncWithGitHub(
                  latestStoreRef.current,
                  initialCfg,
                  activeSessionPass || undefined
                );
                if (mounted) {
                  const safeCloudAfterGcal = mergeCalendarStores(latestStoreRef.current, mergedStore);
                  setStore(safeCloudAfterGcal);
                  await saveLocalStore(safeCloudAfterGcal, activeSessionPass || undefined);
                  if (safeCloudAfterGcal.metadata?.googleCalendarSyncConfig) {
                    const mergedGcalCfg = loadGoogleCalendarSyncConfig(
                      safeCloudAfterGcal.metadata.googleCalendarSyncConfig
                    );
                    setGcalSyncConfig(mergedGcalCfg);
                    saveGoogleCalendarSyncConfig(mergedGcalCfg);
                  }
                }
              } catch {
                // ignore
              } finally {
                cloudSyncInFlightRef.current = false;
                if (mounted && cloudSyncPendingRef.current) {
                  cloudSyncPendingRef.current = false;
                  setTimeout(() => {
                    void runSerializedCloudSyncRef.current();
                  }, 250);
                }
              }
            }
          }
        } catch {
          // ignore background gcal error on startup
        } finally {
          gcalSyncInFlightRef.current = false;
          endSync();
          if (mounted && gcalSyncPendingRef.current) {
            gcalSyncPendingRef.current = false;
            setTimeout(() => {
              void runSerializedGoogleSyncRef.current();
            }, 300);
          }
        }
      }
    }).catch((err) => {
      console.error('Failed to load local store:', err);
      if (mounted) {
        setStore(createInitialDataStore());
        setIsLoaded(true);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // 📸 起動時のお気に入り写真・今日の予定＆やることリスト ポップアップ自動表示
  const hasCheckedWelcomeLaunchRef = useRef(false);
  useEffect(() => {
    if (!isLoaded || !savedSharedKeyword || hasCheckedWelcomeLaunchRef.current) return;
    hasCheckedWelcomeLaunchRef.current = true;

    const welcomeCfg = store.metadata?.welcomeImageConfig;
    const isWelcomeEnabled = welcomeCfg ? welcomeCfg.enabled : true;
    if (isWelcomeEnabled) {
      const todayStr = getLocalTodayStr();
      const shouldShow =
        welcomeCfg?.mode === 'always' || welcomeCfg?.lastShownDate !== todayStr;
      if (shouldShow) {
        openWelcomeModal();
      }
    }
  }, [isLoaded, savedSharedKeyword, store.metadata?.welcomeImageConfig, openWelcomeModal]);

  // 連続シフト入力・連続タスク完了時などに古い通信レスポンスが新しい操作を上書きしないための直列化＆デバウンス同期キュー
  const cloudSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cloudSyncInFlightRef = useRef<boolean>(false);
  const cloudSyncPendingRef = useRef<boolean>(false);
  const gcalSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gcalSyncInFlightRef = useRef<boolean>(false);
  const gcalSyncPendingRef = useRef<boolean>(false);
  const mirrorFollowUpUsedRef = useRef<boolean>(false);
  const runSerializedCloudSyncRef = useRef<() => Promise<void>>(async () => {});
  const runSerializedGoogleSyncRef = useRef<(tasksOnly?: boolean) => Promise<void>>(async () => {});
  const gcalSyncPendingTasksOnlyRef = useRef<boolean>(false);
  const shiftPushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFocusGoogleSyncAtRef = useRef<number>(Date.now());

  useEffect(() => {
    return () => {
      if (cloudSyncTimerRef.current) clearTimeout(cloudSyncTimerRef.current);
      if (gcalSyncTimerRef.current) clearTimeout(gcalSyncTimerRef.current);
      if (shiftPushTimerRef.current) clearTimeout(shiftPushTimerRef.current);
    };
  }, []);

  const runSerializedCloudSync = useCallback(async () => {
    if (!syncConfig.enabled || !syncConfig.autoSync || !syncConfig.githubToken) return;
    if (cloudSyncInFlightRef.current) {
      cloudSyncPendingRef.current = true;
      return;
    }

    cloudSyncInFlightRef.current = true;
    cloudSyncPendingRef.current = false;
    beginSync();

    try {
      const snapshotBeforeSync = latestStoreRef.current;
      const { mergedStore } = await syncWithGitHub(snapshotBeforeSync, syncConfig, sessionPassword);

      // 通信中に入力された最新のシフト・予定（latestStoreRef.current）を最優先でマージし、古いレスポンスで絶対に上書きしない！
      const finalMerged = mergeCalendarStores(latestStoreRef.current, mergedStore);
      setStore(finalMerged);
      await saveLocalStore(finalMerged, sessionPassword || undefined);
      if (finalMerged.metadata?.googleCalendarSyncConfig) {
        const mergedGcalCfg = loadGoogleCalendarSyncConfig(
          finalMerged.metadata.googleCalendarSyncConfig
        );
        setGcalSyncConfig(mergedGcalCfg);
        saveGoogleCalendarSyncConfig(mergedGcalCfg);
      }
      // 相手端末で完了・編集・削除された未同期の買い物／タスクがクラウドから届いた場合、Google ToDo側にも追従反映する（無限ループ防止の15秒クールダウン付き）
      const hasUnpushedTaskFromPartner = Object.values(finalMerged.events || {}).some((ev) => {
        if (!ev || !ev.isTask || ev.googleTaskSynced !== false) return false;
        if (ev.deletedAt) {
          return Boolean(
            ev.googleTaskId || (ev.googleTaskIds && Object.keys(ev.googleTaskIds).length > 0)
          );
        }
        return true;
      });
      if (
        hasUnpushedTaskFromPartner &&
        !gcalSyncInFlightRef.current &&
        Date.now() - lastFocusGoogleSyncAtRef.current > 15_000
      ) {
        if (gcalSyncTimerRef.current) clearTimeout(gcalSyncTimerRef.current);
        gcalSyncTimerRef.current = setTimeout(() => {
          void runSerializedGoogleSyncRef.current(true);
        }, 300);
      }
    } catch {
      // オフライン時はローカル保存を維持
    } finally {
      cloudSyncInFlightRef.current = false;
      endSync();
      // 通信中にさらなるシフト入力等が行われていた場合は、最新状態で追従同期を実行
      if (cloudSyncPendingRef.current) {
        cloudSyncPendingRef.current = false;
        void runSerializedCloudSync();
      }
    }
  }, [beginSync, endSync, sessionPassword, setStore, syncConfig]);

  useEffect(() => {
    runSerializedCloudSyncRef.current = runSerializedCloudSync;
  }, [runSerializedCloudSync]);

  const runSerializedGoogleSync = useCallback(async (tasksOnly = false) => {
    if (gcalSyncInFlightRef.current) {
      gcalSyncPendingRef.current = true;
      // 既にフル同期待ちでなければ tasksOnly を維持、フル同期が要求されたらフルに昇格
      if (!tasksOnly) gcalSyncPendingTasksOnlyRef.current = false;
      return;
    }

    const snapshot = latestStoreRef.current;
    const currentGcalCfg = loadGoogleCalendarSyncConfig(
      snapshot.metadata?.googleCalendarSyncConfig || gcalSyncConfig
    );
    if (
      !currentGcalCfg?.enabled ||
      !currentGcalCfg?.autoSync ||
      (!currentGcalCfg.partnerAGasUrl && !currentGcalCfg.partnerBGasUrl)
    ) {
      return;
    }

    gcalSyncInFlightRef.current = true;
    gcalSyncPendingRef.current = false;
    gcalSyncPendingTasksOnlyRef.current = tasksOnly;
    beginSync();

    try {
      const snapshotAtStart = latestStoreRef.current;
      void saveLocalBackupSnapshot(snapshotAtStart, 'Google同期前自動', {
        minIntervalMs: 10 * 60 * 1000,
      });
      const gcalRes = await syncWithGoogleCalendar(
        snapshotAtStart,
        currentGcalCfg,
        activePartner,
        tasksOnly ? { tasksOnly: true } : undefined
      );
      const latestNow = latestStoreRef.current;
      const safeAfterGcal = mergeCalendarStores(latestNow, gcalRes.nextStore);
      // 通信中（in-flight）にユーザーがローカルで完了・編集・削除したタスク／予定／シフトは絶対に古いGoogle応答で上書きしない
      const reconciledEvents = { ...safeAfterGcal.events };
      const reconciledShifts = { ...safeAfterGcal.shifts };
      let hasInFlightLocalEdit = false;
      for (const [evId, curEv] of Object.entries(latestNow.events || {})) {
        const beforeEv = snapshotAtStart.events?.[evId];
        const changedDuringSync =
          !beforeEv ||
          curEv.updatedAt !== beforeEv.updatedAt ||
          Boolean(curEv.isCompleted) !== Boolean(beforeEv.isCompleted) ||
          Boolean(curEv.deletedAt) !== Boolean(beforeEv.deletedAt);
        if (changedDuringSync) {
          hasInFlightLocalEdit = true;
          const syncedEv = reconciledEvents[evId];
          reconciledEvents[evId] = {
            ...curEv,
            googleTaskId: curEv.googleTaskId || syncedEv?.googleTaskId,
            googleTaskListId: curEv.googleTaskListId || syncedEv?.googleTaskListId,
            googleTaskIds: {
              ...(syncedEv?.googleTaskIds || {}),
              ...(curEv.googleTaskIds || {}),
            },
            googleTaskListIds: {
              ...(syncedEv?.googleTaskListIds || {}),
              ...(curEv.googleTaskListIds || {}),
            },
            googleEventId: curEv.googleEventId || syncedEv?.googleEventId,
            googleEventIds: {
              ...(syncedEv?.googleEventIds || {}),
              ...(curEv.googleEventIds || {}),
            },
            ...(curEv.isTask
              ? { googleTaskSynced: false, googleTaskSyncedBy: undefined }
              : { googleCalSynced: false }),
          };
        }
      }
      for (const [sId, curShift] of Object.entries(latestNow.shifts || {})) {
        const beforeShift = snapshotAtStart.shifts?.[sId];
        const changedDuringSync =
          !beforeShift ||
          curShift.updatedAt !== beforeShift.updatedAt ||
          Boolean(curShift.deletedAt) !== Boolean(beforeShift.deletedAt);
        if (changedDuringSync) {
          hasInFlightLocalEdit = true;
          const syncedShift = reconciledShifts[sId];
          reconciledShifts[sId] = {
            ...curShift,
            googleEventIds: {
              ...(syncedShift?.googleEventIds || {}),
              ...(curShift.googleEventIds || {}),
            },
            googleCalSynced: false,
          };
        }
      }
      if (hasInFlightLocalEdit) {
        gcalSyncPendingRef.current = true;
      }
      if (gcalRes.needsMirrorFollowUp && !mirrorFollowUpUsedRef.current) {
        mirrorFollowUpUsedRef.current = true;
        gcalSyncPendingRef.current = true;
      } else {
        mirrorFollowUpUsedRef.current = false;
      }
      const finalAfterGcal: CalendarDataStore = {
        ...safeAfterGcal,
        events: reconciledEvents,
        shifts: reconciledShifts,
      };
      setStore(finalAfterGcal);
      if (finalAfterGcal.metadata?.googleCalendarSyncConfig) {
        const mergedGcalCfg = loadGoogleCalendarSyncConfig(
          finalAfterGcal.metadata.googleCalendarSyncConfig
        );
        setGcalSyncConfig(mergedGcalCfg);
        saveGoogleCalendarSyncConfig(mergedGcalCfg);
      }
      await saveLocalStore(finalAfterGcal, sessionPassword || undefined);

      if (
        (gcalRes.importedCount > 0 || gcalRes.updatedCount > 0 || gcalRes.pushedCount > 0) &&
        syncConfig.enabled &&
        syncConfig.autoSync &&
        syncConfig.githubToken
      ) {
        if (cloudSyncTimerRef.current) {
          clearTimeout(cloudSyncTimerRef.current);
          cloudSyncTimerRef.current = null;
        }
        void runSerializedCloudSync();
      }
    } catch {
      // Googleカレンダー・Googleタスク通信失敗時もローカル・GitHub同期は継続
    } finally {
      gcalSyncInFlightRef.current = false;
      lastFocusGoogleSyncAtRef.current = Date.now();
      endSync();
      if (gcalSyncPendingRef.current) {
        const nextTasksOnly = gcalSyncPendingTasksOnlyRef.current;
        gcalSyncPendingRef.current = false;
        gcalSyncPendingTasksOnlyRef.current = false;
        void runSerializedGoogleSync(nextTasksOnly);
      }
    }
  }, [
    activePartner,
    beginSync,
    endSync,
    gcalSyncConfig,
    runSerializedCloudSync,
    sessionPassword,
    setStore,
    syncConfig,
  ]);

  // 画面復帰時（アプリを開き直した・別タブから戻ったとき等）に夫婦クラウド同期＋Google同期を即実行
  useEffect(() => {
    runSerializedGoogleSyncRef.current = runSerializedGoogleSync;
  }, [runSerializedGoogleSync]);

  useEffect(() => {
    if (!isLoaded) return;
    const triggerFocusSync = () => {
      const rolled = rolloverUnfinishedShoppingTasks(latestStoreRef.current);
      if (rolled.rolledCount > 0) {
        setStore(rolled.nextStore);
        void saveLocalStore(rolled.nextStore, sessionPassword || undefined);
      }
      const nowMs = Date.now();
      if (nowMs - lastFocusGoogleSyncAtRef.current < 5_000) return;
      lastFocusGoogleSyncAtRef.current = nowMs;
      // 相手の買い物完了・予定追加を最速で受け取るため、必ず夫婦クラウド同期（Gist）も即実行する
      void runSerializedCloudSync();
      void runSerializedGoogleSync();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerFocusSync();
      }
    };
    window.addEventListener('focus', triggerFocusSync);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('focus', triggerFocusSync);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isLoaded, runSerializedCloudSync, runSerializedGoogleSync, sessionPassword, setStore]);

  // 買い物リスト・タスク画面を開いた瞬間に夫婦クラウド＋Google ToDo高速同期（1〜2秒）を同時実行し、別レシピアプリや相手の変更を即反映！
  useEffect(() => {
    if (!isLoaded) return;
    if (shoppingListOpen || taskManagerOpen) {
      void runSerializedCloudSync();
      void runSerializedGoogleSync(true);
    }
  }, [isLoaded, shoppingListOpen, taskManagerOpen, runSerializedCloudSync, runSerializedGoogleSync]);

  // ストア変更時のローカル保存＆自動クラウド同期＆自動Googleカレンダー/タスク双方向同期
  const commitStore = useCallback(
    async (
      nextStore: CalendarDataStore,
      triggerAutoCloud = true,
      triggerGoogleSync = false,
      googleTasksOnly = false
    ) => {
      const stamped: CalendarDataStore = {
        ...nextStore,
        updatedAt: new Date().toISOString(),
      };
      setStore(stamped);
      await saveLocalStore(stamped, sessionPassword || undefined);

      // 1. 予定・タスクの変更時のみGoogleカレンダー＆Googleタスク自動双方向同期（タスク系は200msで高速発火）
      const currentGcalCfg = loadGoogleCalendarSyncConfig(
        stamped.metadata?.googleCalendarSyncConfig || gcalSyncConfig
      );
      if (
        triggerAutoCloud &&
        triggerGoogleSync &&
        currentGcalCfg?.enabled &&
        currentGcalCfg?.autoSync &&
        (currentGcalCfg.partnerAGasUrl || currentGcalCfg.partnerBGasUrl)
      ) {
        if (gcalSyncTimerRef.current) {
          clearTimeout(gcalSyncTimerRef.current);
        }
        gcalSyncTimerRef.current = setTimeout(() => {
          void runSerializedGoogleSync(googleTasksOnly);
        }, googleTasksOnly ? 200 : 450);
      }

      // 2. 夫婦共有クラウド（GitHub Gist/Repo）へデバウンス＆直列化して自動同期
      if (
        triggerAutoCloud &&
        syncConfig.enabled &&
        syncConfig.autoSync &&
        syncConfig.githubToken
      ) {
        if (cloudSyncTimerRef.current) {
          clearTimeout(cloudSyncTimerRef.current);
        }
        cloudSyncTimerRef.current = setTimeout(() => {
          void runSerializedCloudSync();
        }, 650);
      }
    },
    [
      gcalSyncConfig,
      runSerializedCloudSync,
      runSerializedGoogleSync,
      sessionPassword,
      setStore,
      syncConfig,
    ]
  );

  // 🔑 合言葉の検証と共有カレンダー同期開始
  const handleSubmitKeyword = useCallback(
    async (keyword: string): Promise<{ success: boolean; message?: string }> => {
      const isValid = isSharedKeywordValid(keyword);
      if (!isValid) {
        return {
          success: false,
          message: '合言葉が一致しませんでした。正しい合言葉を入力してください。',
        };
      }

      // 合言葉をローカルに保存
      setSavedSharedKeyword(keyword);
      setSavedSharedKeywordState(keyword);

      // クラウド同期設定を有効化
      const nextSyncCfg = loadSyncConfig();
      nextSyncCfg.enabled = true;
      saveSyncConfig(nextSyncCfg);
      setSyncConfig(nextSyncCfg);

      // 直ちにクラウドから最新データを同期ダウンロード（並列競合防止）
      if (cloudSyncInFlightRef.current) {
        cloudSyncPendingRef.current = true;
        showToast('✨ 合言葉が確認できました！同期完了後に最新化します💕');
        return { success: true };
      }
      cloudSyncInFlightRef.current = true;
      beginSync();
      try {
        const { mergedStore } = await syncWithGitHub(
          latestStoreRef.current,
          nextSyncCfg,
          sessionPassword
        );
        const finalStore = mergeCalendarStores(latestStoreRef.current, mergedStore);
        setStore(finalStore);
        if (finalStore.metadata?.googleCalendarSyncConfig) {
          const mergedGcalCfg = loadGoogleCalendarSyncConfig(
            finalStore.metadata.googleCalendarSyncConfig
          );
          setGcalSyncConfig(mergedGcalCfg);
          saveGoogleCalendarSyncConfig(mergedGcalCfg);
        }
        await saveLocalStore(finalStore, sessionPassword || undefined);
        showToast('✨ 合言葉が確認できました！カレンダーの共有を開始しました💕');
        return { success: true };
      } catch (err: any) {
        showToast('⚠️ 同期中に一時的なエラーが発生しました');
        return { success: true };
      } finally {
        cloudSyncInFlightRef.current = false;
        endSync();
      }
    },
    [beginSync, endSync, sessionPassword, setStore, showToast]
  );

  // 🚪 カレンダーの共有を解除（ログアウトしてまっさらな状態に戻す）
  const handleUnshareCalendar = useCallback(async () => {
    if (cloudSyncTimerRef.current) {
      clearTimeout(cloudSyncTimerRef.current);
      cloudSyncTimerRef.current = null;
    }
    if (gcalSyncTimerRef.current) {
      clearTimeout(gcalSyncTimerRef.current);
      gcalSyncTimerRef.current = null;
    }
    cloudSyncPendingRef.current = false;
    gcalSyncPendingRef.current = false;

    setSavedSharedKeyword(null);
    setSavedSharedKeywordState(null);
    const nextSyncCfg = loadSyncConfig();
    nextSyncCfg.enabled = false;
    saveSyncConfig(nextSyncCfg);
    setSyncConfig(nextSyncCfg);

    const freshStore = createInitialDataStore();
    setStore(freshStore);
    await saveLocalStore(freshStore);
    showToast('カレンダーの共有を解除し、まっさらな状態に戻しました🐾');
  }, [showToast]);

  // 選択日を移動し、月が変わればカレンダー表示月も追従させる
  const moveSelectedDate = useCallback((deltaDays: number) => {
    setSelectedDate((prev) => {
      const nextDate = addDaysToDateStr(prev, deltaDays);
      const [ny, nm] = nextDate.split('-').map(Number);
      setYear(ny);
      setMonth(nm);
      return nextDate;
    });
  }, []);

  // 指定日にシフトを登録または消去する（advanceDate=true の場合は翌日へ自動移動、false の場合は同じ日に留まる）
  const handleSetShiftAndAdvance = useCallback(
    (
      dateStr: string,
      partnerId: PartnerId,
      stamp: StampPreset | null,
      advanceDate = true
    ) => {
      const targetDate = dateStr || selectedDateRef.current;
      const curStore = latestStoreRef.current;
      const shiftId = `${targetDate}_${partnerId}`;
      const nowIso = new Date().toISOString();
      const existing = curStore.shifts[shiftId];
      const activeExisting = existing && !existing.deletedAt ? existing : undefined;

      let nextShift: ShiftEntry;
      if (!stamp) {
        nextShift = {
          id: shiftId,
          date: targetDate,
          partnerId,
          stampId: activeExisting?.stampId || '',
          googleEventIds: activeExisting?.googleEventIds,
          googleCalSynced: false,
          createdBy: activePartner,
          createdAt: activeExisting?.createdAt || nowIso,
          updatedAt: nowIso,
          deletedAt: nowIso,
        };
      } else {
        const isHolWorkStamp = Boolean(
          stamp.id === 'shift_hol_work' ||
          stamp.label.includes('休出') ||
          stamp.label.includes('休日出勤')
        );
        const todayStr = getLocalTodayStr();
        const isFutureDate = targetDate > todayStr;
        const existingOtMin = getShiftOvertimeMinutes(activeExisting);
        const existingHwMin = getShiftHolidayWorkMinutes(activeExisting);

        nextShift = {
          ...(activeExisting || {}),
          id: shiftId,
          date: targetDate,
          partnerId,
          stampId: stamp.id,
          customLabel: undefined,
          startTime: stamp.startTime,
          endTime: stamp.endTime,
          isHolidayWork: isHolWorkStamp,
          holidayWorkMinutes: isHolWorkStamp ? (existingHwMin > 0 ? existingHwMin : 240) : 0,
          holidayWorkHours: isHolWorkStamp
            ? Math.round(((existingHwMin > 0 ? existingHwMin : 240) / 60) * 10) / 10
            : 0,
          overtimeMinutes: isHolWorkStamp || stamp.isHoliday ? 0 : existingOtMin,
          overtimeHours:
            isHolWorkStamp || stamp.isHoliday
              ? 0
              : Math.round((existingOtMin / 60) * 10) / 10,
          overtimeStartTime:
            isHolWorkStamp || stamp.isHoliday ? undefined : activeExisting?.overtimeStartTime,
          overtimeEndTime:
            isHolWorkStamp || stamp.isHoliday ? undefined : activeExisting?.overtimeEndTime,
          // 未来日（登録日より後）は固定で仮予定（未確定）にする
          isTentativeHolidayWork: isHolWorkStamp
            ? isFutureDate
              ? true
              : Boolean(activeExisting?.isTentativeHolidayWork)
            : false,
          holidayWorkStatus: isHolWorkStamp
            ? isFutureDate
              ? 'tentative'
              : activeExisting?.holidayWorkStatus || 'confirmed'
            : 'confirmed',
          isTentativeOvertime:
            !isHolWorkStamp && !stamp.isHoliday && existingOtMin > 0
              ? isFutureDate
                ? true
                : Boolean(activeExisting?.isTentativeOvertime)
              : false,
          overtimeStatus:
            !isHolWorkStamp && !stamp.isHoliday && existingOtMin > 0
              ? isFutureDate
                ? 'tentative'
                : activeExisting?.overtimeStatus || 'confirmed'
              : 'confirmed',
          googleCalSynced: false,
          createdBy: activePartner,
          createdAt: activeExisting?.createdAt || nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };
      }

      if (advanceDate) {
        // 連続スタンプモード時は即座に翌日へ移動（高速連打でも確実に次の日へ進むようRefも同期更新）
        const nextDate = addDaysToDateStr(targetDate, 1);
        setSelectedDate(nextDate);
        const [ny, nm] = nextDate.split('-').map(Number);
        setYear(ny);
        setMonth(nm);
      } else {
        const [, m, d] = targetDate.split('-').map(Number);
        showToast(
          stamp
            ? `✨ ${m}/${d} のシフトを「${stamp.label}」に更新しました`
            : `🧹 ${m}/${d} のシフトをクリアしました`
        );
      }

      const nextStore: CalendarDataStore = {
        ...curStore,
        shifts: {
          ...curStore.shifts,
          [shiftId]: nextShift,
        },
      };
      void commitStore(nextStore, true, true);

      // 🔔 シフト更新通知（連続スタンプ連打で何十通も飛ばないよう3秒デバウンスして1通にまとめる）
      if (shiftPushTimerRef.current) {
        clearTimeout(shiftPushTimerRef.current);
      }
      const [, sm, sd] = targetDate.split('-').map(Number);
      const stampLabel = stamp ? stamp.label : 'シフト解除';
      shiftPushTimerRef.current = setTimeout(() => {
        const latest = latestStoreRef.current;
        const sender = latest.metadata.partners[activePartner];
        void notifyPartnerViaPush({
          config: latest.metadata.pushNotificationConfig,
          senderPartner: activePartner,
          kind: 'shift',
          title: `🗓️ ${sender.avatar} ${sender.name}がシフトを更新`,
          body: `${sm}/${sd} ${stampLabel} など`,
        });
      }, 3000);
    },
    [activePartner, commitStore, setSelectedDate, showToast]
  );

  // 指定日のサブシフト（仕事終わり・休日のバイト）や残業・休日出勤時間を更新（日付は移動しない）
  const handleUpdateShiftDetails = useCallback(
    (dateStr: string, partnerId: PartnerId, patch: Partial<ShiftEntry>) => {
      const curStore = latestStoreRef.current;
      const shiftId = `${dateStr}_${partnerId}`;
      const nowIso = new Date().toISOString();
      const existing = curStore.shifts[shiftId];
      const activeExisting = existing && !existing.deletedAt ? existing : undefined;

      const isPatchHw = Boolean(
        patch.isHolidayWork ||
        (patch.holidayWorkMinutes !== undefined && patch.holidayWorkMinutes > 0) ||
        (patch.holidayWorkHours !== undefined && patch.holidayWorkHours > 0)
      );
      const isPatchOt = Boolean(
        (patch.overtimeMinutes !== undefined && patch.overtimeMinutes > 0) ||
        (patch.overtimeHours !== undefined && patch.overtimeHours > 0)
      );

      // 廃止済みの legacy stampId('shift_hol_work') は使わず、シフト未登録日の休出は customLabel:'休日出勤' として扱う
      const existingStampValid =
        activeExisting?.stampId && activeExisting.stampId !== 'shift_hol_work'
          ? activeExisting.stampId
          : '';
      const defaultStampId = existingStampValid;

      const cleanPatch: Partial<ShiftEntry> = { ...patch };
      if (!existingStampValid && isPatchHw && !activeExisting?.customLabel && !patch.customLabel) {
        cleanPatch.customLabel = '休日出勤';
      }
      if (isPatchHw && patch.overtimeMinutes === undefined) {
        cleanPatch.overtimeMinutes = 0;
        cleanPatch.overtimeHours = 0;
        cleanPatch.overtimeStartTime = undefined;
        cleanPatch.overtimeEndTime = undefined;
      } else if (isPatchOt && patch.holidayWorkMinutes === undefined) {
        cleanPatch.isHolidayWork = false;
        cleanPatch.holidayWorkMinutes = 0;
        cleanPatch.holidayWorkHours = 0;
      }

      const nextShift: ShiftEntry = {
        ...(activeExisting || {
          id: shiftId,
          date: dateStr,
          partnerId,
          stampId: defaultStampId,
          createdBy: activePartner,
          createdAt: nowIso,
        }),
        ...cleanPatch,
        id: shiftId,
        date: dateStr,
        partnerId,
        stampId:
          (cleanPatch.stampId !== undefined ? cleanPatch.stampId : existingStampValid) || '',
        googleCalSynced: false,
        updatedAt: nowIso,
        deletedAt: null,
      };

      // シフト未登録日に休出だけ入れて0分にリセットした場合は、幽霊「シフ」バッジを残さず削除扱いとする
      const isOnlyGhostHolidayWork =
        !nextShift.stampId &&
        (!nextShift.customLabel || nextShift.customLabel === '休日出勤') &&
        getShiftOvertimeMinutes(nextShift) === 0 &&
        getShiftHolidayWorkMinutes(nextShift) === 0 &&
        !nextShift.isHolidayWork &&
        !nextShift.subStampId &&
        !nextShift.subCustomLabel &&
        !nextShift.memo?.trim();
      if (isOnlyGhostHolidayWork) {
        nextShift.deletedAt = nowIso;
        nextShift.customLabel = undefined;
        nextShift.googleCalSynced = false;
      }

      // 💡 ユーザー要望：登録日（今日）より後の未来日の残業・休日出勤は、固定で仮残業（未確定）にする！
      const todayStr = getLocalTodayStr();
      const isFutureDate = dateStr > todayStr;

      if (isFutureDate) {
        if (
          (nextShift.overtimeMinutes && nextShift.overtimeMinutes > 0) ||
          (nextShift.overtimeHours && nextShift.overtimeHours > 0)
        ) {
          nextShift.isTentativeOvertime = true;
          nextShift.overtimeStatus = 'tentative';
        }
        if (
          nextShift.isHolidayWork ||
          (nextShift.holidayWorkMinutes && nextShift.holidayWorkMinutes > 0) ||
          (nextShift.holidayWorkHours && nextShift.holidayWorkHours > 0) ||
          nextShift.stampId === 'shift_hol_work'
        ) {
          nextShift.isTentativeHolidayWork = true;
          nextShift.holidayWorkStatus = 'tentative';
        }
      }

      if (getShiftOvertimeMinutes(nextShift) === 0) {
        nextShift.isTentativeOvertime = false;
        nextShift.overtimeStatus = 'confirmed';
      }
      if (getShiftHolidayWorkMinutes(nextShift) === 0 && !nextShift.isHolidayWork) {
        nextShift.isTentativeHolidayWork = false;
        nextShift.holidayWorkStatus = 'confirmed';
      }

      void commitStore(
        {
          ...curStore,
          shifts: {
            ...curStore.shifts,
            [shiftId]: nextShift,
          },
        },
        true,
        true
      );

      const [, m, d] = dateStr.split('-').map(Number);
      const pName = curStore.metadata.partners[partnerId].name;
      if (
        patch.overtimeMinutes !== undefined ||
        patch.holidayWorkMinutes !== undefined ||
        patch.overtimeHours !== undefined ||
        patch.holidayWorkHours !== undefined
      ) {
        const isHw = Boolean(patch.isHolidayWork || (patch.holidayWorkMinutes || 0) > 0 || (patch.holidayWorkHours || 0) > 0);
        const otMin =
          patch.overtimeMinutes !== undefined
            ? patch.overtimeMinutes
            : patch.overtimeHours !== undefined
            ? Math.round(patch.overtimeHours * 60)
            : 0;
        const hwMin =
          patch.holidayWorkMinutes !== undefined
            ? patch.holidayWorkMinutes
            : patch.holidayWorkHours !== undefined
            ? Math.round(patch.holidayWorkHours * 60)
            : 0;
        const minVal = isHw ? hwMin : otMin;
        const kind = isHw ? '休日出勤' : '残業';
        showToast(
          minVal > 0
            ? `⏱️ ${m}/${d}（${pName}）に${kind} +${minVal}分${minVal >= 60 ? ` (${formatMinutesToJa(minVal)})` : ''} を反映しました！`
            : `⏱️ ${m}/${d}（${pName}）の残業・休出時間を0分にリセットしました`
        );
      } else {
        showToast(`✨ ${m}/${d}（${pName}）のシフト詳細を反映しました！`);
      }
    },
    [activePartner, commitStore, showToast]
  );

  // 翌日以降にアプリを開いたときに実残業・休出時間を確定させるコールバック
  const handleConfirmShiftActual = useCallback(
    (dateStr: string, partnerId: PartnerId, actualMinutes: number, isHolidayWork: boolean) => {
      const shiftId = `${dateStr}_${partnerId}`;
      const existing = latestStoreRef.current.shifts[shiftId];
      if (!existing) return;

      const nowIso = new Date().toISOString();
      const patch: Partial<ShiftEntry> = isHolidayWork
        ? {
            isHolidayWork: actualMinutes > 0,
            isTentativeHolidayWork: false,
            isTentativeOvertime: false,
            holidayWorkStatus: 'confirmed',
            overtimeStatus: 'confirmed',
            holidayWorkMinutes: actualMinutes,
            holidayWorkHours: Math.round((actualMinutes / 60) * 10) / 10,
            overtimeMinutes: 0,
            overtimeHours: 0,
            updatedAt: nowIso,
          }
        : {
            isHolidayWork: false,
            isTentativeHolidayWork: false,
            isTentativeOvertime: false,
            holidayWorkStatus: 'confirmed',
            overtimeStatus: 'confirmed',
            overtimeMinutes: actualMinutes,
            overtimeHours: Math.round((actualMinutes / 60) * 10) / 10,
            holidayWorkMinutes: 0,
            holidayWorkHours: 0,
            updatedAt: nowIso,
          };

      handleUpdateShiftDetails(dateStr, partnerId, patch);
      showToast(
        actualMinutes > 0
          ? `🎉 お疲れさまでした！${isHolidayWork ? '実休日出勤' : '実残業'} ${formatMinutesToJa(actualMinutes)} で確定しました！`
          : `🎉 お疲れさまでした！${isHolidayWork ? '休出なし(0分)' : '残業なし(0分)'}で確定しました！`
      );
    },
    [handleUpdateShiftDetails, showToast]
  );

  // 仮残業のキャンセル（残業なし・0分で完了）
  const handleCancelTentativeShift = useCallback(
    (dateStr: string, partnerId: PartnerId) => {
      const nowIso = new Date().toISOString();
      handleUpdateShiftDetails(dateStr, partnerId, {
        isHolidayWork: false,
        isTentativeHolidayWork: false,
        isTentativeOvertime: false,
        holidayWorkStatus: 'confirmed',
        overtimeStatus: 'confirmed',
        holidayWorkMinutes: 0,
        holidayWorkHours: 0,
        overtimeMinutes: 0,
        overtimeHours: 0,
        updatedAt: nowIso,
      });
      showToast('🎉 お疲れさまでした！残業なしで完了しました🐾');
    },
    [handleUpdateShiftDetails, showToast]
  );

  // AI画像読取やナスカレ連携からの一括シフト＆予定登録
  const handleBulkApplyShiftsAndEvents = useCallback(
    (newShifts: ShiftEntry[], newEvents: ScheduleEvent[], summaryMsg: string) => {
      const curStore = latestStoreRef.current;
      const nextShifts = { ...curStore.shifts };
      const stampLookup = new Map((curStore.stamps || []).map((st) => [st.id, st]));
      for (const s of newShifts) {
        const prev = curStore.shifts[s.id];
        const activePrev = prev && !prev.deletedAt ? prev : undefined;
        const incomingStamp = s.stampId ? stampLookup.get(s.stampId) : undefined;
        const incomingIsHoliday = Boolean(incomingStamp?.isHoliday);
        nextShifts[s.id] = {
          ...(activePrev || {}),
          ...s,
          // スタンプ一致で上書きしたときに以前の古い customLabel が残らないよう明示上書き
          customLabel: s.customLabel !== undefined ? s.customLabel : s.stampId ? undefined : activePrev?.customLabel,
          overtimeMinutes: incomingIsHoliday ? 0 : s.overtimeMinutes ?? activePrev?.overtimeMinutes,
          overtimeHours: incomingIsHoliday ? 0 : s.overtimeHours ?? activePrev?.overtimeHours,
          overtimeStartTime: incomingIsHoliday ? undefined : s.overtimeStartTime ?? activePrev?.overtimeStartTime,
          overtimeEndTime: incomingIsHoliday ? undefined : s.overtimeEndTime ?? activePrev?.overtimeEndTime,
          isTentativeOvertime: incomingIsHoliday ? false : s.isTentativeOvertime ?? activePrev?.isTentativeOvertime,
          overtimeStatus: incomingIsHoliday ? 'confirmed' : s.overtimeStatus ?? activePrev?.overtimeStatus,
          isHolidayWork: incomingIsHoliday ? false : s.isHolidayWork ?? activePrev?.isHolidayWork,
          holidayWorkMinutes: incomingIsHoliday ? 0 : s.holidayWorkMinutes ?? activePrev?.holidayWorkMinutes,
          holidayWorkHours: incomingIsHoliday ? 0 : s.holidayWorkHours ?? activePrev?.holidayWorkHours,
          isTentativeHolidayWork: incomingIsHoliday ? false : s.isTentativeHolidayWork ?? activePrev?.isTentativeHolidayWork,
          holidayWorkStatus: incomingIsHoliday ? 'confirmed' : s.holidayWorkStatus ?? activePrev?.holidayWorkStatus,
          subStampId: s.subStampId ?? activePrev?.subStampId,
          subCustomLabel: s.subCustomLabel ?? activePrev?.subCustomLabel,
          subStartTime: s.subStartTime ?? activePrev?.subStartTime,
          subEndTime: s.subEndTime ?? activePrev?.subEndTime,
          memo: s.memo ?? activePrev?.memo,
        };
      }
      const nextEvents = { ...curStore.events };
      for (const ev of newEvents) {
        nextEvents[ev.id] = ev;
      }
      void commitStore(
        {
          ...curStore,
          shifts: nextShifts,
          events: nextEvents,
        },
        true,
        newEvents.length > 0 || newShifts.length > 0
      );
      showToast(summaryMsg);
    },
    [commitStore, showToast]
  );

  // 日付ごとの「🍳すれ違いサポートアイコン」をON/OFF
  const handleToggleDaySupportBadge = useCallback(
    (dateStr: string, badge: string) => {
      const curStore = latestStoreRef.current;
      const nowIso = new Date().toISOString();
      const existing = curStore.daySupports?.[dateStr];
      const currentBadges = existing?.badges || [];
      const nextBadges = currentBadges.includes(badge)
        ? currentBadges.filter((b) => b !== badge)
        : [...currentBadges, badge];

      const nextStore: CalendarDataStore = {
        ...curStore,
        daySupports: {
          ...(curStore.daySupports || {}),
          [dateStr]: {
            id: `support_${dateStr}`,
            date: dateStr,
            badges: nextBadges,
            updatedBy: activePartner,
            updatedAt: nowIso,
          },
        },
      };
      void commitStore(nextStore);
    },
    [activePartner, commitStore]
  );

  // 月間カレンダーの日付セルを「シングルタップ」した時の処理（その日に選択移動。勝手にスタンプされるバグを完全に防止）
  const handleCellSingleTap = useCallback(
    (dateStr: string) => {
      setSelectedDate(dateStr);
      const [ny, nm, nd] = dateStr.split('-').map(Number);
      if (ny !== year || nm !== month) {
        setYear(ny);
        setMonth(nm);
      }
      if (stampDrawerOpen) {
        showToast(`🎯 ${nm}/${nd} を選択中（下のボタンでシフト入力できます）`);
      }
    },
    [month, showToast, stampDrawerOpen, year]
  );

  // 月間カレンダーの日付セルを「ダブルタップ」した時の処理（TimeTree風：その日のすべての予定を表示）
  const handleCellDoubleTap = useCallback(
    (dateStr: string) => {
      openDayDetailModal(dateStr, false);
    },
    [openDayDetailModal]
  );

  // 右下の「＋」ボタンから選択中の日（または指定日）に予定・タスクを直接追加する処理
  const handleQuickAddForDate = useCallback(
    (dateStr: string) => {
      openDayDetailModal(dateStr, true);
    },
    [openDayDetailModal]
  );

  // 予定・タスクの追加・更新
  const handleSaveEvent = useCallback(
    (ev: ScheduleEvent) => {
      const curStore = latestStoreRef.current;
      const stampedEv: ScheduleEvent = ev.isTask
        ? { ...ev, googleTaskSynced: false, googleTaskSyncedBy: undefined }
        : { ...ev, googleCalSynced: false };
      const nextStore: CalendarDataStore = {
        ...curStore,
        events: {
          ...curStore.events,
          [stampedEv.id]: stampedEv,
        },
      };
      void commitStore(nextStore, true, true, Boolean(stampedEv.isTask));
      const [, m, d] = stampedEv.date.split('-').map(Number);
      showToast(
        `${stampedEv.isTask ? '✅' : '📅'} ${m}/${d} に「${stampedEv.title}」を登録しました💕`
      );

      // 🔔 相手端末へプッシュ通知（リレー設定済 ＆ 相手が該当種別をONにしている場合のみ）
      if (!getEffectivePrivateFor(stampedEv)) {
        const sender = curStore.metadata.partners[activePartner];
        if (stampedEv.isShoppingItem && !stampedEv.isCompleted) {
          void notifyPartnerViaPush({
            config: curStore.metadata.pushNotificationConfig,
            senderPartner: activePartner,
            kind: 'shopping',
            title: `🛒 ${sender.avatar} ${sender.name}が買い物に追加`,
            body: `${stampedEv.title}（${stampedEv.memo?.trim() || '1個'}）`,
          });
        } else if (!stampedEv.isTask) {
          void notifyPartnerViaPush({
            config: curStore.metadata.pushNotificationConfig,
            senderPartner: activePartner,
            kind: 'event',
            title: `📅 ${sender.avatar} ${sender.name}が予定を登録`,
            body: `${m}/${d} ${stampedEv.title}`,
          });
        }
      }
    },
    [activePartner, commitStore, showToast]
  );

  // 予定・タスクの一括更新（アトミック保存）
  const handleSaveEvents = useCallback(
    (evs: ScheduleEvent[]) => {
      if (evs.length === 0) return;
      const curStore = latestStoreRef.current;
      const nextEvents = { ...curStore.events };
      for (const ev of evs) {
        nextEvents[ev.id] = ev.isTask
          ? { ...ev, googleTaskSynced: false, googleTaskSyncedBy: undefined }
          : { ...ev, googleCalSynced: false };
      }
      const allAreTasks = evs.every((ev) => Boolean(ev.isTask));
      void commitStore({ ...curStore, events: nextEvents }, true, true, allAreTasks);
      showToast(`✅ ${evs.length}件のタスクを更新しました💕`);

      const addedShop = evs.filter(
        (ev) => ev.isShoppingItem && !ev.isCompleted && !getEffectivePrivateFor(ev)
      );
      if (addedShop.length > 0) {
        const sender = curStore.metadata.partners[activePartner];
        const preview = addedShop
          .slice(0, 3)
          .map((e) => `${e.title}(${e.memo?.trim() || '1個'})`)
          .join('、');
        void notifyPartnerViaPush({
          config: curStore.metadata.pushNotificationConfig,
          senderPartner: activePartner,
          kind: 'shopping',
          title: `🛒 ${sender.avatar} ${sender.name}が買い物に${addedShop.length}件追加`,
          body: addedShop.length > 3 ? `${preview} 他` : preview,
        });
      }
    },
    [activePartner, commitStore, showToast]
  );

  // タスクの完了／未完了を1タップ切替（Googleタスクへも確実に双方同期）
  const handleToggleTaskComplete = useCallback(
    (eventId: string) => {
      const curStore = latestStoreRef.current;
      const existing = curStore.events[eventId];
      if (!existing) return;
      const nowIso = new Date().toISOString();
      const nextCompleted = !existing.isCompleted;
      const nextStore: CalendarDataStore = {
        ...curStore,
        events: {
          ...curStore.events,
          [eventId]: {
            ...existing,
            isCompleted: nextCompleted,
            googleTaskSynced: false,
            googleTaskSyncedBy: undefined,
            updatedAt: nowIso,
          },
        },
      };
      void commitStore(nextStore, true, true, true);
      showToast(nextCompleted ? '✅ タスクを完了にしました！' : '⬜ タスクを未完了に戻しました');
    },
    [commitStore, showToast]
  );

  // 予定の論理削除（誤操作防止の確認ダイアログ付き）
  const handleDeleteEvent = useCallback(
    (eventId: string) => {
      const curStore = latestStoreRef.current;
      const existing = curStore.events[eventId];
      if (!existing) return;
      const itemLabel = existing.isTask ? 'タスク' : '予定';
      if (!window.confirm(`「${existing.title}」の${itemLabel}を消しますか？`)) {
        return;
      }
      const nowIso = new Date().toISOString();
      const nextStore: CalendarDataStore = {
        ...curStore,
        events: {
          ...curStore.events,
          [eventId]: {
            ...existing,
            ...(existing.isTask
              ? { googleTaskSynced: false, googleTaskSyncedBy: undefined }
              : { googleCalSynced: false }),
            updatedAt: nowIso,
            deletedAt: nowIso,
          },
        },
      };
      void commitStore(nextStore, true, true, Boolean(existing.isTask));
      showToast('予定を削除しました');
    },
    [commitStore, showToast]
  );

  // 登録されているすべての予定・タスクを一括削除
  const handleClearAllEvents = useCallback(() => {
    const curStore = latestStoreRef.current;
    void saveLocalBackupSnapshot(curStore, '予定一括削除前', { force: true });
    const nowIso = new Date().toISOString();
    const deletedEvents: Record<string, ScheduleEvent> = {};
    for (const [id, ev] of Object.entries(curStore.events)) {
      deletedEvents[id] = {
        ...ev,
        ...(ev.isTask
          ? { googleTaskSynced: false, googleTaskSyncedBy: undefined }
          : { googleCalSynced: false }),
        updatedAt: nowIso,
        deletedAt: nowIso,
      };
    }
    const clearedSupports: CalendarDataStore['daySupports'] = {};
    for (const [dKey, ds] of Object.entries(curStore.daySupports || {})) {
      clearedSupports[dKey] = {
        id: ds?.id || `support_${dKey}`,
        date: ds?.date || dKey,
        badges: [],
        updatedBy: activePartner,
        updatedAt: nowIso,
      };
    }
    void commitStore(
      {
        ...curStore,
        events: deletedEvents,
        daySupports: clearedSupports,
      },
      true,
      true
    );
    showToast('🗑️ すべての予定・タスクを削除しました');
  }, [activePartner, commitStore, showToast]);

  // 登録されているすべてのシフトデータ（残業・休出・バイト含む）を一括削除
  const handleClearAllShifts = useCallback(() => {
    const curStore = latestStoreRef.current;
    void saveLocalBackupSnapshot(curStore, 'シフト一括削除前', { force: true });
    const nowIso = new Date().toISOString();
    const deletedShifts: Record<string, ShiftEntry> = {};
    for (const [id, s] of Object.entries(curStore.shifts)) {
      deletedShifts[id] = {
        ...s,
        overtimeMinutes: 0,
        overtimeHours: 0,
        overtimeStartTime: undefined,
        overtimeEndTime: undefined,
        isTentativeOvertime: false,
        overtimeStatus: 'confirmed',
        holidayWorkMinutes: 0,
        holidayWorkHours: 0,
        isHolidayWork: false,
        isTentativeHolidayWork: false,
        holidayWorkStatus: 'confirmed',
        subStampId: undefined,
        subCustomLabel: undefined,
        subStartTime: undefined,
        subEndTime: undefined,
        updatedAt: nowIso,
        deletedAt: nowIso,
      };
    }
    void commitStore(
      {
        ...curStore,
        shifts: deletedShifts,
      },
      true,
      true
    );
    showToast('🗑️ すべてのシフトデータを削除しました');
  }, [commitStore, showToast]);

  // 予定データ＋シフトデータを両方すべて一括削除
  const handleClearAllData = useCallback(() => {
    const curStore = latestStoreRef.current;
    void saveLocalBackupSnapshot(curStore, '全データ削除前', { force: true });
    const nowIso = new Date().toISOString();
    const deletedEvents: Record<string, ScheduleEvent> = {};
    for (const [id, ev] of Object.entries(curStore.events)) {
      deletedEvents[id] = {
        ...ev,
        ...(ev.isTask
          ? { googleTaskSynced: false, googleTaskSyncedBy: undefined }
          : { googleCalSynced: false }),
        updatedAt: nowIso,
        deletedAt: nowIso,
      };
    }
    const deletedShifts: Record<string, ShiftEntry> = {};
    for (const [id, s] of Object.entries(curStore.shifts)) {
      deletedShifts[id] = {
        ...s,
        overtimeMinutes: 0,
        overtimeHours: 0,
        overtimeStartTime: undefined,
        overtimeEndTime: undefined,
        isTentativeOvertime: false,
        overtimeStatus: 'confirmed',
        holidayWorkMinutes: 0,
        holidayWorkHours: 0,
        isHolidayWork: false,
        isTentativeHolidayWork: false,
        holidayWorkStatus: 'confirmed',
        subStampId: undefined,
        subCustomLabel: undefined,
        subStartTime: undefined,
        subEndTime: undefined,
        updatedAt: nowIso,
        deletedAt: nowIso,
      };
    }
    const clearedSupports: CalendarDataStore['daySupports'] = {};
    for (const [dKey, ds] of Object.entries(curStore.daySupports || {})) {
      clearedSupports[dKey] = {
        id: ds?.id || `support_${dKey}`,
        date: ds?.date || dKey,
        badges: [],
        updatedBy: activePartner,
        updatedAt: nowIso,
      };
    }
    void commitStore(
      {
        ...curStore,
        shifts: deletedShifts,
        events: deletedEvents,
        daySupports: clearedSupports,
      },
      true,
      true
    );
    showToast('🗑️ 予定データとシフトデータをすべて削除しました');
  }, [activePartner, commitStore, showToast]);

  // 操作中パートナーの切り替え（🐻夫 ⇔ 🐰妻）
  const handleToggleActivePartner = useCallback(
    (partnerId: PartnerId) => {
      setActivePartner(partnerId);
      setActivePartnerId(partnerId);
      setStampDrawerTab(partnerId === 'partnerB' ? 'partnerB_shift' : 'partnerA_shift');
      const p = latestStoreRef.current.metadata.partners[partnerId];
      showToast(`${p.avatar} ${p.name}として操作中に切り替えました`);
    },
    [showToast]
  );

  // 自分の最終確認日時（既読ステータス）を「たった今」に更新
  const handleMarkSeenNow = useCallback(() => {
    const curStore = latestStoreRef.current;
    const nowIso = new Date().toISOString();
    const currentPartnerProfile = curStore.metadata.partners[activePartner];
    const nextStore: CalendarDataStore = {
      ...curStore,
      metadata: {
        ...curStore.metadata,
        partners: {
          ...curStore.metadata.partners,
          [activePartner]: {
            ...currentPartnerProfile,
            lastSeenAt: nowIso,
          },
        },
        updatedAt: nowIso,
      },
    };
    void commitStore(nextStore);
    showToast(
      `✅ ${currentPartnerProfile.avatar}${currentPartnerProfile.name}の最終確認時刻を更新しました！`
    );
  }, [activePartner, commitStore, showToast]);

  // 今月の「✨ふたり休日一致」の日付リストを自動検出
  const matchedHolidays = useMemo(() => {
    const stampMap = new Map<string, StampPreset>();
    for (const s of store.stamps) stampMap.set(s.id, s);

    const daysInMonth = new Date(year, month, 0).getDate();
    const matched: string[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const rawA = store.shifts[`${dateStr}_partnerA`];
      const rawB = store.shifts[`${dateStr}_partnerB`];
      const sA = rawA && !rawA.deletedAt ? rawA : undefined;
      const sB = rawB && !rawB.deletedAt ? rawB : undefined;
      if (
        isShiftConsideredHoliday(sA, sA ? stampMap.get(sA.stampId) : undefined) &&
        isShiftConsideredHoliday(sB, sB ? stampMap.get(sB.stampId) : undefined)
      ) {
        matched.push(dateStr);
      }
    }
    return matched;
  }, [month, store.shifts, store.stamps, year]);

  // 今月の「⏱️残業・休日出勤・バイト集計」を分単位で自動精密算出（計算ミス・誤差ゼロ）
  const overtimeSummary: MonthlyOvertimeSummary = useMemo(() => {
    const prefix = `${year}-${String(month).padStart(2, '0')}-`;
    const calcFor = (pid: PartnerId) => {
      let overtimeMinutes = 0;
      let holidayWorkMinutes = 0;
      let tentativeExtraMinutes = 0;
      let partTimeCount = 0;
      const entries: ShiftEntry[] = [];
      const tentativeEntries: ShiftEntry[] = [];

      for (const s of Object.values(store.shifts)) {
        if (s.deletedAt || s.partnerId !== pid || !s.date.startsWith(prefix)) continue;
        let otMin = getShiftOvertimeMinutes(s);
        const hwMin = getShiftHolidayWorkMinutes(s);
        const hasSub = Boolean(s.subCustomLabel || s.subStampId || s.stampId === 'shift_part');

        // 万一過去のデータで休出と残業の両方が保存されている場合、休出を優先して残業の重複二重カウントを防止
        if (hwMin > 0 && otMin > 0) {
          if (s.isHolidayWork || s.stampId === 'shift_hol_work' || otMin === hwMin) {
            otMin = 0;
          }
        }

        const isTentative = Boolean(
          (otMin > 0 && (s.isTentativeOvertime || s.overtimeStatus === 'tentative')) ||
          (hwMin > 0 && (s.isTentativeHolidayWork || s.holidayWorkStatus === 'tentative'))
        );

        if (isTentative) {
          // 仮・見込み残業/休出
          tentativeExtraMinutes += (otMin + hwMin);
          tentativeEntries.push(s);
        } else {
          // 確定済み残業/休出
          if (otMin > 0) overtimeMinutes += otMin;
          if (hwMin > 0) holidayWorkMinutes += hwMin;
          if (otMin > 0 || hwMin > 0 || s.isHolidayWork || hasSub) {
            entries.push(s);
          }
        }

        if (hasSub) partTimeCount += 1;
      }

      entries.sort((a, b) => a.date.localeCompare(b.date));
      tentativeEntries.sort((a, b) => a.date.localeCompare(b.date));
      const totalExtraMinutes = overtimeMinutes + holidayWorkMinutes;

      return {
        overtimeMinutes,
        holidayWorkMinutes,
        totalExtraMinutes,
        tentativeExtraMinutes,
        overtimeHours: Math.round((overtimeMinutes / 60) * 10) / 10,
        holidayWorkHours: Math.round((holidayWorkMinutes / 60) * 10) / 10,
        totalExtraHours: Math.round((totalExtraMinutes / 60) * 10) / 10,
        overtimeFormatted: formatMinutesToJa(overtimeMinutes),
        holidayWorkFormatted: formatMinutesToJa(holidayWorkMinutes),
        totalExtraFormatted: formatMinutesToJa(totalExtraMinutes),
        tentativeExtraFormatted: formatMinutesToJa(tentativeExtraMinutes),
        partTimeCount,
        entries,
        tentativeEntries,
      };
    };

    return {
      partnerA: calcFor('partnerA'),
      partnerB: calcFor('partnerB'),
    };
  }, [month, store.shifts, year]);

  // カレンダー予定項目リスト（未設定時はデフォルト：二人予定・夫予定・妻予定）
  const activeCategories = useMemo(
    () =>
      store.categories && store.categories.length > 0
        ? store.categories
        : DEFAULT_CATEGORIES,
    [store.categories]
  );

  // パートナーがまだ見ていない変更（未確認件数）をカウント
  const unreadCountForPartner = useMemo(() => {
    const otherId: PartnerId = activePartner === 'partnerA' ? 'partnerB' : 'partnerA';
    const otherSeenMs = Date.parse(store.metadata.partners[otherId].lastSeenAt || '') || 0;
    let count = 0;

    for (const s of Object.values(store.shifts)) {
      if (s.deletedAt) continue;
      if (s.createdBy === activePartner && (Date.parse(s.updatedAt) || 0) > otherSeenMs) {
        count++;
      }
    }
    for (const ev of Object.values(store.events)) {
      if (ev.deletedAt || ev.isTask) continue;
      // 🔒 個人限定予定・タスクは相手に見えないため相手の未確認件数に含めない
      if (getEffectivePrivateFor(ev)) continue;
      if ((ev.updatedBy || ev.createdBy) === activePartner && (Date.parse(ev.updatedAt) || 0) > otherSeenMs) {
        count++;
      }
    }
    return count;
  }, [activePartner, store.events, store.metadata.partners, store.shifts]);

  // 相手（otherPartner）が作成・更新した未確認アイテム（新着予定＋シフト）の総数
  const partnerNewCount = useMemo(() => {
    const otherId: PartnerId = activePartner === 'partnerA' ? 'partnerB' : 'partnerA';
    const mySeenMs = Date.parse(store.metadata.partners[activePartner].lastSeenAt || '') || 0;
    let count = 0;

    for (const ev of Object.values(store.events || {})) {
      if (!ev || ev.deletedAt || ev.isTask) continue;
      // 🔒 操作者限定プライベート予定＆個人タスク：他人の秘密予定・タスクは新着カウントにも含めない
      if (!isEventVisibleToPartner(ev, activePartner)) continue;
      if ((ev.updatedBy || ev.createdBy) === otherId && (Date.parse(ev.updatedAt || ev.createdAt) || 0) > mySeenMs) {
        count++;
      }
    }
    for (const s of Object.values(store.shifts || {})) {
      if (!s || s.deletedAt || s.partnerId !== otherId) continue;
      if (s.createdBy === otherId && (Date.parse(s.updatedAt || s.createdAt) || 0) > mySeenMs) {
        count++;
      }
    }
    return count;
  }, [activePartner, store.events, store.metadata.partners, store.shifts]);

  const reconcileInFlightLocalEdits = useCallback(
    (
      snapshotAtStart: CalendarDataStore,
      latestNow: CalendarDataStore,
      mergedStore: CalendarDataStore
    ): { finalStore: CalendarDataStore; hasInFlightLocalEdit: boolean } => {
      const reconciledEvents = { ...mergedStore.events };
      const reconciledShifts = { ...mergedStore.shifts };
      let hasInFlightLocalEdit = false;
      for (const [evId, curEv] of Object.entries(latestNow.events || {})) {
        const beforeEv = snapshotAtStart.events?.[evId];
        const changedDuringSync =
          !beforeEv ||
          curEv.updatedAt !== beforeEv.updatedAt ||
          Boolean(curEv.isCompleted) !== Boolean(beforeEv.isCompleted) ||
          Boolean(curEv.deletedAt) !== Boolean(beforeEv.deletedAt);
        if (changedDuringSync) {
          hasInFlightLocalEdit = true;
          const syncedEv = reconciledEvents[evId];
          reconciledEvents[evId] = {
            ...curEv,
            googleTaskId: curEv.googleTaskId || syncedEv?.googleTaskId,
            googleTaskListId: curEv.googleTaskListId || syncedEv?.googleTaskListId,
            googleTaskIds: {
              ...(syncedEv?.googleTaskIds || {}),
              ...(curEv.googleTaskIds || {}),
            },
            googleTaskListIds: {
              ...(syncedEv?.googleTaskListIds || {}),
              ...(curEv.googleTaskListIds || {}),
            },
            googleEventId: curEv.googleEventId || syncedEv?.googleEventId,
            googleEventIds: {
              ...(syncedEv?.googleEventIds || {}),
              ...(curEv.googleEventIds || {}),
            },
            ...(curEv.isTask
              ? { googleTaskSynced: false, googleTaskSyncedBy: undefined }
              : { googleCalSynced: false }),
          };
        }
      }
      for (const [shiftId, curShift] of Object.entries(latestNow.shifts || {})) {
        const beforeShift = snapshotAtStart.shifts?.[shiftId];
        const shiftChangedDuringSync =
          !beforeShift ||
          curShift.updatedAt !== beforeShift.updatedAt ||
          Boolean(curShift.deletedAt) !== Boolean(beforeShift.deletedAt);
        if (shiftChangedDuringSync) {
          hasInFlightLocalEdit = true;
          const syncedShift = reconciledShifts[shiftId];
          reconciledShifts[shiftId] = {
            ...curShift,
            googleEventIds: {
              ...(syncedShift?.googleEventIds || {}),
              ...(curShift.googleEventIds || {}),
            },
            googleCalSynced: false,
          };
        }
      }
      return {
        finalStore: {
          ...mergedStore,
          events: reconciledEvents,
          shifts: reconciledShifts,
        },
        hasInFlightLocalEdit,
      };
    },
    []
  );

  const handleTriggerGoogleCalendarSync = useCallback(
    async (
      configOverride?: GoogleCalendarSyncConfig,
      tasksOnly = false
    ): Promise<string> => {
      if (gcalSyncInFlightRef.current) {
        gcalSyncPendingRef.current = true;
        if (!tasksOnly) gcalSyncPendingTasksOnlyRef.current = false;
        showToast('🔄 Google同期を実行中です。完了後に自動で最新化します');
        return '同期実行中';
      }
      const snapshotAtStart = latestStoreRef.current;
      const cfg = configOverride
        ? configOverride
        : loadGoogleCalendarSyncConfig(
            snapshotAtStart.metadata?.googleCalendarSyncConfig || gcalSyncConfig
          );
      gcalSyncInFlightRef.current = true;
      gcalSyncPendingTasksOnlyRef.current = tasksOnly;
      beginSync();
      try {
        void saveLocalBackupSnapshot(snapshotAtStart, 'Google手動同期前', {
          minIntervalMs: 10 * 60 * 1000,
        });
        const gcalRes = await syncWithGoogleCalendar(
          snapshotAtStart,
          cfg,
          activePartner,
          tasksOnly ? { tasksOnly: true } : undefined
        );
        const safeAfterGcal = mergeCalendarStores(latestStoreRef.current, gcalRes.nextStore);
        const { finalStore: reconciledAfterGcal, hasInFlightLocalEdit } =
          reconcileInFlightLocalEdits(snapshotAtStart, latestStoreRef.current, safeAfterGcal);
        if (hasInFlightLocalEdit || gcalRes.needsMirrorFollowUp) {
          gcalSyncPendingRef.current = true;
        }
        let workingStore = reconciledAfterGcal;
        setStore(workingStore);
        if (workingStore.metadata?.googleCalendarSyncConfig) {
          const mergedGcalCfg = loadGoogleCalendarSyncConfig(
            workingStore.metadata.googleCalendarSyncConfig
          );
          setGcalSyncConfig(mergedGcalCfg);
          saveGoogleCalendarSyncConfig(mergedGcalCfg);
        }
        await saveLocalStore(workingStore, sessionPassword || undefined);

        // 夫婦クラウド（GitHub）が有効なら、Gemini・Googleカレンダー・Googleタスクから取り込んだデータも即同期
        if (syncConfig.enabled && syncConfig.githubToken) {
          if (cloudSyncInFlightRef.current) {
            cloudSyncPendingRef.current = true;
          } else {
            cloudSyncInFlightRef.current = true;
            try {
              const { mergedStore } = await syncWithGitHub(
                workingStore,
                syncConfig,
                sessionPassword
              );
              workingStore = mergeCalendarStores(latestStoreRef.current, mergedStore);
              setStore(workingStore);
              if (workingStore.metadata?.googleCalendarSyncConfig) {
                const mergedGcalCfg = loadGoogleCalendarSyncConfig(
                  workingStore.metadata.googleCalendarSyncConfig
                );
                setGcalSyncConfig(mergedGcalCfg);
                saveGoogleCalendarSyncConfig(mergedGcalCfg);
              }
              await saveLocalStore(workingStore, sessionPassword || undefined);
            } catch {
              // ignore github error if gcal succeeded
            } finally {
              cloudSyncInFlightRef.current = false;
            }
          }
        }

        showToast(gcalRes.statusMessage);
        return gcalRes.statusMessage;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Googleカレンダー・Googleタスク同期中にエラーが発生しました';
        showToast(msg);
        throw err;
      } finally {
        gcalSyncInFlightRef.current = false;
        endSync();
        if (gcalSyncPendingRef.current) {
          const nextTasksOnly = gcalSyncPendingTasksOnlyRef.current;
          gcalSyncPendingRef.current = false;
          gcalSyncPendingTasksOnlyRef.current = false;
          void runSerializedGoogleSync(nextTasksOnly);
        }
      }
    },
    [
      activePartner,
      beginSync,
      endSync,
      gcalSyncConfig,
      reconcileInFlightLocalEdits,
      runSerializedGoogleSync,
      sessionPassword,
      setStore,
      showToast,
      syncConfig,
    ]
  );

  const handleTriggerCloudSync = useCallback(
    async (configOverride?: CloudSyncConfig, passwordOverride?: string) => {
      if (cloudSyncInFlightRef.current && !configOverride) {
        cloudSyncPendingRef.current = true;
        showToast('🔄 クラウド同期を実行中です。完了後に自動で最新化します');
        return;
      }
      const cfg = configOverride || syncConfig;
      const pass = passwordOverride || sessionPassword;
      cloudSyncInFlightRef.current = true;
      beginSync();
      try {
        let workingStore = latestStoreRef.current;
        void saveLocalBackupSnapshot(workingStore, 'クラウド同期前', {
          minIntervalMs: 10 * 60 * 1000,
        });
        let gcalMsg = '';
        const currentGcalCfg = loadGoogleCalendarSyncConfig(
          workingStore.metadata?.googleCalendarSyncConfig || gcalSyncConfig
        );

        // 夫婦クラウド同期とGoogle同期を並列実行して体感待ち時間を大幅短縮！
        const shouldRunGcal = Boolean(
          currentGcalCfg?.enabled &&
            (currentGcalCfg.partnerAGasUrl || currentGcalCfg.partnerBGasUrl) &&
            !gcalSyncInFlightRef.current
        );
        const snapshotAtStart = latestStoreRef.current;

        const gcalPromise = shouldRunGcal
          ? (async () => {
              gcalSyncInFlightRef.current = true;
              try {
                return await syncWithGoogleCalendar(
                  snapshotAtStart,
                  currentGcalCfg,
                  activePartner
                );
              } catch {
                return null;
              } finally {
                gcalSyncInFlightRef.current = false;
                lastFocusGoogleSyncAtRef.current = Date.now();
              }
            })()
          : Promise.resolve(null);

        const cloudPromise = syncWithGitHub(workingStore, cfg, pass);
        const [gcalRes, cloudRes] = await Promise.all([gcalPromise, cloudPromise]);

        if (gcalRes) {
          const mergedAfterGcal = mergeCalendarStores(latestStoreRef.current, gcalRes.nextStore);
          const { finalStore: reconciled, hasInFlightLocalEdit } = reconcileInFlightLocalEdits(
            snapshotAtStart,
            latestStoreRef.current,
            mergedAfterGcal
          );
          if (hasInFlightLocalEdit || gcalRes.needsMirrorFollowUp) {
            gcalSyncPendingRef.current = true;
          }
          workingStore = reconciled;
          if (
            gcalRes.importedCount > 0 ||
            gcalRes.updatedCount > 0 ||
            gcalRes.pushedCount > 0
          ) {
            gcalMsg = `（Google: 取込${gcalRes.importedCount + gcalRes.updatedCount}件/送信${gcalRes.pushedCount}件）`;
          }
        }

        const { mergedStore, statusMessage } = cloudRes;
        const baseLatest = mergeCalendarStores(latestStoreRef.current, workingStore);
        const finalStore = mergeCalendarStores(baseLatest, mergedStore);
        setStore(finalStore);
        if (finalStore.metadata?.googleCalendarSyncConfig) {
          const mergedGcalCfg = loadGoogleCalendarSyncConfig(
            finalStore.metadata.googleCalendarSyncConfig
          );
          setGcalSyncConfig(mergedGcalCfg);
          saveGoogleCalendarSyncConfig(mergedGcalCfg);
        }
        await saveLocalStore(finalStore, pass || undefined);
        showToast(`${statusMessage}${gcalMsg}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '同期エラーが発生しました');
        throw err;
      } finally {
        cloudSyncInFlightRef.current = false;
        endSync();
        if (gcalSyncPendingRef.current && !gcalSyncInFlightRef.current) {
          gcalSyncPendingRef.current = false;
          void runSerializedGoogleSync();
        }
        if (cloudSyncPendingRef.current) {
          cloudSyncPendingRef.current = false;
          void runSerializedCloudSync();
        }
      }
    },
    [
      activePartner,
      beginSync,
      endSync,
      gcalSyncConfig,
      reconcileInFlightLocalEdits,
      runSerializedCloudSync,
      runSerializedGoogleSync,
      sessionPassword,
      setStore,
      showToast,
      syncConfig,
    ]
  );

  // 1分おきの定期チェックで、夫婦クラウド＆Googleカレンダー/Googleタスクを高速自動同期（非表示タブ時はスキップ）
  useEffect(() => {
    if (!isLoaded) return;

    const runBackgroundSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      // 既に通信中なら60秒定期ポーリングを積み増ししない（くるくる無限継続を完全防止）
      if (!gcalSyncInFlightRef.current) {
        void runSerializedGoogleSync();
      }
      if (!cloudSyncInFlightRef.current) {
        void runSerializedCloudSync();
      }
    };

    const intervalId = window.setInterval(runBackgroundSync, 60_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isLoaded, runSerializedCloudSync, runSerializedGoogleSync]);

  const handlePrevMonth = useCallback(() => {
    const { year: curY, month: curM } = yearMonthRef.current;
    const ny = curM === 1 ? curY - 1 : curY;
    const nm = curM === 1 ? 12 : curM - 1;
    yearMonthRef.current = { year: ny, month: nm };
    setYear(ny);
    setMonth(nm);
    setSelectedDate(`${ny}-${String(nm).padStart(2, '0')}-01`);
  }, [setSelectedDate]);

  const handleNextMonth = useCallback(() => {
    const { year: curY, month: curM } = yearMonthRef.current;
    const ny = curM === 12 ? curY + 1 : curY;
    const nm = curM === 12 ? 1 : curM + 1;
    yearMonthRef.current = { year: ny, month: nm };
    setYear(ny);
    setMonth(nm);
    setSelectedDate(`${ny}-${String(nm).padStart(2, '0')}-01`);
  }, [setSelectedDate]);

  if (!isLoaded) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FFFBF7] text-stone-600 font-bold">
        🐻💕🐰 ペアカレを読み込み中...
      </div>
    );
  }

  const currentDrawerPartner: PartnerId = activePartner;
  const currentShiftOnSelectedDate = store.shifts[
    `${selectedDate}_${activePartner}`
  ]?.deletedAt
    ? undefined
    : store.shifts[`${selectedDate}_${activePartner}`];

  return (
    <div className="min-h-[100dvh] pc-app-bg flex flex-col">
      {/* トースト通知（中央揃え・折り返し対応で画面端に見切れない） */}
      {toastText && (
        <div className="fixed top-16 inset-x-3 z-[90] flex justify-center pointer-events-none">
          <div className="max-w-sm px-4 py-2.5 rounded-2xl bg-stone-900/95 text-white text-xs font-extrabold shadow-xl animate-pop text-center leading-snug break-words">
            {toastText}
          </div>
        </div>
      )}

      {/* 🏠 デフォルト画面：ウィジェット（ふたりホーム）モード */}
      {isWidgetMode ? (
        <WidgetCompactView
          store={store}
          activePartner={activePartner}
          onToggleActivePartner={handleToggleActivePartner}
          onMarkSeenNow={handleMarkSeenNow}
          matchedHolidays={matchedHolidays}
          overtimeSummary={overtimeSummary}
          onExitWidgetMode={enterCalendarMode}
          onOpenCalendarWithStampDrawer={() => {
            enterCalendarMode();
            openStampDrawer();
          }}
          onOpenDayDetail={(dateStr) => {
            openDayDetailModal(dateStr, false);
          }}
          onQuickAddEventForDate={(dateStr) => {
            handleQuickAddForDate(dateStr);
          }}
          onToggleTaskComplete={handleToggleTaskComplete}
          onSelectDateInFullCalendar={(dateStr) => {
            setSelectedDate(dateStr);
            const [ny, nm] = dateStr.split('-').map(Number);
            setYear(ny);
            setMonth(nm);
            enterCalendarMode();
          }}
          onOpenVoiceModal={(dateStr) => {
            openVoiceModal(dateStr);
          }}
          onOpenImageOcrModal={openImageOcrModal}
          onOpenSettings={openSettingsModal}
        />
      ) : (
        <>
          {/* トップヘッダー */}
          <TopHeader
            year={year}
            month={month}
            onPrevMonth={handlePrevMonth}
            onNextMonth={handleNextMonth}
            onToday={() => {
              const t = new Date();
              setYear(t.getFullYear());
              setMonth(t.getMonth() + 1);
              setSelectedDate(
                `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(
                  t.getDate()
                ).padStart(2, '0')}`
              );
            }}
            onSelectYearMonth={(y, m) => {
              setYear(y);
              setMonth(m);
              setSelectedDate(`${y}-${String(m).padStart(2, '0')}-01`);
            }}
            activePartner={activePartner}
            onToggleActivePartner={handleToggleActivePartner}
            metadata={store.metadata}
            categories={activeCategories}
            onOpenCategoryManager={openCategoryManagerModal}
            onMarkSeenNow={handleMarkSeenNow}
            matchedHolidays={matchedHolidays}
            overtimeSummary={overtimeSummary}
            onSelectDate={(dateStr) => {
              openDayDetailModal(dateStr, false);
            }}
            filterCategory={filterCategory}
            onChangeFilter={setFilterCategory}
            isExpandedView={isExpandedView}
            onToggleExpandedView={() => setIsExpandedView(!isExpandedView)}
            showShiftTimeInCell={showShiftTimeInCell}
            onToggleShowShiftTime={() => setShowShiftTimeInCell(!showShiftTimeInCell)}
            unreadCountForPartner={unreadCountForPartner}
            isSyncing={isSyncing}
            syncEnabled={syncConfig.enabled}
            onTriggerSync={() => handleTriggerCloudSync()}
            onOpenSettings={openSettingsModal}
            onOpenWidgetHome={() => {
              setIsWidgetMode(true);
              pushNavLayer('widget');
            }}
            onOpenShiftExport={() => openShiftExportModal(activePartner)}
            onOpenWelcomeImage={openWelcomeModal}
            isShared={Boolean(savedSharedKeyword)}
            onOpenSharedKeywordModal={openSharedKeywordModal}
            partnerNewCount={partnerNewCount}
            onOpenPartnerEvents={openPartnerEventsModal}
            uiTheme={uiTheme}
            onChangeUiTheme={handleChangeUiTheme}
            onOpenSearch={openSearchModal}
          />

          {/* 🌟 翌日以降にアプリを開いたときに実残業・休出時間をワンタップ確定させるお疲れさまカード */}
          <ConfirmOvertimeCard
            activePartner={activePartner}
            metadata={store.metadata}
            shifts={store.shifts}
            onConfirmShift={handleConfirmShiftActual}
            onCancelTentative={handleCancelTentativeShift}
          />

          {/* 月間カレンダーグリッド（シングルタップ移動・ダブルタップ予定一覧・右下＋予定追加） */}
          <main className="flex-1">
            <MonthlyCalendarGrid
              year={year}
              month={month}
              store={store}
              activePartner={activePartner}
              filterCategory={filterCategory}
              isExpandedView={isExpandedView}
              showShiftTimeInCell={showShiftTimeInCell}
              selectedDate={selectedDate}
              stampModeActive={stampDrawerOpen}
              onCellSingleTap={handleCellSingleTap}
              onCellDoubleTap={(dateStr) => openDayDetailModal(dateStr, false)}
              onQuickAddForSelectedDate={() => handleQuickAddForDate(selectedDate)}
              onDeleteEvent={handleDeleteEvent}
              onSwipePrevMonth={handlePrevMonth}
              onSwipeNextMonth={handleNextMonth}
            />
          </main>

          {/* ボトム「シフト連続入力ドロワー ＆ スマホ用下部5ボタンアクションドック」 */}
          <StampDrawer
            isOpen={stampDrawerOpen}
            onToggleOpen={(open) => {
              if (open) {
                openStampDrawer();
              } else {
                closeNavLayer(() => setStampDrawerOpen(false));
              }
            }}
            activeTab={stampDrawerTab}
            onChangeTab={setStampDrawerTab}
            stamps={store.stamps}
            selectedStampId={selectedStampId}
            onSelectStamp={setSelectedStampId}
            selectedDate={selectedDate}
            onMoveDate={moveSelectedDate}
            autoAdvance={autoAdvance}
            onToggleAutoAdvance={setAutoAdvance}
            onApplyShiftAndAdvance={(stamp, targetPartner) =>
              handleSetShiftAndAdvance(selectedDateRef.current, targetPartner, stamp, autoAdvance)
            }
            onClearShiftAndAdvance={(targetPartner) =>
              handleSetShiftAndAdvance(selectedDateRef.current, targetPartner, null, autoAdvance)
            }
            onUpdateShiftDetailsOnSelectedDate={(targetPartner, patch) => {
              const curDate = selectedDateRef.current;
              handleUpdateShiftDetails(curDate, targetPartner, patch);
            }}
            currentShiftOnSelectedDate={currentShiftOnSelectedDate}
            onToggleSupportBadgeOnSelectedDate={(badge) =>
              handleToggleDaySupportBadge(selectedDate, badge)
            }
            activeSupportBadgesOnSelectedDate={store.daySupports?.[selectedDate]?.badges || []}
            onOpenDayDetail={() => {
              openDayDetailModal(selectedDate, true);
            }}
            onOpenShiftStampManager={(pid) => {
              openShiftManagerModal(pid || currentDrawerPartner);
            }}
            onOpenVoiceModal={() => openVoiceModal(selectedDate)}
            onOpenImageOcrModal={openImageOcrModal}
            onOpenWidgetModal={() => {
              if (stampDrawerOpenRef.current) {
                setStampDrawerOpen(false);
                setIsWidgetMode(true);
                replaceNavLayer('widget');
              } else {
                setIsWidgetMode(true);
                pushNavLayer('widget');
              }
            }}
            onOpenTaskManager={openTaskManagerModal}
            onOpenShoppingList={openShoppingListModal}
            shoppingUnboughtCount={
              Object.values(store.events).filter(
                (ev) => ev && !ev.deletedAt && Boolean(ev.isShoppingItem) && !ev.isCompleted
              ).length
            }
            onOpenShiftExport={() => openShiftExportModal(currentDrawerPartner)}
            metadata={store.metadata}
            activePartner={activePartner}
          />
        </>
      )}

      {/* 日付詳細＆シフト・予定・タスクモーダル */}
      {dayDetailOpen && (
        <ErrorBoundary
          resetKey={selectedDate}
          isModal
          fallbackTitle={`${selectedDate} の予定・シフト表示中に一時的なエラーが発生しました`}
          onReset={() =>
            closeNavLayer(() => {
              setDayDetailOpen(false);
              setOpenEventFormDirectly(false);
            })
          }
        >
          <DayDetailModal
            dateStr={selectedDate}
            store={store}
            activePartner={activePartner}
            initialOpenEventForm={openEventFormDirectly}
            onClose={() =>
              closeNavLayer(() => {
                setDayDetailOpen(false);
                setOpenEventFormDirectly(false);
              })
            }
            onMoveDate={moveSelectedDate}
            onSetShiftAndAdvance={handleSetShiftAndAdvance}
            onUpdateShiftDetails={handleUpdateShiftDetails}
            onToggleDaySupportBadge={handleToggleDaySupportBadge}
            onSaveEvent={handleSaveEvent}
            onToggleTaskComplete={handleToggleTaskComplete}
            onDeleteEvent={handleDeleteEvent}
            onOpenVoiceModal={() => openVoiceModal(selectedDate)}
            onOpenShiftStampManager={(pid) => {
              openShiftManagerModal(pid || activePartner);
            }}
            onOpenCategoryManager={openCategoryManagerModal}
            onOpenShiftInput={openStampDrawer}
          />
        </ErrorBoundary>
      )}

      {/* 🗂️ カレンダー予定項目の追加・削除モーダル（デフォ：二人予定・夫予定・妻予定） */}
      {categoryManagerOpen && (
        <CategoryManagerModal
          categories={activeCategories}
          metadata={store.metadata}
          onClose={() => closeNavLayer(() => setCategoryManagerOpen(false))}
          onUpdateCategories={(nextCats) => {
            const curStore = latestStoreRef.current;
            const nowIso = new Date().toISOString();
            void commitStore({
              ...curStore,
              categories: nextCats,
              categoriesUpdatedAt: nowIso,
            });
            if (
              filterCategory !== 'all' &&
              filterCategory !== 'private' &&
              !nextCats.some((c) => c.id === filterCategory)
            ) {
              setFilterCategory('all');
            }
            showToast('カレンダーの予定項目を更新しました🗂️');
          }}
        />
      )}

      {/* 🎨 シフト種類の登録・かんたん編集モーダル */}
      {shiftManagerOpen && (
        <ShiftStampManagerModal
          stamps={store.stamps}
          initialPartnerId={shiftManagerPartner}
          metadata={store.metadata}
          onClose={() => closeNavLayer(() => setShiftManagerOpen(false))}
          onUpdateStamps={(nextStamps) => {
            const curStore = latestStoreRef.current;
            const nowIso = new Date().toISOString();
            void commitStore({
              ...curStore,
              stamps: nextStamps,
              stampsUpdatedAt: nowIso,
            });
            showToast('勤務リストを更新しました🎨');
          }}
        />
      )}

      {/* 📷 シフト表AI画像自動読み取り ＆ 🏥 ナスカレ一括取込モーダル */}
      {imageOcrOpen && (
        <ShiftImageOcrModal
          year={year}
          month={month}
          activePartner={activePartner}
          metadata={store.metadata}
          stamps={store.stamps}
          onClose={() => closeNavLayer(() => setImageOcrOpen(false))}
          onBulkApplyShiftsAndEvents={handleBulkApplyShiftsAndEvents}
        />
      )}

      {/* 🎙️ 音声で予定を入れるモーダル */}
      {voiceModalOpen && (
        <VoiceEventModal
          selectedDate={selectedDate}
          activePartner={activePartner}
          metadata={store.metadata}
          categories={activeCategories}
          onClose={() => closeNavLayer(() => setVoiceModalOpen(false))}
          onSaveEvent={handleSaveEvent}
          onUpdateShiftDetails={handleUpdateShiftDetails}
        />
      )}

      {/* 📱 iPhone / Android ホーム画面ウィジェット設定モーダル */}
      {widgetGuideOpen && (
        <WidgetGuideModal
          store={store}
          onClose={() => closeNavLayer(() => setWidgetGuideOpen(false))}
          onOpenWidgetPreview={() => {
            setWidgetGuideOpen(false);
            setIsWidgetMode(true);
            replaceNavLayer('widget');
          }}
        />
      )}

      {/* 設定・GitHub暗号化同期・iCal連携・バックアップモーダル */}
      {settingsOpen && (
        <SettingsAndSyncModal
          store={store}
          activePartner={activePartner}
          syncConfig={syncConfig}
          gcalSyncConfig={loadGoogleCalendarSyncConfig(
            store.metadata?.googleCalendarSyncConfig || gcalSyncConfig
          )}
          currentPassword={sessionPassword}
          onClose={() => closeNavLayer(() => setSettingsOpen(false))}
          onUpdateSyncConfig={(nextCfg) => {
            setSyncConfig(nextCfg);
            saveSyncConfig(nextCfg);
          }}
          onUpdatePushNotificationConfig={(nextPushCfg: PushNotificationConfig) => {
            const curStore = latestStoreRef.current;
            const nextStore: CalendarDataStore = {
              ...curStore,
              metadata: {
                ...curStore.metadata,
                pushNotificationConfig: nextPushCfg,
                updatedAt: new Date().toISOString(),
              },
            };
            void commitStore(nextStore, true, false);
          }}
          onUpdateGcalSyncConfig={(nextGcalCfg) => {
            setGcalSyncConfig(nextGcalCfg);
            saveGoogleCalendarSyncConfig(nextGcalCfg);
            const curStore = latestStoreRef.current;
            const nowIso = new Date().toISOString();
            void commitStore({
              ...curStore,
              metadata: {
                ...curStore.metadata,
                googleCalendarSyncConfig: nextGcalCfg,
                updatedAt: nowIso,
              },
            });
          }}
          onTriggerGoogleCalendarSync={handleTriggerGoogleCalendarSync}
          onUpdatePassword={async (newPass) => {
            setSessionPassword(newPass);
            await saveLocalStore(latestStoreRef.current, newPass);
          }}
          onTriggerCloudSync={handleTriggerCloudSync}
          onMergeRemoteStore={async (remoteStore, message) => {
            await saveLocalBackupSnapshot(latestStoreRef.current, '復元前自動', { force: true });
            const restored = buildRestoredStoreFromBackup(latestStoreRef.current, remoteStore);
            void commitStore(restored, true, true);
            showToast(message);
          }}
          onImportEvents={(events) => {
            const curStore = latestStoreRef.current;
            const nextEvents = { ...curStore.events };
            for (const ev of events) {
              nextEvents[ev.id] = ev;
            }
            void commitStore(
              {
                ...curStore,
                events: nextEvents,
              },
              true,
              true
            );
          }}
          onClearAllEvents={handleClearAllEvents}
          onClearAllShifts={handleClearAllShifts}
          onClearAllData={handleClearAllData}
          onUpdatePartnerProfiles={(nameA, avatarA, nameB, avatarB) => {
            const curStore = latestStoreRef.current;
            const nowIso = new Date().toISOString();
            void commitStore({
              ...curStore,
              metadata: {
                ...curStore.metadata,
                partners: {
                  partnerA: {
                    ...curStore.metadata.partners.partnerA,
                    name: nameA,
                    avatar: avatarA,
                    profileUpdatedAt: nowIso,
                  },
                  partnerB: {
                    ...curStore.metadata.partners.partnerB,
                    name: nameB,
                    avatar: avatarB,
                    profileUpdatedAt: nowIso,
                  },
                },
                updatedAt: nowIso,
              },
            });
          }}
          onUpdateWelcomeImageConfig={async (newCfg) => {
            const nowIso = new Date().toISOString();
            const stampedCfg: WelcomeImageConfig = {
              ...newCfg,
              updatedAt: nowIso,
            };
            await saveDedicatedWelcomePhoto(stampedCfg);
            const curStore = latestStoreRef.current;
            const nextStore: CalendarDataStore = {
              ...curStore,
              metadata: {
                ...curStore.metadata,
                welcomeImageConfig: stampedCfg,
                updatedAt: nowIso,
              },
              updatedAt: nowIso,
            };
            void commitStore(nextStore, false, false);
            showToast('📸 この端末の起動時写真を保存しました✨');
          }}
          onPreviewWelcomeImage={(cfg) => {
            setWelcomePreviewConfig(cfg);
            setWelcomeModalOpen(true);
            pushNavLayer('welcomeModal');
          }}
          isShared={Boolean(savedSharedKeyword)}
          onOpenSharedKeywordModal={() => {
            setSettingsOpen(false);
            setSharedKeywordModalOpen(true);
            replaceNavLayer('sharedKeyword');
          }}
          onUnshareCalendar={handleUnshareCalendar}
        />
      )}

      {/* 📸 シフト写真(PNG)画像保存モーダル（ナスカレ風特大表示・予定なし純粋シフトカレンダー） */}
      {shiftExportOpen && (
        <ShiftExportModal
          year={year}
          month={month}
          store={store}
          defaultMode={shiftExportMode}
          onClose={() => closeNavLayer(() => setShiftExportOpen(false))}
        />
      )}

      {/* ✅ 個人タスクカレンダー＆事務所勤務タスク一覧モーダル（Googleタスク自動連係・自分専用） */}
      {taskManagerOpen && (
        <TaskManagerModal
          events={store.events}
          shifts={store.shifts}
          stamps={store.stamps}
          initialSelectedDate={selectedDate}
          activePartner={activePartner}
          metadata={store.metadata}
          categories={activeCategories}
          onClose={() => closeNavLayer(() => setTaskManagerOpen(false))}
          onSaveEvent={handleSaveEvent}
          onSaveEvents={handleSaveEvents}
          onDeleteEvent={handleDeleteEvent}
          onToggleTaskComplete={handleToggleTaskComplete}
          onSyncGoogleTasks={() => {
            void handleTriggerGoogleCalendarSync(undefined, true);
          }}
          onOpenShoppingList={() => {
            setTaskManagerOpen(false);
            setShoppingListOpen(true);
            replaceNavLayer('shoppingList');
          }}
          isSyncing={isSyncing}
        />
      )}

      {/* 🛒 ふたりの買い物・ほしい物リストモーダル（Gemini / Google ToDoリスト自動双方向同期） */}
      {shoppingListOpen && (
        <ShoppingListModal
          events={store.events}
          activePartner={activePartner}
          metadata={store.metadata}
          onClose={() => closeNavLayer(() => setShoppingListOpen(false))}
          onSaveEvent={handleSaveEvent}
          onSaveEvents={handleSaveEvents}
          onDeleteEvent={handleDeleteEvent}
          onClearBoughtItems={(ids) => {
            if (ids.length === 0) return;
            if (!window.confirm(`購入済みの ${ids.length} 件をリストからまとめて消去しますか？`)) {
              return;
            }
            const curStore = latestStoreRef.current;
            const nowIso = new Date().toISOString();
            const nextEvents = { ...curStore.events };
            for (const id of ids) {
              if (nextEvents[id]) {
                nextEvents[id] = {
                  ...nextEvents[id],
                  googleTaskSynced: false,
                  googleTaskSyncedBy: undefined,
                  deletedAt: nowIso,
                  updatedAt: nowIso,
                };
              }
            }
            void commitStore({ ...curStore, events: nextEvents }, true, true, true);
            showToast(`🧹 購入済み ${ids.length} 件を消去しました✨`);
          }}
          onToggleTaskComplete={handleToggleTaskComplete}
          onSyncGoogleTasks={() => {
            void handleTriggerGoogleCalendarSync(undefined, true);
          }}
          onOpenTaskManager={() => {
            setShoppingListOpen(false);
            setTaskManagerOpen(true);
            replaceNavLayer('taskManager');
          }}
          isSyncing={isSyncing}
        />
      )}

      {/* 🔍 予定・タスク・買い物の横断キーワード検索モーダル */}
      {searchModalOpen && (
        <SearchModal
          store={store}
          activePartner={activePartner}
          onClose={() => closeNavLayer(() => setSearchModalOpen(false))}
          onSelectEventDate={(dateStr) => {
            const [ny, nm] = dateStr.split('-').map(Number);
            if (ny && nm) {
              setYear(ny);
              setMonth(nm);
            }
            setSelectedDate(dateStr);
            setSearchModalOpen(false);
            setDayDetailOpen(true);
            setOpenEventFormDirectly(false);
            replaceNavLayer('dayDetail');
          }}
          onOpenTasks={(targetDate?: string) => {
            if (targetDate) {
              const [ny, nm] = targetDate.split('-').map(Number);
              if (ny && nm) {
                setYear(ny);
                setMonth(nm);
              }
              setSelectedDate(targetDate);
            }
            setSearchModalOpen(false);
            setTaskManagerOpen(true);
            replaceNavLayer('taskManager');
          }}
          onOpenShopping={() => {
            setSearchModalOpen(false);
            setShoppingListOpen(true);
            replaceNavLayer('shoppingList');
          }}
        />
      )}

      {/* 📸 起動時お気に入り写真モーダル（ウェルカムフォト・2人の今日シフト・フルスクリーン写真） */}
      {welcomeModalOpen && (
        <WelcomeImageModal
          store={store}
          activePartner={activePartner}
          isPreview={Boolean(welcomePreviewConfig)}
          config={
            welcomePreviewConfig ||
            store.metadata?.welcomeImageConfig || {
              enabled: true,
              dataUrl: '',
              message: '今日も一日お疲れ様💕',
              mode: 'always',
            }
          }
          onClose={() =>
            closeNavLayer(() => {
              setWelcomeModalOpen(false);
              setWelcomePreviewConfig(null);
            })
          }
          onOpenSettings={() => {
            setWelcomeModalOpen(false);
            setWelcomePreviewConfig(null);
            setSettingsOpen(true);
            replaceNavLayer('settings');
          }}
          onUpdateConfig={async (newCfg) => {
            const nowIso = new Date().toISOString();
            const stampedCfg: WelcomeImageConfig = {
              ...newCfg,
              updatedAt: nowIso,
            };
            await saveDedicatedWelcomePhoto(stampedCfg);
            const curStore = latestStoreRef.current;
            const nextStore: CalendarDataStore = {
              ...curStore,
              metadata: {
                ...curStore.metadata,
                welcomeImageConfig: stampedCfg,
                updatedAt: nowIso,
              },
              updatedAt: nowIso,
            };
            void commitStore(nextStore, false, false);
          }}
          onToggleTaskComplete={handleToggleTaskComplete}
        />
      )}

      {/* 🗝️ ふたりの合言葉（初回認証・カレンダー共有）モーダル */}
      <SharedKeywordModal
        isOpen={sharedKeywordModalOpen}
        onClose={() => closeNavLayer(() => setSharedKeywordModalOpen(false))}
        onSubmitKeyword={handleSubmitKeyword}
        isSyncing={isSyncing}
      />

      {/* 💌 相手が打った予定確認モーダル（相手の予定一覧 ＆ すべて既読にするボタン） */}
      {partnerEventsModalOpen && (
        <PartnerEventsModal
          isOpen={partnerEventsModalOpen}
          onClose={() => closeNavLayer(() => setPartnerEventsModalOpen(false))}
          store={store}
          activePartner={activePartner}
          onMarkSeenNow={handleMarkSeenNow}
          onSelectDate={(dateStr) => {
            setPartnerEventsModalOpen(false);
            setSelectedDate(dateStr);
            const [ny, nm] = dateStr.split('-').map(Number);
            setYear(ny);
            setMonth(nm);
            setOpenEventFormDirectly(false);
            setDayDetailOpen(true);
            replaceNavLayer('dayDetail');
          }}
        />
      )}
    </div>
  );
};

export default App;
