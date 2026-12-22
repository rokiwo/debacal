import {
  CalendarCategoryId,
  CalendarDataStore,
  CoupleMetadata,
  GoogleCalendarSyncConfig,
  NotifyTarget,
  PartnerId,
  ScheduleEvent,
  ShiftEntry,
  ShiftSyncDirection,
  StampPreset,
} from '../types/calendar';
import {
  DEFAULT_CATEGORIES,
  formatMinutesShort,
  getEffectivePrivateFor,
  getLocalTodayStr,
  getShiftHolidayWorkMinutes,
  getShiftOvertimeMinutes,
   resolveCategoryInfo,
  rolloverUnfinishedShoppingTasks,
} from './presets';

export const REMINDER_PRESETS: { value: number; label: string }[] = [
  { value: 0, label: '開始時刻（定刻）' },
  { value: 10, label: '10分前' },
  { value: 30, label: '30分前' },
  { value: 60, label: '1時間前' },
  { value: 180, label: '3時間前' },
  { value: 1440, label: '前日（24時間前）' },
];

/**
 * 予定・タスクが指定パートナー（夫 または 妻）の端末に通知すべき対象かどうかを厳密判定
 * - 妻の予定/タスクなら妻の端末（partnerB）のみ true
 * - 夫の予定/タスクなら夫の端末（partnerA）のみ true
 */
export function shouldNotifyPartner(
  ev: ScheduleEvent,
  devicePartnerId: PartnerId
): boolean {
  if (ev.deletedAt || ev.isCompleted) return false;
  const priv = getEffectivePrivateFor(ev);
  if (priv) return priv === devicePartnerId;

  const target: NotifyTarget =
    ev.notifyTarget ||
    (ev.categoryId === 'partnerA'
      ? 'partnerA'
      : ev.categoryId === 'partnerB'
      ? 'partnerB'
      : ev.isTask
      ? ev.createdBy
      : 'both');

  if (target === 'both') return true;
  return target === devicePartnerId;
}

/**
 * 予定・タスクの通知対象ラベルを返す
 */
export function getNotifyTargetLabel(
  ev: ScheduleEvent,
  metadata: CoupleMetadata
): { target: NotifyTarget; label: string; badgeColor: string } {
  const pA = metadata.partners.partnerA;
  const pB = metadata.partners.partnerB;
  const priv = getEffectivePrivateFor(ev);

  const target: NotifyTarget =
    priv ||
    ev.notifyTarget ||
    (ev.categoryId === 'partnerA'
      ? 'partnerA'
      : ev.categoryId === 'partnerB'
      ? 'partnerB'
      : ev.isTask
      ? ev.createdBy
      : 'both');

  if (target === 'partnerA') {
    return {
      target: 'partnerA',
      label: `🔔 ${pA.avatar}${pA.name}の端末のみ通知`,
      badgeColor: 'bg-[#E2F9FC] text-[#126875] border-[#A9E9F2]',
    };
  }
  if (target === 'partnerB') {
    return {
      target: 'partnerB',
      label: `🔔 ${pB.avatar}${pB.name}の端末のみ通知`,
      badgeColor: 'bg-[#F3EAFF] text-[#6638A6] border-[#DEC9FC]',
    };
  }
  return {
    target: 'both',
    label: '🔔 2人の端末に通知',
    badgeColor: 'bg-[#FFE5EC] text-[#9E2A47] border-[#FFC2D1]',
  };
}

function computeTimedEndParts(
  dateStr: string,
  startTime: string,
  endTime?: string,
  explicitEndDate?: string,
  defaultDurationMin = 60
): { endDateStr: string; eh: number; em: number } {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [shRaw, smRaw] = startTime.split(':').map(Number);
  const sh = Number.isFinite(shRaw) ? shRaw : 9;
  const sm = Number.isFinite(smRaw) ? smRaw : 0;
  if (!endTime) {
    const rolled = new Date(y, m - 1, d, sh, sm + defaultDurationMin);
    const rolledDateStr = getLocalTodayStr(rolled);
    return {
      endDateStr:
        explicitEndDate && explicitEndDate > dateStr ? explicitEndDate : rolledDateStr,
      eh: rolled.getHours(),
      em: rolled.getMinutes(),
    };
  }
  const parts = endTime.split(':').map(Number);
  const eh = Number.isFinite(parts[0]) ? parts[0] : sh;
  const em = Number.isFinite(parts[1]) ? parts[1] : 0;
  let endDateStr = explicitEndDate || dateStr;
  if (!explicitEndDate && eh * 60 + em <= sh * 60 + sm) {
    endDateStr = getLocalTodayStr(new Date(y, m - 1, d + 1));
  }
  return {
    endDateStr,
    eh: Math.min(23, Math.max(0, eh)),
    em: Math.min(59, Math.max(0, em)),
  };
}

/**
 * Googleカレンダーの予定・タスク追加URLを生成
 * ※操作中の本人のスマホで開くことで、本人のGoogleカレンダーのみに登録され、本人の端末だけにGoogleカレンダーから通知が届きます。
 */
export function buildGoogleCalendarUrl(
  ev: ScheduleEvent,
  metadata: CoupleMetadata
): string {
  const [y, m, d] = ev.date.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');

  let datesParam = '';
  if (ev.isAllDay || !ev.startTime) {
    // 終日または時間未指定タスクの場合は当日09:00〜09:30（通知が確実に鳴るよう時間枠を設定）
    if (ev.isTask) {
      const startStr = `${y}${pad(m)}${pad(d)}T090000`;
      const endStr = `${y}${pad(m)}${pad(d)}T093000`;
      datesParam = `${startStr}/${endStr}`;
    } else {
      const baseEndDate = ev.endDate && ev.endDate >= ev.date ? ev.endDate : ev.date;
      const [ey, em, ed] = baseEndDate.split('-').map(Number);
      const nextDt = new Date(ey, em - 1, ed + 1);
      const startStr = `${y}${pad(m)}${pad(d)}`;
      const endStr = `${nextDt.getFullYear()}${pad(nextDt.getMonth() + 1)}${pad(
        nextDt.getDate()
      )}`;
      datesParam = `${startStr}/${endStr}`;
    }
  } else {
    const [sh, sm] = ev.startTime.split(':').map(Number);
    const startStr = `${y}${pad(m)}${pad(d)}T${pad(sh)}${pad(sm || 0)}00`;
    const endInfo = computeTimedEndParts(ev.date, ev.startTime, ev.endTime, ev.endDate, 60);
    const [ey, emon, ed] = endInfo.endDateStr.split('-').map(Number);
    const endStr = `${ey}${pad(emon)}${pad(ed)}T${pad(endInfo.eh)}${pad(endInfo.em)}00`;
    datesParam = `${startStr}/${endStr}`;
  }

  const prefix = ev.isTask ? '✅【タスク】' : '';
  const text = `${prefix}${ev.title}`;

  const notifyInfo = getNotifyTargetLabel(ev, metadata);
  const remMin = ev.reminderMinutes ?? 30;
  const remLabel =
    REMINDER_PRESETS.find((r) => r.value === remMin)?.label || `${remMin}分前`;

  const detailsLines = [
    ev.memo ? `メモ: ${ev.memo}` : '',
    `通知対象: ${notifyInfo.label}`,
    `推奨通知タイミング: ${remLabel}`,
    '--- ペアカレ (PairCal) より登録 ---',
  ].filter(Boolean);

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text,
    dates: datesParam,
    details: detailsLines.join('\n'),
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * 指定したパートナー（夫のみ または 妻のみ）の対象タスク・予定・シフトを抽出し、
 * カレンダーの通知アラーム（VALARM）付き .ics ファイルを生成する
 * ※予定・シフトが0件の状態で押された場合も「開けないエラー」にならないよう、確認用のサンプル通知予定を1件含めます。
 */
export function generatePartnerNotificationIcs(
  store: CalendarDataStore,
  targetPartner: PartnerId
): string {
  const partner = store.metadata.partners[targetPartner];
  const stampMap = new Map(store.stamps.map((s) => [s.id, s]));

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FutariCal//GoogleCalendarPartnerSync//JP',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:ペアカレ (${partner.avatar}${partner.name}専用通知)`,
    'X-WR-TIMEZONE:Asia/Tokyo',
  ];

  const pad = (n: number) => String(n).padStart(2, '0');
  const nowStamp =
    new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

  let itemCount = 0;

  // 1. 対象パートナーのシフト（残業・休出・バイト含む）を出力
  const partnerShifts = Object.values(store.shifts).filter(
    (s) => !s.deletedAt && s.partnerId === targetPartner
  );

  for (const s of partnerShifts) {
    const stamp = stampMap.get(s.stampId);
    const label = s.customLabel || stamp?.label || (s.isHolidayWork ? '休日出勤' : 'シフト');
    const icon = stamp?.icon || '📅';
    const [y, m, d] = s.date.split('-').map(Number);
    const dateCompact = `${y}${pad(m)}${pad(d)}`;

    const extraParts: string[] = [];
    const otMin = getShiftOvertimeMinutes(s);
    const holMin = getShiftHolidayWorkMinutes(s);
    if (otMin > 0) extraParts.push(`残業+${formatMinutesShort(otMin)}`);
    if (holMin > 0) extraParts.push(`休出${formatMinutesShort(holMin)}`);
    if (s.subCustomLabel) extraParts.push(`+${s.subCustomLabel}`);
    const extraSuffix = extraParts.length > 0 ? ` (${extraParts.join('/')})` : '';

    const summary = `${partner.avatar}${icon}${label}${extraSuffix}`.replace(/\r?\n/g, ' ');

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:futarical-shift-${s.id}@futarical.local`);
    lines.push(`DTSTAMP:${nowStamp}`);

    const startT = s.startTime || stamp?.startTime;
    const endT = s.endTime || stamp?.endTime;
    if (startT && endT) {
      const [sh, sm] = startT.split(':').map(Number);
      const endInfo = computeTimedEndParts(s.date, startT, endT, undefined, 480);
      const [ey, emon, ed] = endInfo.endDateStr.split('-').map(Number);
      const endCompact = `${ey}${pad(emon)}${pad(ed)}`;
      lines.push(`DTSTART:${dateCompact}T${pad(sh)}${pad(sm || 0)}00`);
      lines.push(`DTEND:${endCompact}T${pad(endInfo.eh)}${pad(endInfo.em)}00`);
    } else {
      const nextDt = new Date(y, m - 1, d + 1);
      const nextCompact = `${nextDt.getFullYear()}${pad(nextDt.getMonth() + 1)}${pad(
        nextDt.getDate()
      )}`;
      lines.push(`DTSTART;VALUE=DATE:${dateCompact}`);
      lines.push(`DTEND;VALUE=DATE:${nextCompact}`);
    }

    lines.push(`SUMMARY:${summary}`);
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${summary}`);
    lines.push('TRIGGER:-PT60M');
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
    itemCount++;
  }

  // 2. 対象パートナーに通知すべき予定＆タスクを出力
  const events = Object.values(store.events).filter((ev) =>
    shouldNotifyPartner(ev, targetPartner)
  );

  for (const ev of events) {
    const [y, m, d] = ev.date.split('-').map(Number);
    const dateCompact = `${y}${pad(m)}${pad(d)}`;

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:futarical-ev-${ev.id}-${targetPartner}@futarical.local`);
    lines.push(`DTSTAMP:${nowStamp}`);

    if (ev.isAllDay && !ev.isTask) {
      const baseEnd = ev.endDate && ev.endDate >= ev.date ? ev.endDate : ev.date;
      const [ey, emon, ed] = baseEnd.split('-').map(Number);
      const nextDt = new Date(ey, emon - 1, ed + 1);
      const nextCompact = `${nextDt.getFullYear()}${pad(
        nextDt.getMonth() + 1
      )}${pad(nextDt.getDate())}`;
      lines.push(`DTSTART;VALUE=DATE:${dateCompact}`);
      lines.push(`DTEND;VALUE=DATE:${nextCompact}`);
    } else {
      const startT = ev.startTime || '09:00';
      const [sh, sm] = startT.split(':').map(Number);
      const endInfo = computeTimedEndParts(ev.date, startT, ev.endTime, ev.endDate, 30);
      const [ey, emon, ed] = endInfo.endDateStr.split('-').map(Number);
      const endCompact = `${ey}${pad(emon)}${pad(ed)}`;
      lines.push(`DTSTART:${dateCompact}T${pad(sh)}${pad(sm || 0)}00`);
      lines.push(`DTEND:${endCompact}T${pad(endInfo.eh)}${pad(endInfo.em)}00`);
    }

    const summary = `${ev.isTask ? '✅【タスク】' : ''}${ev.title}`.replace(
      /\r?\n/g,
      ' '
    );
    lines.push(`SUMMARY:${summary}`);
    if (ev.memo) {
      lines.push(`DESCRIPTION:${ev.memo.replace(/\r?\n/g, '\\n')}`);
    }

    const remMin = ev.reminderMinutes ?? 30;
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${summary}`);
    if (remMin <= 0) {
      lines.push('TRIGGER:PT0M');
    } else {
      lines.push(`TRIGGER:-PT${remMin}M`);
    }
    lines.push('END:VALARM');

    lines.push('END:VEVENT');
    itemCount++;
  }

  // 3. まだ予定もシフトも0件の状態で押された場合、空の.icsでスマホがエラーにならないよう案内イベントを1件入れる
  if (itemCount === 0) {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const dateCompact = `${y}${pad(m)}${pad(d)}`;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:futarical-welcome-${targetPartner}@futarical.local`);
    lines.push(`DTSTAMP:${nowStamp}`);
    lines.push(`DTSTART:${dateCompact}T090000`);
    lines.push(`DTEND:${dateCompact}T093000`);
    lines.push(`SUMMARY:🔔 ペアカレ通知連携テスト（${partner.avatar}${partner.name}専用）`);
    lines.push('DESCRIPTION:ペアカレで予定やシフトを登録してから再度読み込むと、まとめてカレンダーに取り込まれます。');
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push('DESCRIPTION:ペアカレ通知テスト');
    lines.push('TRIGGER:-PT10M');
    lines.push('END:VALARM');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/**
 * スマホ（iPhone / Android）およびPCで .ics カレンダーを確実に開く・共有・保存するヘルパー
 */
export async function openOrShareIcsOnDevice(
  icsText: string,
  filename: string
): Promise<'shared' | 'opened' | 'downloaded'> {
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  // iPhone / iPad Safari の場合は data:text/calendar スキームでOS標準の「カレンダーに追加」画面が直接開く
  if (isIOS) {
    const dataUri = `data:text/calendar;charset=utf-8,${encodeURIComponent(icsText)}`;
    const a = document.createElement('a');
    a.href = dataUri;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return 'opened';
  }

  // Android 等で Web Share API (ファイル共有) が使える場合は「Googleカレンダー」等を直接選べるシートを出す
  try {
    const file = new File([icsText], filename, { type: 'text/calendar;charset=utf-8' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: 'ペアカレ カレンダー連携',
        files: [file],
      });
      return 'shared';
    }
  } catch {
    // キャンセルまたは非対応時は通常ダウンロードへフォールバック
  }

  // PC / 標準ブラウザ向けダウンロード
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  return 'downloaded';
}

// ============================================================================
// 🔄 Googleカレンダー 双方向自動同期エンジン（Google Apps Script Webアプリ連携）
// APIキー不要・OAuth審査不要・GeminiからのGoogleカレンダー予定も自動でペアカレに反映！
// ============================================================================

const LS_GCAL_SYNC_CONFIG_KEY = 'futarical_gcal_sync_config_v1';
export const DEFAULT_PARTNER_A_GAS_URL =
  'https://script.google.com/macros/s/AKfycbwx2LGNbsmqB1vJrCfvWXTj8CC4DAkioE4w9G19ccib7Xz9ss6QaSlCIt5gjJXX1Ohl/exec';
export const DEFAULT_PARTNER_B_CALENDAR_ID = 'kobayansaya1229@gmail.com';

function normalizePartnerBFields(rawGasUrl?: string, rawCalId?: string): {
  partnerBGasUrl: string;
  partnerBCalendarId: string;
} {
  const trimmedGas = (rawGasUrl || '').trim();
  const trimmedCal = (rawCalId || '').trim();

  // もし GAS URL 欄にメールアドレス（@を含み https:// で始まらない文字列）が入力されていたら自動的にカレンダーID欄へ振り替える
  if (trimmedGas && !trimmedGas.startsWith('http') && trimmedGas.includes('@')) {
    return {
      partnerBGasUrl: '',
      partnerBCalendarId: trimmedGas,
    };
  }

  return {
    partnerBGasUrl: trimmedGas.startsWith('http') ? trimmedGas : '',
    partnerBCalendarId:
      trimmedCal && trimmedCal !== 'primary'
        ? trimmedCal
        : trimmedGas.startsWith('http')
        ? trimmedCal || 'primary'
        : DEFAULT_PARTNER_B_CALENDAR_ID,
  };
}

export function loadGoogleCalendarSyncConfig(
  storeConfig?: GoogleCalendarSyncConfig
): GoogleCalendarSyncConfig {
  if (
    storeConfig &&
    (storeConfig.updatedAt !== undefined ||
      storeConfig.partnerAGasUrl ||
      storeConfig.partnerBGasUrl ||
      storeConfig.partnerBCalendarId)
  ) {
    const normB = normalizePartnerBFields(storeConfig.partnerBGasUrl, storeConfig.partnerBCalendarId);
    return {
      enabled: storeConfig.enabled ?? true,
      autoSync: storeConfig.autoSync ?? true,
      partnerAGasUrl:
        storeConfig.partnerAGasUrl !== undefined
          ? storeConfig.partnerAGasUrl || (storeConfig.updatedAt ? '' : DEFAULT_PARTNER_A_GAS_URL)
          : DEFAULT_PARTNER_A_GAS_URL,
      partnerACalendarId: storeConfig.partnerACalendarId ?? 'primary',
      partnerBGasUrl: normB.partnerBGasUrl,
      partnerBCalendarId: normB.partnerBCalendarId,
      sharedCalendarId: storeConfig.sharedCalendarId ?? '',
      partnerAShiftSyncDirection: storeConfig.partnerAShiftSyncDirection,
      partnerBShiftSyncDirection: storeConfig.partnerBShiftSyncDirection,
      syncShifts: storeConfig.syncShifts ?? true,
      syncPartnerShiftsToOwnCalendar: storeConfig.syncPartnerShiftsToOwnCalendar ?? false,
      syncRangePastDays: storeConfig.syncRangePastDays ?? 30,
      syncRangeFutureDays: storeConfig.syncRangeFutureDays ?? 180,
      lastGoogleSyncedAt: storeConfig.lastGoogleSyncedAt,
      updatedAt: storeConfig.updatedAt,
    };
  }
  try {
    const raw = localStorage.getItem(LS_GCAL_SYNC_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as GoogleCalendarSyncConfig;
      const partnerAGasUrl =
        parsed.partnerAGasUrl !== undefined
          ? parsed.partnerAGasUrl || (parsed.updatedAt ? '' : DEFAULT_PARTNER_A_GAS_URL)
          : DEFAULT_PARTNER_A_GAS_URL;
      const normB = normalizePartnerBFields(parsed.partnerBGasUrl, parsed.partnerBCalendarId);
      return {
        enabled: parsed.enabled ?? true,
        autoSync: parsed.autoSync ?? true,
        partnerAGasUrl,
        partnerACalendarId: parsed.partnerACalendarId ?? 'primary',
        partnerBGasUrl: normB.partnerBGasUrl,
        partnerBCalendarId: normB.partnerBCalendarId,
        sharedCalendarId: parsed.sharedCalendarId ?? '',
        partnerAShiftSyncDirection: parsed.partnerAShiftSyncDirection,
        partnerBShiftSyncDirection: parsed.partnerBShiftSyncDirection,
        syncShifts: parsed.syncShifts ?? true,
        syncPartnerShiftsToOwnCalendar: parsed.syncPartnerShiftsToOwnCalendar ?? false,
        syncRangePastDays: parsed.syncRangePastDays ?? 30,
        syncRangeFutureDays: parsed.syncRangeFutureDays ?? 180,
        lastGoogleSyncedAt: parsed.lastGoogleSyncedAt,
        updatedAt: parsed.updatedAt,
      };
    }
  } catch {
    // ignore
  }
  return {
    enabled: true,
    autoSync: true,
    partnerAGasUrl: DEFAULT_PARTNER_A_GAS_URL,
    partnerACalendarId: 'primary',
    partnerBGasUrl: '',
    partnerBCalendarId: DEFAULT_PARTNER_B_CALENDAR_ID,
    sharedCalendarId: '',
    syncShifts: true,
    syncPartnerShiftsToOwnCalendar: false,
    syncRangePastDays: 30,
    syncRangeFutureDays: 120,
  };
}

export function saveGoogleCalendarSyncConfig(config: GoogleCalendarSyncConfig): void {
  try {
    localStorage.setItem(LS_GCAL_SYNC_CONFIG_KEY, JSON.stringify(config));
  } catch {
    // ignore
  }
}

/**
 * Google Apps Script (GAS) にコピペして「ウェブアプリとしてデプロイ」するだけで
 * Googleカレンダー＆Googleタスク(ToDoリスト)とペアカレの完全双方向同期を実現するスクリプト
 */
export function getGoogleAppsScriptTemplateCode(): string {
  return `/**
 * 🐻💕🐰 ペアカレ (PairCal) ⇄ Googleカレンダー ＆ Googleタスク 双方向自動同期ブリッジ (GAS)
 * スマホの Gemini や Googleカレンダー／Google ToDoリストで追加・完了した内容も
 * 自動的にペアカレへ双方向同期されます！
 *
 * 【使い方（1分で完了・APIキー不要）】
 * 1. https://script.google.com/ を開いて「新しいプロジェクト」を作成
 * 2. このコードをすべて貼り付けて保存（Ctrl+S / ⌘+S）
 * 3. ★重要★ 左メニューの「サービス ＋」から「Tasks API」を追加（Googleタスク自動連携に必要）
 * 4. 上の関数選択で「setupAndCheckAuth」を選び「▶ 実行」→ カレンダーと Google ToDoリスト 両方の権限を承認
 * 5. 右上の「デプロイ」＞「新しいデプロイ」（更新時は「デプロイを管理」＞✏️＞新バージョン）
 * 6. 種類の選択（⚙️）で「ウェブアプリ」を選択
 *    - 次のユーザーとして実行：「自分」
 *    - アクセスできるユーザー：「全員」
 * 7. 発行された「ウェブアプリURL (https://script.google.com/macros/s/.../exec)」をペアカレに貼り付けるだけ！
 */

/**
 * 初回セットアップ・動作確認用（GASエディタ上部の「▶ 実行」はこの関数を選択して実行してください）
 */
function setupAndCheckAuth() {
  var cal = CalendarApp.getDefaultCalendar();
  var calName = cal ? cal.getName() : '(未取得)';
  Logger.log('Googleカレンダー接続OK: ' + calName);

  if (!isTasksApiAvailable_()) {
    Logger.log('⚠️ Tasks API サービスが未追加です。左メニューの「サービス ＋」から Tasks API を追加してください。');
    return {
      ok: false,
      calendarName: calName,
      tasksSupported: false,
      error: 'Tasks API サービスが未追加です'
    };
  }

  // GoogleカレンダーとGoogleタスクの両方のOAuth権限を確認（未承認なら承認ダイアログを表示）
  ScriptApp.requireScopes(ScriptApp.AuthMode.FULL, [
    'https://www.googleapis.com/auth/calendar',
    'https://www.googleapis.com/auth/tasks'
  ]);

  var listsRes = Tasks.Tasklists.list({ maxResults: 10 });
  var listsCount = (listsRes && listsRes.items) ? listsRes.items.length : 0;
  Logger.log('Googleタスク接続OK! リスト数=' + listsCount);

  var calApiOk = false;
  if (isCalendarApiAvailable_()) {
    try {
      Calendar.CalendarList.get('primary');
      calApiOk = true;
      Logger.log('Google Calendar API (v3) 超高速モードOK!');
    } catch (calApiErr) {
      Logger.log('Calendar API v3 権限未許可（通常モードで動作します）: ' + calApiErr);
    }
  } else {
    Logger.log('※さらに高速化したい場合は「サービス ＋」から Google Calendar API を追加してください');
  }

  return {
    ok: true,
    calendarName: calName,
    calendarApiSupported: calApiOk,
    tasksSupported: true,
    taskListsCount: listsCount
  };
}

function doGet(e) {
  var _unused = e || {};
  var tasksStatus = checkTasksApiStatus_();
  return jsonResponse_({
    ok: true,
    app: 'PairCal-GoogleCalendar-Tasks-Bridge',
    calendarApiSupported: isCalendarApiAvailable_(),
    tasksSupported: tasksStatus.tasksSupported,
    tasksError: tasksStatus.tasksError,
    message: 'ペアカレ Googleカレンダー＆Googleタスク双方向同期ブリッジが正常に稼働しています✨'
  });
}

function isCalendarApiAvailable_() {
  try {
    return typeof Calendar !== 'undefined' && Calendar && Boolean(Calendar.Events) && typeof Calendar.Events.list === 'function';
  } catch (ignore) {
    return false;
  }
}

function isTasksApiAvailable_() {
  try {
    return typeof Tasks !== 'undefined' && Tasks && Boolean(Tasks.Tasks) && Boolean(Tasks.Tasklists);
  } catch (ignore) {
    return false;
  }
}

function checkTasksApiStatus_() {
  if (!isTasksApiAvailable_()) {
    return {
      tasksSupported: false,
      tasksError: 'GASエディタの「サービス ＋」から Tasks API を追加するとGoogleタスク連携が有効になります。'
    };
  }
  try {
    Tasks.Tasklists.list({ maxResults: 1 });
    return {
      tasksSupported: true,
      tasksError: null
    };
  } catch (err) {
    return {
      tasksSupported: false,
      tasksError: String(err && err.message ? err.message : err)
    };
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var body = JSON.parse(raw);
    if (!body || typeof body !== 'object') body = {};
    var action = body.action || 'sync';

    if (action === 'ping') {
      var calId = body.calendarId || 'primary';
      var cal = calId === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(calId);
      if (!cal) {
        return jsonResponse_({ ok: false, error: '指定されたカレンダーIDが見つかりません: ' + calId });
      }
      var pingTasksStatus = checkTasksApiStatus_();
      return jsonResponse_({
        ok: true,
        calendarName: cal.getName(),
        timeZone: cal.getTimeZone(),
        tasksSupported: pingTasksStatus.tasksSupported,
        tasksError: pingTasksStatus.tasksError
      });
    }

    if (action === 'sync') {
      // ⚡ 買い物リスト・タスク専用高速モード（カレンダー読込を丸ごとスキップして約1〜2秒で完了！）
      if (body.tasksOnly) {
        var fastTaskRes = syncGoogleTasks_(body);
        return jsonResponse_({
          ok: true,
          tasksOnly: true,
          pushedMapping: {},
          remoteEvents: [],
          tasksSupported: fastTaskRes.tasksSupported,
          pushedTaskMapping: fastTaskRes.pushedTaskMapping,
          remoteTasks: fastTaskRes.remoteTasks,
          tasksError: fastTaskRes.tasksError || null
        });
      }
      var result = syncCalendarEvents_(body);
      if (result && result.ok && body.syncTasks) {
        var taskRes = syncGoogleTasks_(body);
        result.tasksSupported = taskRes.tasksSupported;
        result.pushedTaskMapping = taskRes.pushedTaskMapping;
        result.remoteTasks = taskRes.remoteTasks;
        result.tasksError = taskRes.tasksError || null;
      }
      return jsonResponse_(result);
    }

    return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function syncCalendarEvents_(payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  if (isCalendarApiAvailable_()) {
    try {
      return syncCalendarEventsViaApi_(payload);
    } catch (apiErr) {
      // Calendar API v3 が未承認・一時エラー時は自動的に従来の CalendarApp へフォールバック
      Logger.log('Calendar API v3 fallback to CalendarApp: ' + apiErr);
    }
  }
  var calId = payload.calendarId || 'primary';
  var cal = calId === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(calId);
  if (!cal) {
    return { ok: false, error: 'カレンダーが見つかりません (' + calId + ')。カレンダーの共有設定またはIDを確認してください。' };
  }

  var pastDays = Number(payload.pastDays || 30);
  var futureDays = Number(payload.futureDays || 120);
  var now = new Date();
  var startRange = new Date(now.getFullYear(), now.getMonth(), now.getDate() - pastDays - 1, 0, 0, 0);
  var endRange = new Date(now.getFullYear(), now.getMonth(), now.getDate() + futureDays + 1, 23, 59, 59);

  var deletions = Array.isArray(payload.deletions) ? payload.deletions : [];
  var upserts = Array.isArray(payload.upserts) ? payload.upserts : [];
  var hasCalWrites = deletions.length > 0 || upserts.length > 0;
  var calTz = cal.getTimeZone() || Session.getScriptTimeZone() || 'Asia/Tokyo';
  var byPairCalId = {};
  var byGoogleId = {};
  var pushedMapping = {}; // { [paircalEventId]: googleEventId }

  // ⚡ 書き込みがある時だけ事前取得（読み込み専用時は1回取得に削減して2倍高速化）
  if (hasCalWrites) {
  // 1. 期間内のGoogleカレンダー予定を一括取得してインデックス化（繰り返し予定は日付付きIDでも登録して正確な回を特定）
  var existingEvents = cal.getEvents(startRange, endRange);

  for (var i = 0; i < existingEvents.length; i++) {
    var gev = existingEvents[i];
    var gid = gev.getId();
    byGoogleId[gid] = gev;
    try {
      if (gev.isRecurringEvent && gev.isRecurringEvent()) {
        var recStart = gev.isAllDayEvent() ? gev.getAllDayStartDate() : gev.getStartTime();
        var recDateStr = Utilities.formatDate(recStart, calTz, 'yyyy-MM-dd');
        byGoogleId[gid + '__' + recDateStr] = gev;
      }
    } catch (ignore) {}
    var desc = gev.getDescription() || '';
    var m = desc.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
    var pId = (m && m[1]) ? m[1] : '';
    if (!pId) {
      try {
        pId = gev.getTag('paircal_id') || '';
      } catch (ignore) {}
    }
    if (pId) {
      byPairCalId[pId] = gev;
    }
  }

  // 2a. ペアカレ側で削除（またはプライベート化）された予定（deletions配列）をGoogleカレンダーから削除
  for (var di = 0; di < deletions.length; di++) {
    var delItem = deletions[di];
    if (!delItem) continue;
    var delPairId = delItem.paircalId || delItem.id || '';
    var delGidRaw = delItem.googleEventId ? String(delItem.googleEventId).replace(/__\\d{4}-\\d{2}-\\d{2}$/, '') : '';
    var delEv = null;
    if (delItem.googleEventId && byGoogleId[delItem.googleEventId]) {
      delEv = byGoogleId[delItem.googleEventId];
    } else if (delGidRaw && byGoogleId[delGidRaw]) {
      delEv = byGoogleId[delGidRaw];
    } else if (delPairId && byPairCalId[delPairId]) {
      delEv = byPairCalId[delPairId];
    } else if (delGidRaw) {
      try {
        delEv = cal.getEventById(delGidRaw);
      } catch (ignore) {}
    }
    if (delEv) {
      try {
        var delGid = delEv.getId();
        delEv.deleteEvent();
        delete byGoogleId[delGid];
      } catch (ignore) {}
    }
    if (delPairId && byPairCalId[delPairId]) {
      delete byPairCalId[delPairId];
    }
  }

  // 2b. ペアカレ側の変更（新規追加・更新・削除フラグ付き）をGoogleカレンダーへ反映
  for (var j = 0; j < upserts.length; j++) {
    var item = upserts[j];
    if (!item || !item.id || !item.date) continue;

    var upGidRaw = item.googleEventId ? String(item.googleEventId).replace(/__\\d{4}-\\d{2}-\\d{2}$/, '') : '';
    var targetEv = null;
    if (item.googleEventId && byGoogleId[item.googleEventId]) {
      targetEv = byGoogleId[item.googleEventId];
    } else if (upGidRaw && byGoogleId[upGidRaw]) {
      targetEv = byGoogleId[upGidRaw];
    } else if (byPairCalId[item.id]) {
      targetEv = byPairCalId[item.id];
    } else if (upGidRaw) {
      try {
        targetEv = cal.getEventById(upGidRaw);
      } catch (ignore) {}
    }

    // 削除された予定の場合
    if (item.deletedAt) {
      if (targetEv) {
        try {
          targetEv.deleteEvent();
        } catch (ignore) {}
      }
      continue;
    }

    // Googleカレンダー側の更新日時がペアカレ側より新しい場合は上書きしない
    var itemUpdatedMs = item.updatedAt ? (Date.parse(item.updatedAt) || 0) : 0;
    if (targetEv && itemUpdatedMs > 0 && targetEv.getLastUpdated) {
      try {
        var remLastUpd = targetEv.getLastUpdated();
        if (remLastUpd && remLastUpd.getTime() > itemUpdatedMs + 2000) {
          pushedMapping[item.id] = targetEv.getId();
          continue;
        }
      } catch (ignore) {}
    }

    var rawTitle = String(item.title || '予定');
    var titleText = (item.isTask && rawTitle.indexOf('✅') !== 0 ? '✅ ' : '') + rawTitle;
    var descLines = [];
    if (item.memo) descLines.push(item.memo);
    if (item.supportBadges && item.supportBadges.length > 0) {
      descLines.push('サポート: ' + item.supportBadges.join(' / '));
    }
    descLines.push('[PAIRCAL_ID:' + item.id + ']');
    var fullDesc = descLines.join('\\n');

    var dateParts = item.date.split('-');
    var y = Number(dateParts[0]);
    var m = Number(dateParts[1]) - 1;
    var d = Number(dateParts[2]);

    if (item.isAllDay || !item.startTime) {
      var allDayDate = new Date(y, m, d);
      var hasMultiEnd = item.endDate && item.endDate > item.date;
      var allDayEndExclusive = null;
      if (hasMultiEnd) {
        var endP = item.endDate.split('-');
        allDayEndExclusive = new Date(Number(endP[0]), Number(endP[1]) - 1, Number(endP[2]) + 1);
      }
      if (targetEv) {
        var curTitle = targetEv.getTitle();
        var curAllDay = targetEv.isAllDayEvent();
        var curStart = curAllDay && targetEv.getAllDayStartDate ? targetEv.getAllDayStartDate() : targetEv.getStartTime();
        var sameStart = curAllDay && curStart.getFullYear() === y && curStart.getMonth() === m && curStart.getDate() === d;
        var curEnd = curAllDay && targetEv.getAllDayEndDate ? targetEv.getAllDayEndDate() : null;
        var wantEnd = allDayEndExclusive || new Date(y, m, d + 1);
        var sameEnd = curAllDay && curEnd && curEnd.getFullYear() === wantEnd.getFullYear() && curEnd.getMonth() === wantEnd.getMonth() && curEnd.getDate() === wantEnd.getDate();
        if (curTitle !== titleText) targetEv.setTitle(titleText);
        if (!sameStart || !sameEnd) {
          if (allDayEndExclusive && targetEv.setAllDayDates) {
            targetEv.setAllDayDates(allDayDate, allDayEndExclusive);
          } else {
            targetEv.setAllDayDate(allDayDate);
          }
        }
        if ((targetEv.getDescription() || '') !== fullDesc) targetEv.setDescription(fullDesc);
        if (item.reminderMinutes !== undefined) applyReminderIfNeeded_(targetEv, item.reminderMinutes);
      } else {
        if (allDayEndExclusive) {
          targetEv = cal.createAllDayEvent(titleText, allDayDate, allDayEndExclusive, { description: fullDesc });
        } else {
          targetEv = cal.createAllDayEvent(titleText, allDayDate, { description: fullDesc });
        }
        try { targetEv.setTag('paircal_id', item.id); } catch (ignore) {}
        applyReminderIfNeeded_(targetEv, item.reminderMinutes);
      }
    } else {
      var sp = item.startTime.split(':');
      var sh = Number(sp[0] || 9);
      var sm = Number(sp[1] || 0);
      var startDt = new Date(y, m, d, sh, sm, 0);

      var endDt;
      if (item.endTime) {
        var ep = item.endTime.split(':');
        var eh = Number(ep[0]);
        var em = Number(ep[1] || 0);
        var ey = y, emon = m, ed = d;
        if (item.endDate && item.endDate >= item.date) {
          var edParts = item.endDate.split('-');
          ey = Number(edParts[0]);
          emon = Number(edParts[1]) - 1;
          ed = Number(edParts[2]);
        }
        endDt = new Date(ey, emon, ed, eh, em, 0);
        if (!item.endDate && endDt <= startDt) {
          endDt = new Date(y, m, d + 1, eh, em, 0);
        }
      } else {
        endDt = new Date(startDt.getTime() + 60 * 60 * 1000);
      }
      if (endDt <= startDt) {
        endDt = new Date(startDt.getTime() + 30 * 60 * 1000);
      }

      if (targetEv) {
        if (targetEv.getTitle() !== titleText) targetEv.setTitle(titleText);
        if (targetEv.isAllDayEvent() || Math.abs(targetEv.getStartTime().getTime() - startDt.getTime()) > 1000 || Math.abs(targetEv.getEndTime().getTime() - endDt.getTime()) > 1000) {
          targetEv.setTime(startDt, endDt);
        }
        if ((targetEv.getDescription() || '') !== fullDesc) targetEv.setDescription(fullDesc);
        if (item.reminderMinutes !== undefined) applyReminderIfNeeded_(targetEv, item.reminderMinutes);
      } else {
        targetEv = cal.createEvent(titleText, startDt, endDt, { description: fullDesc });
        try { targetEv.setTag('paircal_id', item.id); } catch (ignore) {}
        applyReminderIfNeeded_(targetEv, item.reminderMinutes);
      }
    }

    if (targetEv) {
      pushedMapping[item.id] = targetEv.getId();
    }
  }
  } // end if (hasCalWrites)

  // 3. Googleカレンダー側の最新予定一覧を取得してペアカレへ返す（Gemini等で追加された予定も含む！）
  var refreshedEvents = cal.getEvents(startRange, endRange);
  var remoteList = [];
  var tz = calTz;

  for (var k = 0; k < refreshedEvents.length; k++) {
    var ev = refreshedEvents[k];
    var rawGEventId = ev.getId();
    var rawDesc = ev.getDescription() || '';
    var match = rawDesc.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
    var paircalId = (match && match[1]) ? match[1] : '';
    if (!paircalId) {
      try {
        paircalId = ev.getTag('paircal_id') || '';
      } catch (ignore) {}
    }

    var cleanMemo = rawDesc
      .replace(/\\n?\\[PAIRCAL_ID:[^\\]]+\\]/g, '')
      .replace(/(?:^|\\n)サポート: [^\\n]*/g, '')
      .trim();
    var isAllDay = ev.isAllDayEvent();
    var startDateObj = isAllDay ? ev.getAllDayStartDate() : ev.getStartTime();
    var endDateObj = isAllDay ? ev.getAllDayEndDate() : ev.getEndTime();

    var dateStr = Utilities.formatDate(startDateObj, tz, 'yyyy-MM-dd');
    var endDateStr = null;
    if (isAllDay && endDateObj) {
      var inclEnd = Utilities.formatDate(new Date(endDateObj.getTime() - 12 * 60 * 60 * 1000), tz, 'yyyy-MM-dd');
      if (inclEnd > dateStr) endDateStr = inclEnd;
    } else if (!isAllDay && endDateObj) {
      var timedEndDate = Utilities.formatDate(endDateObj, tz, 'yyyy-MM-dd');
      if (timedEndDate > dateStr) endDateStr = timedEndDate;
    }
    var startTimeStr = isAllDay ? '' : Utilities.formatDate(startDateObj, tz, 'HH:mm');
    var endTimeStr = isAllDay ? '' : Utilities.formatDate(endDateObj, tz, 'HH:mm');
    var isRec = false;
    try { isRec = Boolean(ev.isRecurringEvent && ev.isRecurringEvent()); } catch (ignore) {}
    var gEventId = isRec ? (rawGEventId + '__' + dateStr) : rawGEventId;

    var lastUpdatedObj = ev.getLastUpdated ? ev.getLastUpdated() : new Date();
    var updatedIso = lastUpdatedObj ? lastUpdatedObj.toISOString() : new Date().toISOString();

    remoteList.push({
      googleEventId: gEventId,
      paircalId: paircalId || null,
      title: ev.getTitle() || '(無題の予定)',
      date: dateStr,
      endDate: endDateStr,
      isAllDay: isAllDay,
      startTime: startTimeStr || null,
      endTime: endTimeStr || null,
      memo: cleanMemo || null,
      updatedAt: updatedIso
    });
  }

  return {
    ok: true,
    calendarName: cal.getName(),
    pushedMapping: pushedMapping,
    idMap: pushedMapping,
    remoteEvents: remoteList,
    events: remoteList,
    syncedAt: new Date().toISOString()
  };
}

function addDaysYmd_(ymd, deltaDays) {
  var p = String(ymd || '').split('-');
  var dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + deltaDays));
  var y = dt.getUTCFullYear();
  var m = ('0' + (dt.getUTCMonth() + 1)).slice(-2);
  var d = ('0' + dt.getUTCDate()).slice(-2);
  return y + '-' + m + '-' + d;
}

function syncCalendarEventsViaApi_(payload) {
  var calId = payload.calendarId || 'primary';
  var calName = calId;
  var calTz = Session.getScriptTimeZone() || 'Asia/Tokyo';
  try {
    var calMeta = Calendar.CalendarList.get(calId);
    if (calMeta) {
      if (calMeta.summary) calName = calMeta.summary;
      if (calMeta.timeZone) calTz = calMeta.timeZone;
    }
  } catch (metaErr) {
    try {
      var calDirect = Calendar.Calendars.get(calId);
      if (calDirect) {
        if (calDirect.summary) calName = calDirect.summary;
        if (calDirect.timeZone) calTz = calDirect.timeZone;
      }
    } catch (ignore) {}
  }

  var pastDays = Number(payload.pastDays || 30);
  var futureDays = Number(payload.futureDays || 180);
  var now = new Date();
  var startRange = new Date(now.getFullYear(), now.getMonth(), now.getDate() - pastDays - 1, 0, 0, 0);
  var endRange = new Date(now.getFullYear(), now.getMonth(), now.getDate() + futureDays + 1, 23, 59, 59);

  var deletions = Array.isArray(payload.deletions) ? payload.deletions : [];
  var upserts = Array.isArray(payload.upserts) ? payload.upserts : [];
  var pushedMapping = {};

  // 1. Calendar API v3 で期間内の予定を一括JSON取得（CalendarApp比 3〜5倍高速＆1往復のみ！）
  var eventsList = [];
  var pageToken = null;
  do {
    var listOpts = {
      timeMin: startRange.toISOString(),
      timeMax: endRange.toISOString(),
      singleEvents: true,
      maxResults: 2500,
      fields: 'nextPageToken,items(id,iCalUID,recurringEventId,summary,description,start,end,updated,status)'
    };
    if (pageToken) listOpts.pageToken = pageToken;
    var res = Calendar.Events.list(calId, listOpts);
    var pageItems = (res && res.items) ? res.items : [];
    for (var pi = 0; pi < pageItems.length; pi++) {
      if (pageItems[pi] && pageItems[pi].status !== 'cancelled') {
        eventsList.push(pageItems[pi]);
      }
    }
    pageToken = (res && res.nextPageToken) ? res.nextPageToken : null;
  } while (pageToken);

  var byAnyId = {};
  var byPairCalId = {};
  var removedApiIds = {};

  for (var i = 0; i < eventsList.length; i++) {
    var ev0 = eventsList[i];
    if (!ev0 || !ev0.id) continue;
    var ev0AllDay = Boolean(ev0.start && ev0.start.date);
    var ev0Date = ev0AllDay
      ? ev0.start.date
      : (ev0.start && ev0.start.dateTime ? Utilities.formatDate(new Date(ev0.start.dateTime), calTz, 'yyyy-MM-dd') : '');
    byAnyId[ev0.id] = ev0;
    if (ev0.iCalUID) {
      byAnyId[ev0.iCalUID] = ev0;
    }
    if (ev0.recurringEventId && ev0Date) {
      byAnyId[ev0.id + '__' + ev0Date] = ev0;
      if (ev0.iCalUID) {
        byAnyId[ev0.iCalUID + '__' + ev0Date] = ev0;
      }
    }
    var d0 = ev0.description || '';
    var m0 = d0.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
    if (m0 && m0[1]) {
      byPairCalId[m0[1]] = ev0;
    }
  }

  // 2a. 削除反映（メモリ上からも除外して再取得不要に）
  for (var di = 0; di < deletions.length; di++) {
    var delItem = deletions[di];
    if (!delItem) continue;
    var delPairId = delItem.paircalId || delItem.id || '';
    var delGidRaw = delItem.googleEventId ? String(delItem.googleEventId).replace(/__\\d{4}-\\d{2}-\\d{2}$/, '') : '';
    var delEv = (delItem.googleEventId && byAnyId[delItem.googleEventId]) ||
      (delGidRaw && byAnyId[delGidRaw]) ||
      (delPairId && byPairCalId[delPairId]) ||
      null;
    if (delEv && delEv.id) {
      try {
        Calendar.Events.remove(calId, delEv.id);
        removedApiIds[delEv.id] = true;
      } catch (ignore) {}
    }
  }

  // 2b. 追加・更新反映（Calendar API v3 なので終日⇔時間指定切替もエラーゼロ）
  for (var j = 0; j < upserts.length; j++) {
    var item = upserts[j];
    if (!item || !item.id || !item.date) continue;

    var upGidRaw = item.googleEventId ? String(item.googleEventId).replace(/__\\d{4}-\\d{2}-\\d{2}$/, '') : '';
    var targetEv = (item.googleEventId && byAnyId[item.googleEventId]) ||
      (upGidRaw && byAnyId[upGidRaw]) ||
      byPairCalId[item.id] ||
      null;
    if (targetEv && removedApiIds[targetEv.id]) {
      targetEv = null;
    }

    if (item.deletedAt) {
      if (targetEv && targetEv.id) {
        try {
          Calendar.Events.remove(calId, targetEv.id);
          removedApiIds[targetEv.id] = true;
        } catch (ignore) {}
      }
      continue;
    }

    var itemUpdatedMs = item.updatedAt ? (Date.parse(item.updatedAt) || 0) : 0;
    if (targetEv && itemUpdatedMs > 0 && targetEv.updated) {
      var remUpdMs = Date.parse(targetEv.updated) || 0;
      if (remUpdMs > itemUpdatedMs + 2000) {
        pushedMapping[item.id] = targetEv.iCalUID || targetEv.id;
        continue;
      }
    }

    var rawTitle = String(item.title || '予定');
    var titleText = (item.isTask && rawTitle.indexOf('✅') !== 0 ? '✅ ' : '') + rawTitle;
    var descLines = [];
    if (item.memo) descLines.push(item.memo);
    if (item.supportBadges && item.supportBadges.length > 0) {
      descLines.push('サポート: ' + item.supportBadges.join(' / '));
    }
    descLines.push('[PAIRCAL_ID:' + item.id + ']');
    var fullDesc = descLines.join('\\n');

    var resource = {
      summary: titleText,
      description: fullDesc
    };

    if (item.isAllDay || !item.startTime) {
      var endIncl = (item.endDate && item.endDate > item.date) ? item.endDate : item.date;
      resource.start = { date: item.date };
      resource.end = { date: addDaysYmd_(endIncl, 1) };
    } else {
      var dp = item.date.split('-');
      var y = Number(dp[0]), m = Number(dp[1]) - 1, d = Number(dp[2]);
      var sp = item.startTime.split(':');
      var sh = Number(sp[0] || 9), sm = Number(sp[1] || 0);
      var startDt = new Date(y, m, d, sh, sm, 0);
      var endDt;
      if (item.endTime) {
        var ep = item.endTime.split(':');
        var eh = Number(ep[0]), em = Number(ep[1] || 0);
        var ey = y, emon = m, ed = d;
        if (item.endDate && item.endDate >= item.date) {
          var edp = item.endDate.split('-');
          ey = Number(edp[0]); emon = Number(edp[1]) - 1; ed = Number(edp[2]);
        }
        endDt = new Date(ey, emon, ed, eh, em, 0);
        if (!item.endDate && endDt <= startDt) {
          endDt = new Date(y, m, d + 1, eh, em, 0);
        }
      } else {
        endDt = new Date(startDt.getTime() + 60 * 60 * 1000);
      }
      if (endDt <= startDt) {
        endDt = new Date(startDt.getTime() + 30 * 60 * 1000);
      }
      resource.start = {
        dateTime: Utilities.formatDate(startDt, calTz, "yyyy-MM-dd'T'HH:mm:ssXXX"),
        timeZone: calTz
      };
      resource.end = {
        dateTime: Utilities.formatDate(endDt, calTz, "yyyy-MM-dd'T'HH:mm:ssXXX"),
        timeZone: calTz
      };
    }

    if (item.reminderMinutes !== undefined && item.reminderMinutes !== null) {
      var rMin = Number(item.reminderMinutes);
      if (rMin >= 0 && rMin <= 40320) {
        resource.reminders = {
          useDefault: false,
          overrides: [{ method: 'popup', minutes: rMin }]
        };
      }
    }

    var savedEv = null;
    if (targetEv && targetEv.id) {
      var curStartKey = (targetEv.start && (targetEv.start.date || targetEv.start.dateTime)) || '';
      var curEndKey = (targetEv.end && (targetEv.end.date || targetEv.end.dateTime)) || '';
      var wantStartKey = resource.start.date || resource.start.dateTime || '';
      var wantEndKey = resource.end.date || resource.end.dateTime || '';
      var hasDiff = (targetEv.summary || '') !== titleText ||
        (targetEv.description || '') !== fullDesc ||
        curStartKey !== wantStartKey ||
        curEndKey !== wantEndKey ||
        item.reminderMinutes !== undefined;
      if (hasDiff) {
        savedEv = Calendar.Events.update(resource, calId, targetEv.id);
        for (var ei = 0; ei < eventsList.length; ei++) {
          if (eventsList[ei] && eventsList[ei].id === targetEv.id) {
            eventsList[ei] = savedEv;
            break;
          }
        }
      } else {
        savedEv = targetEv;
      }
    } else {
      savedEv = Calendar.Events.insert(resource, calId);
      if (savedEv && savedEv.id) {
        eventsList.push(savedEv);
      }
    }

    if (savedEv && (savedEv.iCalUID || savedEv.id)) {
      pushedMapping[item.id] = savedEv.iCalUID || savedEv.id;
    }
  }

  // 3. メモリ上の最新一覧からそのまま返却（2回目のAPI取得ゼロ！）
  var remoteList = [];
  for (var k = 0; k < eventsList.length; k++) {
    var ev = eventsList[k];
    if (!ev || !ev.id || ev.status === 'cancelled' || removedApiIds[ev.id]) continue;
    var isAllDay = Boolean(ev.start && ev.start.date);
    var dateStr = '';
    var endDateStr = null;
    var startTimeStr = '';
    var endTimeStr = '';

    if (isAllDay) {
      dateStr = ev.start.date;
      if (ev.end && ev.end.date) {
        var inclEnd = addDaysYmd_(ev.end.date, -1);
        if (inclEnd > dateStr) endDateStr = inclEnd;
      }
    } else if (ev.start && ev.start.dateTime) {
      var sObj = new Date(ev.start.dateTime);
      dateStr = Utilities.formatDate(sObj, calTz, 'yyyy-MM-dd');
      startTimeStr = Utilities.formatDate(sObj, calTz, 'HH:mm');
      if (ev.end && ev.end.dateTime) {
        var eObj = new Date(ev.end.dateTime);
        var eDateStr = Utilities.formatDate(eObj, calTz, 'yyyy-MM-dd');
        if (eDateStr > dateStr) endDateStr = eDateStr;
        endTimeStr = Utilities.formatDate(eObj, calTz, 'HH:mm');
      }
    } else {
      continue;
    }

    var rawDesc = ev.description || '';
    var match = rawDesc.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
    var paircalId = (match && match[1]) ? match[1] : '';
    var cleanMemo = rawDesc
      .replace(/\\n?\\[PAIRCAL_ID:[^\\]]+\\]/g, '')
      .replace(/(?:^|\\n)サポート: [^\\n]*/g, '')
      .trim();

    var rawGEventId = ev.iCalUID || ev.id;
    var gEventId = ev.recurringEventId ? (rawGEventId + '__' + dateStr) : rawGEventId;
    var updatedIso = ev.updated || new Date().toISOString();

    remoteList.push({
      googleEventId: gEventId,
      paircalId: paircalId || null,
      title: ev.summary || '(無題の予定)',
      date: dateStr,
      endDate: endDateStr,
      isAllDay: isAllDay,
      startTime: startTimeStr || null,
      endTime: endTimeStr || null,
      memo: cleanMemo || null,
      updatedAt: updatedIso
    });
  }

  return {
    ok: true,
    calendarName: calName,
    calendarApiUsed: true,
    pushedMapping: pushedMapping,
    idMap: pushedMapping,
    remoteEvents: remoteList,
    events: remoteList,
    syncedAt: new Date().toISOString()
  };
}

function applyReminderIfNeeded_(ev, reminderMinutes) {
  try {
    if (!ev) return;
    if (reminderMinutes !== undefined && reminderMinutes !== null) {
      ev.removeAllReminders();
      var min = Number(reminderMinutes);
      if (min >= 0 && min <= 40320) {
        ev.addPopupReminder(min);
      }
    }
  } catch (ignore) {}
}

function fetchAllGoogleTasksMap_(taskLists) {
  var items = [];
  var byGoogleTaskId = {};
  var byPairCalId = {};
  var lists = Array.isArray(taskLists) ? taskLists : [];
  // ⚡ 高速化：未完了タスクは全件取得しつつ、過去の完了済みタスクは直近14日分のみ取得（数ヶ月前の完了履歴の大量ページ送りを防止）
  var completedMinIso = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();

  for (var li = 0; li < lists.length; li++) {
    var listId = lists[li] && lists[li].id ? lists[li].id : '';
    if (!listId) continue;
    var pageToken = null;
    do {
      var opts = {
        showCompleted: true,
        showHidden: true,
        completedMin: completedMinIso,
        maxResults: 100
      };
      if (pageToken) {
        opts.pageToken = pageToken;
      }
      var res = Tasks.Tasks.list(listId, opts);
      var listItems = (res && res.items) ? res.items : [];
      for (var ti = 0; ti < listItems.length; ti++) {
        var t = listItems[ti];
        if (!t || !t.id || t.deleted) continue;
        var entry = { task: t, listId: listId, listTitle: (lists[li] && lists[li].title) ? lists[li].title : '' };
        items.push(entry);
        byGoogleTaskId[t.id] = entry;
        var notes = t.notes || '';
        var m = notes.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
        if (m && m[1]) {
          byPairCalId[m[1]] = entry;
        }
      }
      pageToken = res && res.nextPageToken ? res.nextPageToken : null;
    } while (pageToken);
  }

  return {
    items: items,
    byGoogleTaskId: byGoogleTaskId,
    byPairCalId: byPairCalId
  };
}

function syncGoogleTasks_(payload) {
  payload = payload && typeof payload === 'object' ? payload : {};
  if (!isTasksApiAvailable_()) {
    return {
      tasksSupported: false,
      pushedTaskMapping: {},
      remoteTasks: [],
      tasksError: 'GASエディタの「サービス ＋」から Tasks API を追加するとGoogleタスク連携が有効になります。'
    };
  }

  try {
    var listsRes = Tasks.Tasklists.list({ maxResults: 100 });
    var taskLists = (listsRes && listsRes.items) ? listsRes.items.slice() : [];
    var defaultListId = '@default';
    try {
      var defList = Tasks.Tasklists.get('@default');
      if (defList && defList.id) {
        defaultListId = defList.id;
      }
    } catch (ignore) {
      if (taskLists.length > 0 && taskLists[0].id) {
        defaultListId = taskLists[0].id;
      }
    }
    var hasDefaultInLists = false;
    for (var dl = 0; dl < taskLists.length; dl++) {
      if (taskLists[dl].id === defaultListId) {
        hasDefaultInLists = true;
        break;
      }
    }
    if (!hasDefaultInLists && defaultListId) {
      taskLists.unshift({ id: defaultListId, title: '' });
    }

    // レシピ・冷蔵庫アプリ連携用「買い物リスト」が存在すれば、新規買い物アイテムはそこへ自動登録する
    var listTitleById = {};
    var shoppingListId = '';
    for (var sl = 0; sl < taskLists.length; sl++) {
      var tList = taskLists[sl];
      if (!tList || !tList.id) continue;
      var tTitle = String(tList.title || '').trim();
      listTitleById[tList.id] = tTitle;
      if (tTitle === '買い物リスト') {
        shoppingListId = tList.id;
      } else if (!shoppingListId && /買い物|買う|ショッピング/i.test(tTitle)) {
        shoppingListId = tList.id;
      }
    }

    var state = fetchAllGoogleTasksMap_(taskLists);
    var removedTaskIds = {};

    // 1. ペアカレで削除されたタスクを Google Tasks から削除
    var taskDeletions = Array.isArray(payload.taskDeletions) ? payload.taskDeletions : [];
    for (var di = 0; di < taskDeletions.length; di++) {
      var delItem = taskDeletions[di];
      if (!delItem) continue;
      var foundDel = (delItem.googleTaskId && state.byGoogleTaskId[delItem.googleTaskId]) ||
        (delItem.id && state.byPairCalId[delItem.id]) ||
        null;
      var delListId = foundDel ? foundDel.listId : (delItem.googleTaskListId || defaultListId);
      var delTaskId = foundDel ? foundDel.task.id : delItem.googleTaskId;
      if (delListId && delTaskId) {
        try {
          Tasks.Tasks.remove(delListId, delTaskId);
          removedTaskIds[delTaskId] = true;
        } catch (ignore) {}
      }
    }

    // 2. ペアカレのタスク（追加・編集・完了/未完了）を Google Tasks へ反映
    var taskUpserts = Array.isArray(payload.taskUpserts) ? payload.taskUpserts : [];
    var pushedTaskMapping = {};

    for (var ui = 0; ui < taskUpserts.length; ui++) {
      var item = taskUpserts[ui];
      if (!item || !item.id) continue;

      var target = (item.googleTaskId && state.byGoogleTaskId[item.googleTaskId]) ||
        state.byPairCalId[item.id] ||
        null;

      if (!target && item.googleTaskId) {
        try {
          var fallbackListId = item.googleTaskListId || defaultListId;
          var fetched = Tasks.Tasks.get(fallbackListId, item.googleTaskId);
          if (fetched && fetched.id && !fetched.deleted) {
            target = { task: fetched, listId: fallbackListId };
          }
        } catch (ignore) {}
      }

      var titleText = (item.title || 'タスク').trim();
      var descLines = [];
      if (item.memo) descLines.push(String(item.memo).trim());
      descLines.push('[PAIRCAL_ID:' + item.id + ']');
      var fullNotes = descLines.join('\\n').trim();
      var wantDueDate = item.date ? String(item.date).slice(0, 10) : '';
      var dueIso = wantDueDate ? (wantDueDate + 'T00:00:00.000Z') : null;
      var wantCompleted = Boolean(item.isCompleted);

      if (target) {
        var remUpdatedMs = target.task.updated ? (Date.parse(target.task.updated) || 0) : 0;
        var itemUpdatedMs = item.updatedAt ? (Date.parse(item.updatedAt) || 0) : Date.now();
        if (remUpdatedMs > itemUpdatedMs + 2000) {
          pushedTaskMapping[item.id] = {
            googleTaskId: target.task.id,
            googleTaskListId: target.listId
          };
          continue;
        }

        var curStatus = target.task.status === 'completed';
        var curTitle = (target.task.title || '').trim();
        var curNotes = (target.task.notes || '').trim();
        var curDueDate = target.task.due ? String(target.task.due).slice(0, 10) : '';
        var hasDiff = curTitle !== titleText ||
          curStatus !== wantCompleted ||
          curNotes !== fullNotes ||
          curDueDate !== wantDueDate;

        if (hasDiff) {
          // 読み取り専用プロパティ(etag/selfLink/links/updated/position/hidden等)を除いた最小リソースで更新
          var resObj = {
            id: target.task.id,
            title: titleText,
            notes: fullNotes,
            status: wantCompleted ? 'completed' : 'needsAction'
          };
          if (dueIso) {
            resObj.due = dueIso;
          } else {
            resObj.due = null;
          }
          if (wantCompleted) {
            resObj.completed = target.task.completed || item.updatedAt || new Date().toISOString();
          }
          var updatedTask = Tasks.Tasks.update(resObj, target.listId, target.task.id);
          if (updatedTask && updatedTask.id) {
            target.task = updatedTask;
          }
          pushedTaskMapping[item.id] = {
            googleTaskId: (updatedTask && updatedTask.id) ? updatedTask.id : target.task.id,
            googleTaskListId: target.listId
          };
        } else {
          pushedTaskMapping[item.id] = {
            googleTaskId: target.task.id,
            googleTaskListId: target.listId
          };
        }
      } else {
        var isShoppingPayload = fullNotes.indexOf('[PAIRCAL_SHOPPING:') !== -1;
        var insertListId = (isShoppingPayload && shoppingListId) ? shoppingListId : defaultListId;
        var newTaskRes = {
          title: titleText,
          notes: fullNotes,
          status: wantCompleted ? 'completed' : 'needsAction'
        };
        if (dueIso) {
          newTaskRes.due = dueIso;
        }
        if (wantCompleted) {
          newTaskRes.completed = item.updatedAt || new Date().toISOString();
        }
        var createdTask = Tasks.Tasks.insert(newTaskRes, insertListId);
        if (createdTask && createdTask.id) {
          state.items.push({
            task: createdTask,
            listId: insertListId,
            listTitle: listTitleById[insertListId] || ''
          });
          pushedTaskMapping[item.id] = {
            googleTaskId: createdTask.id,
            googleTaskListId: insertListId
          };
        }
      }
    }

    // 3. メモリ上の最新タスクリストをそのまま返却（書き込み後の2回目全件再取得を廃止して約2倍高速化！）
    var remoteTasks = [];

    for (var ri = 0; ri < state.items.length; ri++) {
      var entry = state.items[ri];
      var gt = entry.task;
      if (!gt || !gt.id || removedTaskIds[gt.id]) continue;
      var rawNotes = gt.notes || '';
      var pMatch = rawNotes.match(/\\[PAIRCAL_ID:([^\\]]+)\\]/);
      var pId = (pMatch && pMatch[1]) ? pMatch[1] : null;
      var cleanMemo = rawNotes.replace(/\\n?\\[PAIRCAL_ID:[^\\]]+\\]/g, '').trim();
      var dueStr = gt.due ? String(gt.due).slice(0, 10) : null;
      var completedFlag = gt.status === 'completed';

      remoteTasks.push({
        googleTaskId: gt.id,
        googleTaskListId: entry.listId,
        googleTaskListTitle: entry.listTitle || null,
        paircalId: pId,
        title: (gt.title || '').trim() || '(無題のタスク)',
        date: dueStr,
        memo: cleanMemo || null,
        isCompleted: completedFlag,
        completedAt: gt.completed || null,
        updatedAt: gt.updated || gt.completed || new Date().toISOString()
      });
    }

    return {
      tasksSupported: true,
      pushedTaskMapping: pushedTaskMapping,
      remoteTasks: remoteTasks,
      tasksError: null
    };
  } catch (err) {
    return {
      tasksSupported: false,
      pushedTaskMapping: {},
      remoteTasks: [],
      tasksError: String(err && err.message ? err.message : err)
    };
  }
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj || {}))
    .setMimeType(ContentService.MimeType.JSON);
}
`;
}

interface GasRemoteEventItem {
  googleEventId: string;
  paircalId?: string | null;
  title: string;
  date: string;
  endDate?: string | null;
  isAllDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  memo?: string | null;
  updatedAt: string;
}

function stableGoogleIdKey(rawId: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < rawId.length; i++) {
    const ch = rawId.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  const tail = rawId.replace(/[^a-zA-Z0-9]/g, '').slice(-12);
  return `${hex}_${tail}`;
}

interface GasRemoteTaskItem {
  googleTaskId: string;
  googleTaskListId?: string | null;
  googleTaskListTitle?: string | null;
  paircalId?: string | null;
  title: string;
  date?: string | null;
  memo?: string | null;
  isCompleted: boolean;
  completedAt?: string | null;
  updatedAt: string;
}

interface GasPushedTaskMappingEntry {
  googleTaskId: string;
  googleTaskListId?: string;
}

interface GasSyncResponse {
  ok: boolean;
  error?: string;
  calendarName?: string;
  pushedMapping?: Record<string, string>;
  idMap?: Record<string, string>;
  remoteEvents?: GasRemoteEventItem[];
  events?: GasRemoteEventItem[];
  tasksSupported?: boolean;
  pushedTaskMapping?: Record<string, GasPushedTaskMappingEntry>;
  remoteTasks?: GasRemoteTaskItem[];
  tasksError?: string | null;
  syncedAt?: string;
}

/**
 * GAS エンドポイントへ疎通テスト（Ping）を送信
 */
export async function testGoogleCalendarGasConnection(
  gasUrl: string,
  calendarId = 'primary'
): Promise<{
  ok: boolean;
  calendarName?: string;
  tasksSupported?: boolean;
  tasksError?: string | null;
  error?: string;
}> {
  const cleanUrl = gasUrl.trim();
  if (!cleanUrl) {
    return { ok: false, error: 'GAS ウェブアプリURLを入力してください' };
  }
  try {
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action: 'ping',
        calendarId: calendarId.trim() || 'primary',
      }),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          error: `アクセス権限エラー (${res.status})：GASの「デプロイを管理」＞✏️編集 で「アクセスできるユーザー」を「全員」に変更してデプロイしてください`,
        };
      }
      return { ok: false, error: `HTTPエラー (${res.status})` };
    }
    const text = await res.text();
    if (text.trim().startsWith('<!DOCTYPE') || text.includes('accounts.google.com')) {
      return {
        ok: false,
        error:
          'Googleログイン画面が返されました：GASの「デプロイを管理」＞✏️編集 で「アクセスできるユーザー」を「全員」に変更してデプロイしてください',
      };
    }
    const data = JSON.parse(text) as GasSyncResponse;
    if (!data.ok) {
      return { ok: false, error: data.error || 'カレンダーの接続に失敗しました' };
    }
    return {
      ok: true,
      calendarName: data.calendarName || 'Googleカレンダー',
      tasksSupported: data.tasksSupported,
      tasksError: data.tasksError || null,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? `通信エラー: ${err.message}（GASのデプロイ設定で「アクセスできるユーザー：全員」になっているか確認してください）`
          : '通信エラーが発生しました',
    };
  }
}

/**
 * 指定したカレンダーターゲット（partnerA / partnerB / shared）が同期対象とすべきペアカレ予定か判定
 */
function shouldSyncEventToTarget(
  ev: ScheduleEvent,
  targetKey: 'partnerA' | 'partnerB' | 'shared',
  hasSharedCalendar: boolean
): boolean {
  const priv = getEffectivePrivateFor(ev);

  // タスクの場合：
  // Google Tasks (ToDoリスト) 側へ同期するためGoogleカレンダーには重複書き出ししない。
  // ただし従来のGoogleカレンダー由来レガシータスク（googleTaskId未紐付けかつgoogleEventIdあり）のみ維持する。
  if (ev.isTask) {
    if (
      ev.syncedFromGoogle &&
      !ev.googleTaskId &&
      Boolean(ev.googleEventId || ev.googleEventIds?.[targetKey])
    ) {
      return priv === targetKey;
    }
    return false;
  }

  // プライベート予定は本人のカレンダーのみに同期し、相手や共有カレンダーには出さない
  if (priv) {
    return priv === targetKey;
  }

  if (targetKey === 'shared') {
    return ev.categoryId === 'shared' || ev.notifyTarget === 'both';
  }

  if (targetKey === 'partnerA') {
    if (ev.categoryId === 'partnerA' || ev.notifyTarget === 'partnerA') return true;
    if (!hasSharedCalendar && (ev.categoryId === 'shared' || ev.notifyTarget === 'both')) {
      return true;
    }
    return false;
  }

  if (targetKey === 'partnerB') {
    if (ev.categoryId === 'partnerB' || ev.notifyTarget === 'partnerB') return true;
    if (!hasSharedCalendar && (ev.categoryId === 'shared' || ev.notifyTarget === 'both')) {
      return true;
    }
    return false;
  }

  return false;
}

export const SHOPPING_MEMO_TAG = '[PAIRCAL_SHOPPING:1]';

// タスク・予定の動詞・仕事ワード（これらが含まれる場合は品名自動判定から除外し、通常の個人タスクとして扱う）
const NON_SHOPPING_ACTION_REGEX =
  /面接|面談|説明会|会議|打合せ|打ち合わせ|株式会社|\(株\)|（株）|選考|履歴書|職務経歴書|適性検査|エントリー|応募|提出|申請|手続き|手続|振込|振り込み|支払|引き落とし|予約|電話|連絡|メール|返信|確認|作成|準備|勉強|宿題|レポート|掃除|片付け|洗濯する|ゴミ出し|ごみ出し|病院|歯医者|眼科|皮膚科|内科|美容院|役所|市役所|区役所|銀行|郵便局|車検|更新|解約|申込|申し込み|受検|受験/;

// Geminiにキーワードなしで「牛乳」「ティッシュ」等と話しかけてToDoに入れた場合でも自動で買い物タスクと認識する品名辞書
const NATURAL_SHOPPING_ITEM_REGEX =
  /^(?:牛乳|ミルク|豆乳|低脂肪乳|卵|たまご|玉子|パン|食パン|ロールパン|菓子パン|お米|米|玄米|無洗米|もち米|納豆|豆腐|厚揚げ|油揚げ|こんにゃく|しらたき|ちくわ|かまぼこ|カニカマ|はんぺん|ヨーグルト|チーズ|スライスチーズ|ピザ用チーズ|バター|マーガリン|生クリーム|ハム|ベーコン|ウインナー|ソーセージ|豚肉|鶏肉|牛肉|ひき肉|合挽き肉|ミンチ|お肉|ささみ|むね肉|もも肉|豚バラ|豚こま|鮭|しゃけ|サバ|さば|マグロ|ぶり|お魚|刺身|えび|いか|タコ|しらす|明太子|たらこ|野菜|玉ねぎ|たまねぎ|にんじん|人参|じゃがいも|大根|キャベツ|レタス|白菜|ほうれん草|小松菜|水菜|ねぎ|ネギ|長ねぎ|青ねぎ|きゅうり|トマト|ミニトマト|ピーマン|パプリカ|なす|ナス|ブロッコリー|カリフラワー|アスパラ|もやし|豆苗|かいわれ|きのこ|しめじ|えのき|エリンギ|椎茸|しいたけ|まいたけ|なめこ|ごぼう|れんこん|さつまいも|里芋|長芋|山芋|かぼちゃ|コーン|アボカド|にんにく|しょうが|生姜|大葉|しそ|みょうが|果物|フルーツ|バナナ|りんご|みかん|オレンジ|いちご|ぶどう|キウイ|レモン|桃|梨|スイカ|水|お水|ミネラルウォーター|炭酸水|お茶|麦茶|緑茶|ほうじ茶|烏龍茶|紅茶|コーヒー|缶コーヒー|カフェオレ|ジュース|野菜ジュース|スポーツドリンク|ポカリ|アクエリアス|ヤクルト|ビール|チューハイ|ハイボール|お酒|ワイン|焼酎|日本酒|醤油|しょうゆ|みりん|料理酒|砂糖|塩|味噌|みそ|酢|お酢|ポン酢|めんつゆ|白だし|だしの素|ほんだし|コンソメ|鶏ガラスープ|ウェイパー|マヨネーズ|ケチャップ|ソース|ウスターソース|中濃ソース|お好みソース|オイスターソース|焼肉のタレ|ドレッシング|サラダ油|オリーブオイル|ごま油|ラー油|わさび|からし|こしょう|胡椒|塩こしょう|七味|一味|山椒|スパイス|小麦粉|薄力粉|強力粉|片栗粉|パン粉|お好み焼き粉|たこ焼き粉|天ぷら粉|ホットケーキミックス|カレールー|カレー粉|シチュールー|ハヤシライス|パスタ|スパゲッティ|マカロニ|うどん|そば|そうめん|ラーメン|焼きそば|カップ麺|カップラーメン|インスタントラーメン|春雨|ビーフン|餅|お餅|海苔|のり|味付け海苔|わかめ|乾燥わかめ|ひじき|昆布|かつお節|鰹節|ふりかけ|お茶漬け|ごま|すりごま|いりごま|梅干し|漬物|たくあん|キムチ|福神漬け|缶詰|ツナ缶|シーチキン|サバ缶|トマト缶|コーン缶|あずき|冷凍食品|冷凍餃子|冷凍うどん|アイス|アイスクリーム|お菓子|おやつ|チョコ|チョコレート|ポテチ|ポテトチップス|せんべい|クッキー|ビスケット|グミ|ガム|飴|キャンディ|ナッツ|ゼリー|プリン|ケーキ|ジャム|はちみつ|メープルシロップ|シリアル|フルグラ|オートミール|プロテイン|トイレットペーパー|ティッシュ|ボックスティッシュ|ポケットティッシュ|キッチンペーパー|ペーパータオル|ウェットティッシュ|おしりふき|除菌シート|洗剤|洗濯洗剤|食器用洗剤|おしゃれ着洗剤|食洗機用洗剤|柔軟剤|漂白剤|ワイドハイター|ハイター|オキシクリーン|カビキラー|お風呂洗剤|バスマジックリン|トイレ洗剤|トイレマジックリン|トイレスタンプ|クイックルワイパー|フローリングシート|コロコロ|粘着テープ|激落ちくん|メラミンスポンジ|スポンジ|たわし|ブラシ|ゴミ袋|ごみ袋|指定ゴミ袋|水切りネット|排水口ネット|三角コーナー|ラップ|サランラップ|クレラップ|アルミホイル|クッキングシート|ジップロック|フリーザーバッグ|アイラップ|ポリ袋|ビニール袋|レジ袋|割り箸|紙コップ|紙皿|ストロー|爪楊枝|お弁当カップ|シャンプー|リンス|コンディショナー|トリートメント|ヘアオイル|スタイリング剤|ワックス|ケープ|ボディソープ|石鹸|固形石鹸|ハンドソープ|キレイキレイ|洗顔|洗顔フォーム|クレンジング|メイク落とし|化粧水|乳液|美容液|オールインワン|フェイスパック|パック|クリーム|ハンドクリーム|ボディクリーム|ワセリン|リップ|リップクリーム|日焼け止め|制汗剤|デオドラント|汗拭きシート|入浴剤|バブ|きき湯|歯磨き粉|歯みがき粉|歯ブラシ|電動歯ブラシ替え|フロス|糸ようじ|歯間ブラシ|マウスウォッシュ|モンダミン|リステリン|綿棒|コットン|爪切り|毛抜き|カミソリ|替刃|シェービングフォーム|生理用品|ナプキン|おりものシート|タンポン|オムツ|おむつ|パンツおむつ|粉ミルク|液体ミルク|離乳食|ベビーフード|麦茶パック|マスク|不織布マスク|絆創膏|バンドエイド|キズパワーパッド|消毒液|マキロン|湿布|目薬|風邪薬|頭痛薬|ロキソニン|バファリン|イブ|胃薬|整腸剤|ビオフェルミン|のど飴|トローチ|体温計|消臭剤|芳香剤|ファブリーズ|リセッシュ|消臭力|防虫剤|ムシューダ|除湿剤|水とりぞうさん|虫除け|殺虫剤|ゴキジェット|蚊取り線香|カイロ|ホッカイロ|貼るカイロ|保冷剤|電池|乾電池|単1電池|単2電池|単3電池|単4電池|ボタン電池|電球|LED電球|蛍光灯|延長コード|充電ケーブル|猫砂|キャットフード|ちゅーる|ドッグフード|ペットシーツ|コピー用紙|ノート|ボールペン|シャーペン|消しゴム|のり|セロハンテープ|ガムテープ|養生テープ|瞬間接着剤|封筒|切手)$/;

// よくある買い物場所・お店辞書（Gemini音声入力や手入力から「場所」を自動認識）
const KNOWN_SHOPPING_PLACE_CORE =
  'イオン|イオンスタイル|マックスバリュ|イトーヨーカドー|ヨーカドー|西友|ライフ|サミット|オーケー|OKストア|ロピア|ヤオコー|マルエツ|いなげや|ベルク|バロー|平和堂|アピタ|ピアゴ|ユニー|コープ|生協|業務スーパー|業スー|コストコ|カルディ|成城石井|ドンキ|ドン・キホーテ|トライアル|ラ・ムー|コスモス|ウエルシア|ウェルシア|マツキヨ|マツモトキヨシ|スギ薬局|ツルハ|サンドラッグ|ココカラファイン|クリエイト|カワチ|薬王堂|ゲンキー|ドラッグストア|ドラスト|薬局|ダイソー|セリア|キャンドゥ|ワッツ|100均|百均|スリコ|3COINS|ニトリ|カインズ|コーナン|コメリ|ビバホーム|ジョイフル本田|ホームセンター|ホムセン|無印|無印良品|ユニクロ|GU|しまむら|西松屋|アカチャンホンポ|バースデイ|トイザらス|ヨドバシ|ビックカメラ|ヤマダ電機|ケーズデンキ|エディオン|セブン|セブンイレブン|ファミマ|ファミリーマート|ローソン|ミニストップ|コンビニ|スーパー|八百屋|魚屋|肉屋|パン屋|ベーカリー|道の駅|デパート|百貨店|モール|ららぽーと|Amazon|アマゾン|楽天|楽天市場|Qoo10|ネット|通販';
const KNOWN_SHOPPING_PLACE_EXACT = new RegExp(`^(?:${KNOWN_SHOPPING_PLACE_CORE})$`, 'i');
const KNOWN_SHOPPING_PLACE_PREFIX = new RegExp(
  `^(${KNOWN_SHOPPING_PLACE_CORE})(?:で|にて)?[\\s　・、]+(.+)$`,
  'i'
);
const KNOWN_SHOPPING_PLACE_SUFFIX = new RegExp(
  `^(.+?)[\\s　・、]+(${KNOWN_SHOPPING_PLACE_CORE})(?:で|にて)?$`,
  'i'
);
const NON_PLACE_DE_PREFIX = /^(?:急ぎ|至急|あと|後|みんな|2人|二人|ふたり|これ|それ|あれ|ここ|そこ|自分|ひとり|1人|一人|ついで|ついでに|なるべく|できれ|現金|カード|ペイペイ|PayPay)$/i;

/**
 * 買い物アイテムの文字列から「商品名」「個数・数量」「買う場所（お店）」を自動分離する
 * 例: "イオンで牛乳2本" -> { title: "牛乳", quantity: "2本", place: "イオン" }
 * 例: "牛乳 2本（業務スーパー）" -> { title: "牛乳", quantity: "2本", place: "業務スーパー" }
 * 例: "ティッシュ 5箱 ドラッグストア" -> { title: "ティッシュ", quantity: "5箱", place: "ドラッグストア" }
 * 例: "牛乳" -> { title: "牛乳", quantity: undefined, place: undefined }
 */
export function splitShoppingTitleAndQuantity(rawTitle: string): {
  title: string;
  quantity?: string;
  place?: string;
} {
  let working = (rawTitle || '')
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  if (!working) return { title: '' };

  let place: string | undefined;
  const noteParts: string[] = [];

  // 0a. 末尾または途中の「@お店」「場所:お店」「お店:お店」「📍お店」
  const explicitPlaceMatch = working.match(
    /(?:^|\s)(?:📍|@|＠|場所[:：]|お店[:：]|店[:：])\s*([^\s、,，()（）]+)\s*$/
  );
  if (explicitPlaceMatch && explicitPlaceMatch[1]) {
    place = explicitPlaceMatch[1].trim();
    working = working.slice(0, explicitPlaceMatch.index).trim();
  }

  // 0b. 末尾の括弧内が場所・お店名（例: "牛乳 2本（イオン）", "洗剤 (ドラッグストア)"）
  if (!place) {
    const parenPlaceMatch = working.match(/^(.+?)\s*[\(（]([^)）]{1,18})[\)）]\s*$/);
    if (parenPlaceMatch && parenPlaceMatch[1].trim()) {
      const inside = parenPlaceMatch[2].trim().replace(/^(?:場所|お店|店)[:：]\s*/, '').replace(/で$/, '');
      if (
        KNOWN_SHOPPING_PLACE_EXACT.test(inside) ||
        /^(?:場所|お店|店)[:：]/.test(parenPlaceMatch[2].trim())
      ) {
        place = inside;
        working = parenPlaceMatch[1].trim();
      }
    }
  }

const PLACE_SUFFIX_REGEX =
  /(?:ストア|スーパー|薬局|ドラッグ|マート|ショップ|モール|百貨店|デパート|市場|商店|書店|本屋|花屋|パン屋|八百屋|魚屋|肉屋|駅|駅前|コンビニ|ホームセンター|100均|百均|堂|屋)$/;

  // 0c. 先頭の「〇〇で△△」（例: "イオンで牛乳2本", "業務スーパーで鶏むね肉 2kg", "駅前の薬局でマスク"）
  // ※「半熟ゆで卵」「塩ゆで枝豆」「レンジでパスタ」「2個で300円のパン」等の誤分割を防ぐため、
  //   既知の店舗名または店舗・場所系接尾辞（「〜スーパー」「〜薬局」「〜店」等）のみ場所と認定する
  if (!place) {
    const dePrefixMatch = working.match(/^([^\s、,，]{2,16}?)で\s*(.+)$/);
    const candPlace = dePrefixMatch?.[1]?.trim() || '';
    if (
      dePrefixMatch &&
      candPlace &&
      dePrefixMatch[2].trim().length >= 1 &&
      !NON_PLACE_DE_PREFIX.test(candPlace) &&
      (KNOWN_SHOPPING_PLACE_EXACT.test(candPlace) || PLACE_SUFFIX_REGEX.test(candPlace))
    ) {
      place = candPlace;
      working = dePrefixMatch[2].trim();
    }
  }

  // 0d. 末尾の「〇〇で」（例: "牛乳 2本 イオンで"）
  if (!place) {
    const deSuffixMatch = working.match(/^(.+?)\s+([^\s、,，]{2,16}?)で$/);
    const candPlace = deSuffixMatch?.[2]?.trim() || '';
    if (
      deSuffixMatch &&
      deSuffixMatch[1].trim() &&
      candPlace &&
      !NON_PLACE_DE_PREFIX.test(candPlace) &&
      (KNOWN_SHOPPING_PLACE_EXACT.test(candPlace) || PLACE_SUFFIX_REGEX.test(candPlace))
    ) {
      place = candPlace;
      working = deSuffixMatch[1].trim();
    }
  }

  // 0e. 既知のお店名が先頭または末尾にスペース区切りで付いている場合（例: "コストコ キッチンペーパー 1パック", "牛乳 2本 イオン"）
  if (!place) {
    const knownPrefix = working.match(KNOWN_SHOPPING_PLACE_PREFIX);
    if (knownPrefix && knownPrefix[2].trim()) {
      place = knownPrefix[1].trim();
      working = knownPrefix[2].trim();
    } else {
      const knownSuffix = working.match(KNOWN_SHOPPING_PLACE_SUFFIX);
      if (knownSuffix && knownSuffix[1].trim()) {
        place = knownSuffix[2].trim();
        working = knownSuffix[1].trim();
      }
    }
  }

  // 1. 末尾の「×2」「x3」形式
  const mulMatch = working.match(/^(.+?)\s*[×xX＊*]\s*(\d+)$/);
  if (mulMatch && mulMatch[1].trim()) {
    working = mulMatch[1].trim();
    noteParts.unshift(`${mulMatch[2]}個`);
  }

  // 2. 末尾の数量＋単位（例: "2個", "2本", "1パック", "300g", "5kg", "12ロール", "2箱", "2袋", "2枚", "1セット"）
  const qtyRegex =
    /^(.+?)(?:\s+)?((?:\d+(?:\.\d+)?|[一二三四五六七八九十]+)\s*(?:個|本|袋|箱|パック|玉|束|枚|組|セット|缶|瓶|丁|切れ|ロール|足|冊|尾|匹|株|房|kg|g|ml|mL|L|リットル))$/i;
  const qtyMatch = working.match(qtyRegex);
  if (qtyMatch && qtyMatch[1].trim().length >= 1) {
    working = qtyMatch[1].trim();
    noteParts.unshift(qtyMatch[2].replace(/\s+/g, ''));
  }

  // 3. 末尾の「詰め替え」「大容量」等
  const variantRegex = /^(.+?)\s*(詰め替え(?:用)?|詰替(?:用)?|つめかえ(?:用)?|大容量|特大|徳用)$/;
  const variantMatch = working.match(variantRegex);
  if (variantMatch && variantMatch[1].trim().length >= 1) {
    working = variantMatch[1].trim();
    noteParts.unshift(variantMatch[2]);
  }

  // 4. 数量を外したあとに末尾に残った既知のお店名（例: "牛乳 イオン 2本" → 数量分離後に "牛乳 イオン"）
  if (!place) {
    const knownSuffixAfterQty = working.match(KNOWN_SHOPPING_PLACE_SUFFIX);
    if (knownSuffixAfterQty && knownSuffixAfterQty[1].trim()) {
      place = knownSuffixAfterQty[2].trim();
      working = knownSuffixAfterQty[1].trim();
    }
  }

  return {
    title: working || rawTitle.trim(),
    quantity: noteParts.length > 0 ? noteParts.join(' ') : undefined,
    ...(place ? { place } : {}),
  };
}

export function extractPlaceFromShoppingMemo(rawMemo?: string): {
  memo?: string;
  place?: string;
} {
  if (!rawMemo) return { memo: undefined, place: undefined };
  let foundPlace: string | undefined;
  const keptLines: string[] = [];

  for (const rawLine of rawMemo.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;

    // 1. 行全体が「📍 ダイソー」「場所: イオン」「[PAIRCAL_PLACE:業スー]」形式
    const fullTagMatch = line.match(
      /^(?:📍\s*|(?:場所|お店|店)\s*[:：]\s*|\[PAIRCAL_PLACE:)(.+?)\]?$/i
    );
    if (fullTagMatch && fullTagMatch[1]?.trim()) {
      if (!foundPlace) foundPlace = fullTagMatch[1].trim();
      continue;
    }

    // 2. 同一行の途中に「📍 ダイソー」「場所: イオン」「@イオン」が入っている形式（例: "1個 📍 ダイソー"）
    const inlineTagMatch = line.match(
      /(?:^|\s)(?:📍\s*|(?:場所|お店|店)\s*[:：]\s*|[@＠]\s*)([^\s、,，/／()（）]+)/i
    );
    if (inlineTagMatch && inlineTagMatch[1]?.trim()) {
      if (!foundPlace) foundPlace = inlineTagMatch[1].trim();
      line = line.replace(inlineTagMatch[0], ' ').replace(/\s+/g, ' ').trim();
      if (!line) continue;
    }

    // 3. 行全体が既知の店舗名のみ（例: "ダイソー" / "イオンで"）
    if (!foundPlace && KNOWN_SHOPPING_PLACE_EXACT.test(line.replace(/で$/, ''))) {
      foundPlace = line.replace(/で$/, '');
      continue;
    }

    // 4. 同一行の末尾または先頭に既知の店舗名が付いている形式（例: "1個 ダイソー" / "ダイソー 1個"）
    if (!foundPlace) {
      const suf = line.match(KNOWN_SHOPPING_PLACE_SUFFIX);
      if (suf && suf[1]?.trim() && suf[2]?.trim()) {
        foundPlace = suf[2].trim();
        line = suf[1].trim();
      } else {
        const pre = line.match(KNOWN_SHOPPING_PLACE_PREFIX);
        if (pre && pre[1]?.trim() && pre[2]?.trim()) {
          foundPlace = pre[1].trim();
          line = pre[2].trim();
        }
      }
    }

    if (line) keptLines.push(line);
  }

  return {
    memo: keptLines.join('\n').trim() || undefined,
    place: foundPlace,
  };
}

/**
 * 買い物アイテムの表示・編集・検索用に「個数メモ」と「買う場所」を安全に解決する。
 * ・明示的に shoppingPlace が設定済みの場合は、memo 内の店舗名言及（比較メモ等）を勝手に削らない。
 * ・shoppingPlace が未設定の旧データのみ、memo 内のインライン場所（例: "1個 📍 ダイソー"）を分離する。
 */
export function resolveShoppingDisplayMemoAndPlace(item: {
  memo?: string;
  shoppingPlace?: string;
}): { displayMemo?: string; displayPlace?: string } {
  const directPlace = item.shoppingPlace?.trim() || undefined;
  const rawMemo = item.memo?.trim() || undefined;
  if (directPlace) {
    // すでに場所が明示設定されている場合でも、旧データ由来の重複「📍 同じ場所」タグだけ静かに除去
    const cleanedMemo = rawMemo
      ? rawMemo
          .replace(
            new RegExp(`(?:^|\\s)📍\\s*${directPlace.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'g'),
            ' '
          )
          .replace(/\s+/g, ' ')
          .trim() || undefined
      : undefined;
    return { displayMemo: cleanedMemo, displayPlace: directPlace };
  }
  const extracted = extractPlaceFromShoppingMemo(rawMemo);
  return {
    displayMemo: extracted.memo,
    displayPlace: extracted.place,
  };
}

export function isNaturalShoppingItemTitle(rawTitle: string): boolean {
  const s = (rawTitle || '').trim();
  if (!s || s.length > 36) return false;
  if (NON_SHOPPING_ACTION_REGEX.test(s)) return false;

  // 場所・数量・単位・補足（例: "イオンで牛乳 2本", "卵 1パック", "シャンプー 詰め替え", "お米 5kg"）を除いたコア品名で判定
  const splitRes = splitShoppingTitleAndQuantity(s);
  // 既知のスーパー・ドラッグストア・100均・ホームセンター等の店舗名が付いている場合は珍しい品名でも自動で買い物判定
  if (
    splitRes.place &&
    KNOWN_SHOPPING_PLACE_EXACT.test(splitRes.place) &&
    (splitRes.title || '').trim().length >= 1
  ) {
    return true;
  }
  const stripped = (splitRes.title || s)
    .replace(/[\(（][^)）]*[\)）]/g, '')
    .replace(/(?:\s+|×|x|X)*(?:\d+|[一二三四五六七八九十]+)\s*(?:個|本|袋|箱|パック|玉|束|枚|組|セット|缶|瓶|丁|切れ|g|kg|ml|L|リットル)$/i, '')
    .replace(/\s*(?:詰め替え(?:用)?|詰替(?:用)?|つめかえ(?:用)?|本体|大容量|特大|大|小|徳用)$/i, '')
    .trim();

  // 複数アイテム（例: "牛乳、卵" や "牛乳と卵"）のすべてが辞書に一致する場合も買い物判定
  const parts = stripped
    .split(/[、,，／/\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => NATURAL_SHOPPING_ITEM_REGEX.test(part));
}

/**
 * Google Tasks (ToDoリスト) または Googleカレンダー（Gemini音声入力等）から届いたタイトル・メモ・リスト名が
 * 「🛒買い物タスク」項目かどうかを自動判定し、プレフィックス・個数・場所を分離して返す。
 * - Google Tasks 側（allowNaturalDictionary: true）ではキーワード無しの「牛乳」「イオンで牛乳2本」等も自動認識！
 */
export function detectShoppingItemFromRemote(
  rawTitle?: string | null,
  rawMemo?: string | null,
  options?: { allowNaturalDictionary?: boolean; taskListTitle?: string | null }
): { isShopping: boolean; cleanTitle: string; cleanMemo?: string; cleanPlace?: string } {
  const trimmedTitle = (rawTitle || '').trim();
  const trimmedMemo = (rawMemo || '').trim();
  const listTitle = (options?.taskListTitle || '').trim();
  const strippedMemoRaw =
    trimmedMemo
      .replace(/\n?\[PAIRCAL_SHOPPING:[^\]]*\]/g, '')
      .replace(/(?:^|\s)#買い物(?:リスト)?(?=\s|$)/g, '')
      .trim() || undefined;
  const memoExtracted = extractPlaceFromShoppingMemo(strippedMemoRaw);
  const cleanMemo = memoExtracted.memo;
  let cleanPlace = memoExtracted.place;

  const hasMemoTag =
    /\[PAIRCAL_SHOPPING:/i.test(trimmedMemo) ||
    /(?:^|\s)#買い物(?:リスト)?(?=\s|$)|【買い物(?:リスト)?】|\[買い物(?:リスト)?\]/i.test(trimmedMemo);
  const isShoppingListName =
    Boolean(listTitle) && /買い物|買う|購入|ショッピング|shopping|ほしい物|欲しい物/i.test(listTitle);

  let itemTitle = trimmedTitle;
  let matchedByTitle = false;

  // 1. 先頭絵文字 (🛒 / 🛍️)
  if (/^(🛒|🛍️)\s*(.+)$/.test(itemTitle)) {
    itemTitle = itemTitle.replace(/^(🛒|🛍️)\s*/, '').trim();
    matchedByTitle = true;
  }

  // 2. 先頭キーワード: "買い物 牛乳", "買い物：牛乳", "【買い物】牛乳", "買う 卵", "買うもの パン", "購入 洗剤"
  const prefixRegex =
    /^(?:【?(?:買い物(?:リスト)?|買う(?:もの|物)?|購入(?:品|リスト)?|ショッピング)】?|\[(?:買い物(?:リスト)?|買う(?:もの|物)?|購入(?:品|リスト)?)\]|(?:買い物(?:リスト)?|買う(?:もの|物)?|購入(?:品|リスト)?))(?:[:：\s・、]+|[\(（【\[])(.+?)(?:[\)）】\]])?$/i;
  const prefixMatch = itemTitle.match(prefixRegex);
  if (prefixMatch && prefixMatch[1]?.trim()) {
    itemTitle = prefixMatch[1].trim();
    matchedByTitle = true;
  }

  // 3. 末尾キーワード: "牛乳（買い物）", "牛乳 [買う]", "牛乳を買う"
  if (!matchedByTitle) {
    const suffixParenRegex =
      /^(.+?)\s*[\(（【\[](?:買い物(?:リスト)?|買う(?:もの|物)?|購入(?:品)?|🛒)[\)）】\]]\s*$/i;
    const suffixParenMatch = itemTitle.match(suffixParenRegex);
    if (suffixParenMatch && suffixParenMatch[1]?.trim()) {
      itemTitle = suffixParenMatch[1].trim();
      matchedByTitle = true;
    } else {
      const buyVerbRegex = /^(.{1,30}?)(?:を?買う|を?購入する)$/i;
      const buyVerbMatch = itemTitle.match(buyVerbRegex);
      if (
        buyVerbMatch &&
        buyVerbMatch[1]?.trim() &&
        !/チケット|株|宝くじ|家|車|マンション/.test(buyVerbMatch[1])
      ) {
        itemTitle = buyVerbMatch[1].trim();
        matchedByTitle = true;
      }
    }
  }

  // 4. キーワード無しでも Google ToDoリストに入った日用品・食品・定番品名を自動判定
  if (!matchedByTitle && options?.allowNaturalDictionary && isNaturalShoppingItemTitle(itemTitle)) {
    matchedByTitle = true;
  }

  const isShopping = matchedByTitle || hasMemoTag || isShoppingListName;
  let finalTitle = itemTitle || trimmedTitle || '(無題の買い物)';
  let finalMemo = cleanMemo;

  if (isShopping) {
    const split = splitShoppingTitleAndQuantity(finalTitle);
    if (split.title) finalTitle = split.title;
    if (split.place && !cleanPlace) {
      cleanPlace = split.place;
    }
    if (split.quantity) {
      if (!finalMemo) {
        finalMemo = split.quantity;
      } else if (!finalMemo.includes(split.quantity)) {
        finalMemo = `${split.quantity} / ${finalMemo}`;
      }
    }
  }

  return {
    isShopping,
    cleanTitle: finalTitle,
    cleanMemo: finalMemo,
    ...(cleanPlace ? { cleanPlace } : {}),
  };
}

function normalizeShiftMatchToken(raw: string, partnerName?: string): string {
  let s = (raw || '').trim();
  // 末尾の括弧付き補足（例: " (残業+60分)", "（バイト）"）を除去
  s = s.replace(/\s*[\(（][^)）]*[\)）]\s*$/g, '').trim();
  // 末尾の時刻範囲（例: " 8:30-17:30", " 08:30〜17:30"）を除去
  s = s.replace(/\s+\d{1,2}:\d{2}\s*[-〜~～]\s*\d{1,2}:\d{2}\s*$/g, '').trim();
  // 先頭の絵文字・装飾文字を除去
  s = s.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '').trim();
  // 先頭の "【シフト】" / "[シフト]" / "シフト:" / "勤務:" を除去
  s = s.replace(/^(?:【(?:シフト|勤務)】|\[(?:シフト|勤務)\]|(?:シフト|勤務)\s*[:：・\s])\s*/i, '').trim();
  // 先頭の "さや: " / "ゆうと：" / "ゆうと " のようなパートナー名プレフィックスを除去
  if (partnerName) {
    const escaped = partnerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^${escaped}\\s*(?:[:：・]|\\s+)\\s*`), '').trim();
  }
  s = s.replace(/^(?:夫|妻)\s*(?:[:：・]|\s+)\s*/, '').trim();
  s = s.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '').trim();
  // 末尾の「シフト」（例: "日勤シフト" -> "日勤"）を除去（"シフト"単体は残す）
  s = s.replace(/^(.+?)シフト$/, '$1').trim();
  // 全角英数字を半角化・大文字化・空白除去
  s = s
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .toUpperCase();
  return s;
}

function detectExplicitShiftPartnerPrefix(
  rawTitle: string,
  partnerAName?: string,
  partnerBName?: string
): PartnerId | undefined {
  const s = (rawTitle || '')
    .trim()
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '')
    .trim();
  if (!s) return undefined;
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const aPattern = new RegExp(`^(?:${esc(partnerAName || 'ゆうと')}|夫)\\s*(?:[:：・]|\\s+)`);
  if (aPattern.test(s)) return 'partnerA';
  const bPattern = new RegExp(`^(?:${esc(partnerBName || 'さや')}|妻)\\s*(?:[:：・]|\\s+)`);
  if (bPattern.test(s)) return 'partnerB';
  return undefined;
}

/**
 * Googleカレンダーから取り込んだイベントタイトルが、対象パートナーの勤務リスト（シフトスタンプ）に
 * 一致するかを判定する（完全一致＋定番の休み/有休表記ゆれのみ許可し、通常の予定とは誤判定しない）
 */
export function matchStampForRemoteShift(
  rawTitle: string,
  stamps: StampPreset[],
  partnerId: PartnerId,
  partnerName?: string
): StampPreset | undefined {
  const token = normalizeShiftMatchToken(rawTitle, partnerName);
  if (!token) return undefined;

  const partnerStamps = (stamps || []).filter(
    (st) => st.type === 'shift' && (!st.partnerId || st.partnerId === partnerId)
  );
  if (partnerStamps.length === 0) return undefined;

  // 1. label / shortLabel の完全一致を最優先
  for (const st of partnerStamps) {
    const lNorm = normalizeShiftMatchToken(st.label);
    const sNorm = normalizeShiftMatchToken(st.shortLabel);
    if ((lNorm && token === lNorm) || (sNorm && token === sNorm)) {
      return st;
    }
  }

  // 2. 定番の表記ゆれ（休み／公休／休日、年休／有休／有給、早番⇔早出、遅番⇔遅出）
  const aliasGroups = [
    new Set(['年休', '有休', '有給', '有給休暇', '有休休暇']),
    new Set(['早出', '早番']),
    new Set(['遅出', '遅番']),
  ];
  for (const group of aliasGroups) {
    if (group.has(token)) {
      const found = partnerStamps.find((st) => {
        const l = normalizeShiftMatchToken(st.label);
        const s = normalizeShiftMatchToken(st.shortLabel);
        return group.has(l) || group.has(s);
      });
      if (found) return found;
    }
  }

  const holidayAliases = new Set(['休み', '休', '公休', '休日', 'OFF']);
  if (holidayAliases.has(token)) {
    const found = partnerStamps.find((st) => {
      const l = normalizeShiftMatchToken(st.label);
      const s = normalizeShiftMatchToken(st.shortLabel);
      return holidayAliases.has(l) || holidayAliases.has(s) || Boolean(st.isHoliday && l.includes('休'));
    });
    if (found) return found;
  }

  return undefined;
}

const GENERIC_SHIFT_TOKENS = new Set([
  '日勤', '夜勤', '準夜', '準夜勤', '深夜', '深夜勤',
  '早出', '遅出', '早番', '遅番', '中番',
  '明け', '夜明け', '夜勤明け',
  '休み', '休', '公休', '休日', 'OFF',
  '年休', '有休', '有給', '有給休暇', '特休', '代休', '振休', '半休', '午前休', '午後休',
  '休出', '休日出勤', '出勤', '在宅', '在宅勤務', 'テレワーク', 'リモート',
  '研修', '研外',
  '早A', '早B', '遅A', '遅B', '準早', '準遅', '2夜', '2早', '夜L',
]);

/**
 * 対象パートナーの勤務リストに未登録のシフト名でも、もう一方の勤務リストまたは
 * 定番のシフト語彙に完全一致する場合は「予定欄ではなくシフト枠」として扱うための判定
 */
export function matchGenericShiftLabel(
  rawTitle: string,
  allStamps: StampPreset[],
  partnerName?: string
): { label: string; isHolidayWork: boolean } | undefined {
  const token = normalizeShiftMatchToken(rawTitle, partnerName);
  if (!token) return undefined;

  if (GENERIC_SHIFT_TOKENS.has(token)) {
    const escP = partnerName ? partnerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
    let displayLabel = (rawTitle || '')
      .trim()
      .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '')
      .replace(/\s*[\(（][^)）]*[\)）]\s*$/g, '')
      .replace(/\s+\d{1,2}:\d{2}\s*[-〜~～]\s*\d{1,2}:\d{2}\s*$/g, '')
      .trim();
    if (escP) {
      displayLabel = displayLabel.replace(new RegExp(`^${escP}\\s*(?:[:：・]|\\s+)\\s*`), '').trim();
    }
    displayLabel = displayLabel.replace(/^(?:夫|妻)\s*(?:[:：・]|\s+)\s*/, '').trim() || token;
    return {
      label: displayLabel,
      isHolidayWork: token === '休出' || token === '休日出勤',
    };
  }

  for (const st of allStamps || []) {
    if (st.type !== 'shift') continue;
    const lNorm = normalizeShiftMatchToken(st.label);
    const sNorm = normalizeShiftMatchToken(st.shortLabel);
    if ((lNorm && token === lNorm) || (sNorm && token === sNorm)) {
      return {
        label: st.label,
        isHolidayWork: st.id === 'shift_hol_work' || st.label.includes('休出') || st.label.includes('休日出勤'),
      };
    }
  }

  return undefined;
}

/**
 * ペアカレ ⇄ Googleカレンダー 双方向自動同期を実行
 * - ペアカレで追加・編集・削除した予定を Google カレンダーへ即座に反映
 * - Google カレンダー（またはスマホの Gemini アプリ等から Google カレンダー）で追加・変更された予定をペアカレへ自動取り込み
 */
// カレンダー書き込みが連続エラー/タイムアウトしたターゲットを一時的にToDo優先モードへ切り替え、毎回の15秒待ちを防ぐ（3分間）
const calendarWriteCooldownUntil = new Map<string, number>();

export async function syncWithGoogleCalendar(
  store: CalendarDataStore,
  config: GoogleCalendarSyncConfig,
  activePartner: PartnerId,
  options?: { tasksOnly?: boolean }
): Promise<{
  nextStore: CalendarDataStore;
  importedCount: number;
  updatedCount: number;
  pushedCount: number;
  tasksSupported?: boolean;
  needsMirrorFollowUp?: boolean;
  statusMessage: string;
}> {
  if (!config.enabled) {
    return {
      nextStore: store,
      importedCount: 0,
      updatedCount: 0,
      pushedCount: 0,
      statusMessage: 'Googleカレンダー同期は無効です',
    };
  }

  const urlA = config.partnerAGasUrl?.trim() || '';
  const normB = normalizePartnerBFields(config.partnerBGasUrl, config.partnerBCalendarId);
  const urlB = normB.partnerBGasUrl;
  const calBId = normB.partnerBCalendarId;
  if (!urlA && !urlB) {
    throw new Error('Googleカレンダー同期用のGAS WebアプリURLが設定されていません。');
  }

  const isTasksOnlyMode = Boolean(options?.tasksOnly);
  const pastDays = Math.min(config.syncRangePastDays ?? 30, 30);
  const futureDays = Math.max(config.syncRangeFutureDays ?? 180, 180);
  const now = new Date();
  const syncStartedIso = now.toISOString();
  const minDateObj = new Date(now.getTime() - pastDays * 86400000);
  const maxDateObj = new Date(now.getTime() + futureDays * 86400000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const minDateStr = `${minDateObj.getFullYear()}-${pad(minDateObj.getMonth() + 1)}-${pad(minDateObj.getDate())}`;
  const maxDateStr = `${maxDateObj.getFullYear()}-${pad(maxDateObj.getMonth() + 1)}-${pad(maxDateObj.getDate())}`;

  const hasSharedCal = Boolean(config.sharedCalendarId?.trim() && (urlA || urlB));

  // 同期ターゲット一覧を構築（ゆうと用 / さや用 / 共有カレンダー用）
  // Google Tasks はGAS所有者アカウントに紐づくため、専用GAS URLを持つターゲットでのみ同期し混在を防ぐ
  const targets: {
    key: 'partnerA' | 'partnerB' | 'shared';
    gasUrl: string;
    calendarId: string;
    defaultCategory: CalendarCategoryId;
    defaultCreator: PartnerId;
    syncTasks: boolean;
  }[] = [];

  if (urlA) {
    targets.push({
      key: 'partnerA',
      gasUrl: urlA,
      calendarId: config.partnerACalendarId?.trim() || 'primary',
      defaultCategory: 'partnerA',
      defaultCreator: 'partnerA',
      syncTasks: true,
    });
  }

  if (urlB) {
    // もしゆうとと全く同じURL＆同じカレンダーID('primary')の場合は重複実行を避ける
    const calA = config.partnerACalendarId?.trim() || 'primary';
    const calB = calBId || 'primary';
    if (!(urlA === urlB && calA === calB)) {
      targets.push({
        key: 'partnerB',
        gasUrl: urlB,
        calendarId: calB,
        defaultCategory: 'partnerB',
        defaultCreator: 'partnerB',
        syncTasks: urlB !== urlA,
      });
    }
  } else if (urlA && calBId && calBId !== 'primary') {
    // 1つのGAS URLでさやの共有カレンダーIDも指定されている場合
    targets.push({
      key: 'partnerB',
      gasUrl: urlA,
      calendarId: calBId,
      defaultCategory: 'partnerB',
      defaultCreator: 'partnerB',
      syncTasks: false,
    });
  }

  if (!isTasksOnlyMode && hasSharedCal && config.sharedCalendarId?.trim()) {
    targets.push({
      key: 'shared',
      gasUrl: urlA || urlB,
      calendarId: config.sharedCalendarId.trim(),
      defaultCategory: 'shared',
      defaultCreator: activePartner,
      syncTasks: false,
    });
  }

  const activeTargets = isTasksOnlyMode ? targets.filter((t) => t.syncTasks) : targets;
  if (activeTargets.length === 0) {
    return {
      nextStore: store,
      importedCount: 0,
      updatedCount: 0,
      pushedCount: 0,
      statusMessage: 'Googleタスク同期対象が未設定です',
    };
  }

  const nextEvents: Record<string, ScheduleEvent> = { ...store.events };
  const nextShifts: Record<string, ShiftEntry> = { ...(store.shifts || {}) };
  const stampMap = new Map((store.stamps || []).map((st) => [st.id, st]));
  const SHIFT_PAIRCAL_ID_PREFIX = 'paircal_shift_';
  const getShiftSyncDir = (pid: PartnerId): ShiftSyncDirection => {
    const explicit =
      pid === 'partnerA'
        ? config.partnerAShiftSyncDirection
        : config.partnerBShiftSyncDirection;
    if (
      explicit === 'off' ||
      explicit === 'fromGoogle' ||
      explicit === 'toGoogle' ||
      explicit === 'both'
    ) {
      return explicit;
    }
    return config.syncShifts === false ? 'fromGoogle' : 'both';
  };
  const canPullShift = (pid: PartnerId): boolean => {
    const d = getShiftSyncDir(pid);
    return d === 'fromGoogle' || d === 'both';
  };
  const canPushShift = (pid: PartnerId): boolean => {
    const d = getShiftSyncDir(pid);
    return d === 'toGoogle' || d === 'both';
  };
  const syncPartnerShifts = Boolean(config.syncPartnerShiftsToOwnCalendar);

  const shouldSyncShiftToTarget = (
    shift: ShiftEntry,
    targetKey: 'partnerA' | 'partnerB' | 'shared'
  ): boolean => {
    if (!canPushShift(shift.partnerId)) return false;
    if (targetKey === 'shared') return true;
    if (shift.partnerId === targetKey) return true;
    return syncPartnerShifts;
  };

  const buildShiftUpsertPayload = (
    shift: ShiftEntry,
    targetKey: 'partnerA' | 'partnerB' | 'shared'
  ) => {
    const stamp = stampMap.get(shift.stampId);
    const partner = store.metadata.partners[shift.partnerId];
    const baseLabel =
      shift.customLabel || stamp?.label || (shift.isHolidayWork ? '休日出勤' : 'シフト');
    const icon = stamp?.icon || '';
    const extraParts: string[] = [];
    const otMin = getShiftOvertimeMinutes(shift);
    const holMin = getShiftHolidayWorkMinutes(shift);
    if (otMin > 0) extraParts.push(`残業+${formatMinutesShort(otMin)}`);
    if (holMin > 0) extraParts.push(`休出${formatMinutesShort(holMin)}`);
    if (shift.subCustomLabel) extraParts.push(`+${shift.subCustomLabel}`);
    const extraSuffix = extraParts.length > 0 ? ` (${extraParts.join('/')})` : '';

    const includePartnerName = targetKey === 'shared' || targetKey !== shift.partnerId;
    const prefix = includePartnerName
      ? `${partner.avatar}${partner.name}: ${icon}`
      : `${partner.avatar}${icon}`;
    const title = `${prefix}${baseLabel}${extraSuffix}`.trim();

    const startTime = shift.startTime || stamp?.startTime || undefined;
    const endTime = shift.endTime || stamp?.endTime || undefined;
    const isAllDay = !startTime;

    const memoLines: string[] = [];
    if (shift.subCustomLabel) {
      const subRange =
        shift.subStartTime && shift.subEndTime
          ? ` (${shift.subStartTime}〜${shift.subEndTime})`
          : '';
      memoLines.push(`サブ勤務: ${shift.subCustomLabel}${subRange}`);
    }
    if (otMin > 0) memoLines.push(`残業: +${formatMinutesShort(otMin)}`);
    if (holMin > 0) memoLines.push(`休日出勤: ${formatMinutesShort(holMin)}`);
    if (shift.memo) memoLines.push(shift.memo);
    memoLines.push('ペアカレ シフト自動同期');

    return {
      id: `${SHIFT_PAIRCAL_ID_PREFIX}${shift.id}`,
      googleEventId: shift.googleEventIds?.[targetKey],
      date: shift.date,
      endDate: undefined as string | undefined,
      title,
      isAllDay,
      startTime: isAllDay ? undefined : startTime,
      endTime: isAllDay ? undefined : endTime,
      memo: memoLines.join('\n'),
      categoryId: shift.partnerId as CalendarCategoryId,
      supportBadges: undefined as string[] | undefined,
      isTask: false,
      reminderMinutes: undefined as number | undefined,
      updatedAt: shift.updatedAt,
      deletedAt: null,
    };
  };

  let totalImported = 0;
  let totalUpdated = 0;
  let totalPushed = 0;
  let anyTasksSupported = false;
  const categories = store.categories && store.categories.length > 0 ? store.categories : DEFAULT_CATEGORIES;

  const lastSyncedMs = config.lastGoogleSyncedAt ? Date.parse(config.lastGoogleSyncedAt) || 0 : 0;
  let allTargetsSucceeded = true;
  let needsMirrorFollowUp = false;

  const hasPartnerATasks = targets.some((t) => t.key === 'partnerA' && t.syncTasks);
  const hasSeparatePartnerBTasks = targets.some((t) => t.key === 'partnerB' && t.syncTasks);
  const canMirrorShoppingBoth = hasPartnerATasks && hasSeparatePartnerBTasks;

  const getOtherPartnerKey = (k: 'partnerA' | 'partnerB'): 'partnerA' | 'partnerB' =>
    k === 'partnerA' ? 'partnerB' : 'partnerA';

  const getLegacyTaskOwner = (ev: ScheduleEvent): 'partnerA' | 'partnerB' => {
    if (!ev.isShoppingItem) {
      return getEffectivePrivateFor(ev) === 'partnerB' ? 'partnerB' : 'partnerA';
    }
    if (ev.id.startsWith('gtask_partnerB_')) return 'partnerB';
    if (ev.id.startsWith('gtask_partnerA_')) return 'partnerA';
    if (!hasSeparatePartnerBTasks) return 'partnerA';
    return ev.createdBy === 'partnerB' ? 'partnerB' : 'partnerA';
  };

  const getTaskGoogleIdForTarget = (
    ev: ScheduleEvent,
    k: 'partnerA' | 'partnerB'
  ): string | undefined => {
    if (ev.googleTaskIds && ev.googleTaskIds[k]) {
      return ev.googleTaskIds[k];
    }
    if (
      ev.googleTaskId &&
      (!ev.googleTaskIds || Object.keys(ev.googleTaskIds).length === 0)
    ) {
      return getLegacyTaskOwner(ev) === k ? ev.googleTaskId : undefined;
    }
    return undefined;
  };

  const getTaskGoogleListIdForTarget = (
    ev: ScheduleEvent,
    k: 'partnerA' | 'partnerB'
  ): string | undefined => {
    if (ev.googleTaskListIds && ev.googleTaskListIds[k]) {
      return ev.googleTaskListIds[k];
    }
    if (ev.googleTaskListId && getTaskGoogleIdForTarget(ev, k) === ev.googleTaskId) {
      return ev.googleTaskListId;
    }
    return undefined;
  };

  const isTaskSyncedForTarget = (
    ev: ScheduleEvent,
    k: 'partnerA' | 'partnerB'
  ): boolean => {
    if (ev.googleTaskSyncedBy && typeof ev.googleTaskSyncedBy[k] === 'boolean') {
      return Boolean(ev.googleTaskSyncedBy[k]);
    }
    if (ev.googleTaskSynced === false) return false;
    return Boolean(getTaskGoogleIdForTarget(ev, k) && ev.googleTaskSynced);
  };

  const buildNormalizedTaskIdMaps = (ev: ScheduleEvent) => {
    const taskIds: { partnerA?: string; partnerB?: string } = { ...(ev.googleTaskIds || {}) };
    const taskListIds: { partnerA?: string; partnerB?: string } = {
      ...(ev.googleTaskListIds || {}),
    };
    if (ev.googleTaskId && Object.keys(taskIds).length === 0) {
      const owner = getLegacyTaskOwner(ev);
      taskIds[owner] = ev.googleTaskId;
      if (ev.googleTaskListId) taskListIds[owner] = ev.googleTaskListId;
    }
    const syncedBy: { partnerA?: boolean; partnerB?: boolean } = {
      ...(ev.googleTaskSyncedBy || {}),
    };
    if (Object.keys(syncedBy).length === 0) {
      if (taskIds.partnerA) syncedBy.partnerA = Boolean(ev.googleTaskSynced);
      if (taskIds.partnerB) syncedBy.partnerB = Boolean(ev.googleTaskSynced);
    }
    return { taskIds, taskListIds, syncedBy };
  };

  const computeGlobalTaskSynced = (
    ev: ScheduleEvent,
    syncedBy: { partnerA?: boolean; partnerB?: boolean }
  ): boolean => {
    if (ev.isShoppingItem && !ev.privateFor) {
      if (canMirrorShoppingBoth) {
        return Boolean(syncedBy.partnerA && syncedBy.partnerB);
      }
      return Boolean(hasPartnerATasks ? syncedBy.partnerA : syncedBy.partnerB);
    }
    const owner: 'partnerA' | 'partnerB' =
      getEffectivePrivateFor(ev) === 'partnerB' ? 'partnerB' : 'partnerA';
    return Boolean(syncedBy[owner]);
  };

  const shouldSyncTaskWithTarget = (
    ev: ScheduleEvent,
    targetKey: 'partnerA' | 'partnerB' | 'shared',
    defaultCreator: PartnerId
  ): boolean => {
    if (targetKey === 'shared') return false;
    if (ev.isShoppingItem) {
      if (ev.privateFor) return ev.privateFor === defaultCreator;
      // 共有買い物タスクは、Google Tasks同期が有効な両パートナーへ双方向ミラー同期する
      return true;
    }
    return getEffectivePrivateFor(ev) === defaultCreator;
  };

  // ⚡ 高速化：各ターゲット（ゆうと・さや・共有）の送信ペイロードを先に組み立て、
  // GAS通信をすべて並列（Promise.all）＆1往復で実行する（従来比 2〜4倍高速化）
  const preparedTargets = activeTargets.map((target) => {
    // 1a. Googleカレンダーから削除すべき予定（tasksOnlyモード時はカレンダー操作を完全スキップして1〜2秒で完了）
    const eventDeletions = isTasksOnlyMode
      ? []
      : Object.values(nextEvents)
      .filter((ev) => {
        if (!ev || !ev.date) return false;
        const existingGId = ev.googleEventIds?.[target.key] || (target.key === 'partnerA' ? ev.googleEventId : undefined);
        if (!existingGId) return false;
        if (ev.deletedAt) return true;
        // Googleカレンダー経由で取り込んだ買い物アイテムは、削除されない限りGoogleカレンダー側から勝手に消さない
        if (ev.isShoppingItem && ev.syncedFromGoogle) return false;
        return !shouldSyncEventToTarget(ev, target.key, hasSharedCal);
      })
      .map((ev) => ({
        id: ev.id,
        paircalId: ev.id,
        googleEventId: ev.googleEventIds?.[target.key] || (target.key === 'partnerA' ? ev.googleEventId : undefined),
        date: ev.date,
        deletedAt: ev.deletedAt || null,
      }));

    // 1a-shift. Googleカレンダーから削除すべきシフト（削除済み または シフト同期ON時に別設定で対象外になった既同期シフト）
    // ※syncShifts: false のときはユーザーのGoogleカレンダー予定を絶対に誤削除しない
    const shiftDeletions = isTasksOnlyMode
      ? []
      : Object.values(nextShifts)
      .filter((s) => {
        if (!s || !s.date) return false;
        const existingGId = s.googleEventIds?.[target.key];
        if (!existingGId) return false;
        if (s.deletedAt) return canPushShift(s.partnerId);
        if (!canPushShift(s.partnerId)) return false;
        return !shouldSyncShiftToTarget(s, target.key);
      })
      .map((s) => ({
        id: `${SHIFT_PAIRCAL_ID_PREFIX}${s.id}`,
        paircalId: `${SHIFT_PAIRCAL_ID_PREFIX}${s.id}`,
        googleEventId: s.googleEventIds?.[target.key],
        date: s.date,
        deletedAt: s.deletedAt || null,
      }));

    const deletions = [...eventDeletions, ...shiftDeletions];

    // 1b. このターゲットに送信（追加・更新）すべきペアカレ予定を抽出
    const eventUpserts = isTasksOnlyMode
      ? []
      : Object.values(nextEvents)
      .filter((ev) => {
        if (!ev || !ev.date || ev.deletedAt) return false;
        const inRange = ev.date >= minDateStr && ev.date <= maxDateStr;
        if (!inRange || !shouldSyncEventToTarget(ev, target.key, hasSharedCal)) return false;
        const existingGId = ev.googleEventIds?.[target.key] || (target.key === 'partnerA' ? ev.googleEventId : undefined);
        if (!existingGId || !ev.googleCalSynced) return true;
        const evUpdatedMs = Date.parse(ev.updatedAt || '') || 0;
        return evUpdatedMs > lastSyncedMs;
      })
      .map((ev) => ({
        id: ev.id,
        googleEventId: ev.googleEventIds?.[target.key] || (target.key === 'partnerA' ? ev.googleEventId : undefined),
        date: ev.date,
        endDate: ev.endDate,
        title: (ev.isTask ? '✅ ' : '') + ev.title,
        isAllDay: ev.isAllDay,
        startTime: ev.startTime,
        endTime: ev.endTime,
        memo: ev.memo,
        categoryId: ev.categoryId,
        supportBadges: ev.supportBadges,
        isTask: ev.isTask,
        reminderMinutes: ev.reminderMinutes,
        updatedAt: ev.updatedAt,
        deletedAt: null,
      }));

    // 1b-shift. このターゲットに送信（追加・更新）すべきペアカレシフトを抽出
    const shiftUpserts = isTasksOnlyMode
      ? []
      : Object.values(nextShifts)
      .filter((s) => {
        if (!s || !s.date || s.deletedAt) return false;
        const inRange = s.date >= minDateStr && s.date <= maxDateStr;
        if (!inRange || !shouldSyncShiftToTarget(s, target.key)) return false;
        const existingGId = s.googleEventIds?.[target.key];
        // 双方向(both)同期時にGoogleから取り込んだ既存シフトを二重書き戻ししないよう、
        // 未紐付け または ペアカレ側で編集して googleCalSynced:false になったシフトのみ送信する
        if (!existingGId || !s.googleCalSynced) return true;
        return false;
      })
      .map((s) => buildShiftUpsertPayload(s, target.key));

    const upserts = [...eventUpserts, ...shiftUpserts];

    // 1c. このターゲットの Google Tasks (ToDoリスト) へ送信すべきタスク・買い物リスト（削除／追加・更新・完了）を抽出
    const taskTargetKey = target.key === 'partnerB' ? 'partnerB' : 'partnerA';
    const taskDeletions = target.syncTasks
      ? Object.values(nextEvents)
          .filter((ev) => {
            if (!ev || !ev.isTask) return false;
            const existingTaskId = getTaskGoogleIdForTarget(ev, taskTargetKey);
            if (!existingTaskId) return false;
            // 削除済み または 買い物→個人タスク化で相手側対象外になったタスクをGoogle ToDoから削除
            if (ev.deletedAt) return shouldSyncTaskWithTarget(ev, target.key, target.defaultCreator) || Boolean(existingTaskId);
            return !shouldSyncTaskWithTarget(ev, target.key, target.defaultCreator);
          })
          .map((ev) => ({
            id: ev.id,
            googleTaskId: getTaskGoogleIdForTarget(ev, taskTargetKey),
            googleTaskListId: getTaskGoogleListIdForTarget(ev, taskTargetKey),
          }))
      : [];

    const taskUpserts = target.syncTasks
      ? Object.values(nextEvents)
          .filter((ev) => {
            if (!ev || !ev.isTask || ev.deletedAt) return false;
            if (!shouldSyncTaskWithTarget(ev, target.key, target.defaultCreator)) return false;
            const existingTaskId = getTaskGoogleIdForTarget(ev, taskTargetKey);
            const syncedForThisTarget = isTaskSyncedForTarget(ev, taskTargetKey);
            // このパートナー側とすでに同期済み（IDあり ＆ 同期済み）なら再プッシュしない（二重登録防止）
            if (existingTaskId && syncedForThisTarget) return false;
            return true;
          })
          .map((ev) => {
            const isShop = Boolean(ev.isShoppingItem);
            const rawTitle = (ev.title || '').trim();
            const pushedTitle = isShop
              ? rawTitle.startsWith('🛒')
                ? rawTitle
                : `🛒 ${rawTitle}`
              : rawTitle;
            const baseMemo = (ev.memo || '')
              .replace(/\n?\[PAIRCAL_SHOPPING:[^\]]*\]/g, '')
              .replace(/\n?📍\s*[^\n]+/g, '')
              .trim();
            const placeLine = isShop && ev.shoppingPlace?.trim() ? `📍 ${ev.shoppingPlace.trim()}` : '';
            const pushedMemo = isShop
              ? [baseMemo, placeLine, SHOPPING_MEMO_TAG].filter(Boolean).join('\n')
              : baseMemo || undefined;
            const pushedDate = isShop
              ? ev.shoppingHasDate
                ? ev.date
                : undefined
              : ev.date;
            return {
              id: ev.id,
              googleTaskId: getTaskGoogleIdForTarget(ev, taskTargetKey),
              googleTaskListId: getTaskGoogleListIdForTarget(ev, taskTargetKey),
              date: pushedDate,
              title: pushedTitle,
              memo: pushedMemo,
              isCompleted: Boolean(ev.isCompleted),
              updatedAt: ev.updatedAt,
            };
          })
      : [];

    return { target, deletions, upserts, taskDeletions, taskUpserts };
  });

  // 全ターゲットへ並列POST（GAS側で byPairCalId ＆ updatedAt 競合保護があるため1往復で完結・リクエスト毎に20秒タイムアウト保護）
  const fetchedResults = await Promise.all(
    preparedTargets.map(async (item) => {
      try {
        const postToGas = async (payloadObj: Record<string, unknown>, timeoutMs = 25_000) => {
          const reqController = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const reqTimeoutId = reqController
            ? globalThis.setTimeout(() => reqController.abort(), timeoutMs)
            : null;
          try {
            const r = await fetch(item.target.gasUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'text/plain;charset=utf-8',
              },
              signal: reqController?.signal,
              body: JSON.stringify(payloadObj),
            });
            if (!r.ok) {
              return { data: null as GasSyncResponse | null, error: new Error(`Googleカレンダー通信エラー (${r.status})`) };
            }
            const d = (await r.json()) as GasSyncResponse;
            if (!d.ok) {
              return { data: d, error: new Error(d.error || 'Googleカレンダー同期中にエラーが発生しました') };
            }
            return { data: d, error: null as Error | null };
          } finally {
            if (reqTimeoutId !== null) globalThis.clearTimeout(reqTimeoutId);
          }
        };

        // ⚡ 買い物・タスク専用高速モード（新GASなら約1〜2秒、旧GASでも20秒タイムアウトで確実に完了）
        if (isTasksOnlyMode) {
          const fastAttempt = await postToGas(
            {
              action: 'sync',
              calendarId: item.target.calendarId,
              pastDays: 7,
              futureDays: 7,
              syncTasks: true,
              tasksOnly: true,
              upserts: [],
              deletions: [],
              taskUpserts: item.taskUpserts,
              taskDeletions: item.taskDeletions,
            },
            20_000
          );
          if (fastAttempt.error || !fastAttempt.data) {
            return {
              ...item,
              data: null as GasSyncResponse | null,
              error: fastAttempt.error || new Error('Googleタスク同期中にエラーが発生しました'),
              calendarFallback: false,
            };
          }
          return {
            ...item,
            upserts: [],
            deletions: [],
            data: fastAttempt.data,
            error: null as Error | null,
            calendarFallback: false,
          };
        }

        // 1回の同期で送るカレンダー予定・シフトは最大12件に制限しつつ、
        // 「今入力・更新した最新アイテム（updatedAtが新しい順）」を最優先で先頭に並べて即Google反映させる！
        const MAX_CAL_UPSERTS_PER_SYNC = 12;
        const cooldownKey = `${item.target.key}:${item.target.gasUrl}`;
        const inCalWriteCooldown =
          item.target.syncTasks &&
          (calendarWriteCooldownUntil.get(cooldownKey) || 0) > Date.now();
        const prioritizedUpserts =
          item.upserts.length > 1
            ? [...item.upserts].sort(
                (a, b) =>
                  (Date.parse(String(b.updatedAt || '')) || 0) -
                  (Date.parse(String(a.updatedAt || '')) || 0)
              )
            : item.upserts;
        const batchUpserts = inCalWriteCooldown
          ? []
          : prioritizedUpserts.length > MAX_CAL_UPSERTS_PER_SYNC
          ? prioritizedUpserts.slice(0, MAX_CAL_UPSERTS_PER_SYNC)
          : prioritizedUpserts;
        const batchDeletions = inCalWriteCooldown ? [] : item.deletions;

        let attempt = await postToGas(
          {
            action: 'sync',
            calendarId: item.target.calendarId,
            pastDays,
            futureDays,
            syncTasks: item.target.syncTasks,
            upserts: batchUpserts,
            deletions: batchDeletions,
            taskUpserts: item.taskUpserts,
            taskDeletions: item.taskDeletions,
          },
          25_000
        );

        // 旧GASで「終日 ⇔ 時間指定」更新時に「終日の予定ではありません。」で落ちた場合、
        // googleEventId付きの既存upsertを両方向とも「削除＋新規作成」に切り替えて自動リトライ（カレンダー＆ToDo両方復旧！）
        if (
          attempt.error &&
          batchUpserts.length > 0 &&
          /終日の予定ではありません|all-day/i.test(attempt.error.message || '')
        ) {
          const extraDels = [...batchDeletions];
          const safeUpserts = batchUpserts.map((u) => {
            if (u.googleEventId) {
              extraDels.push({
                id: u.id,
                paircalId: u.id,
                googleEventId: u.googleEventId,
                date: u.date,
                deletedAt: null,
              });
              return { ...u, googleEventId: undefined };
            }
            return u;
          });
          attempt = await postToGas(
            {
              action: 'sync',
              calendarId: item.target.calendarId,
              pastDays,
              futureDays,
              syncTasks: item.target.syncTasks,
              upserts: safeUpserts,
              deletions: extraDels,
              taskUpserts: item.taskUpserts,
              taskDeletions: item.taskDeletions,
            },
            25_000
          );
        }

        // それでもカレンダー側がエラーになる場合でも、Google ToDo同期だけは絶対に止めないフォールバック（tasksOnly優先＋3分間クールダウン）
        if (attempt.error && item.target.syncTasks && (batchUpserts.length > 0 || batchDeletions.length > 0)) {
          calendarWriteCooldownUntil.set(cooldownKey, Date.now() + 3 * 60 * 1000);
          const tasksOnly = await postToGas(
            {
              action: 'sync',
              calendarId: item.target.calendarId,
              pastDays: 7,
              futureDays: 7,
              syncTasks: true,
              tasksOnly: true,
              upserts: [],
              deletions: [],
              taskUpserts: item.taskUpserts,
              taskDeletions: item.taskDeletions,
            },
            15_000
          );
          if (!tasksOnly.error && tasksOnly.data) {
            return {
              ...item,
              upserts: [],
              deletions: [],
              data: tasksOnly.data,
              error: null as Error | null,
              calendarFallback: true,
            };
          }
        }

        if (attempt.error || !attempt.data) {
          return {
            ...item,
            data: null as GasSyncResponse | null,
            error: attempt.error || new Error('Googleカレンダー同期中にエラーが発生しました'),
            calendarFallback: false,
          };
        }
        if (!inCalWriteCooldown && batchUpserts.length > 0) {
          calendarWriteCooldownUntil.delete(cooldownKey);
        }
        return {
          ...item,
          upserts: batchUpserts,
          deletions: batchDeletions,
          data: attempt.data,
          error: null as Error | null,
          calendarFallback: inCalWriteCooldown && item.upserts.length > 0,
        };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === 'AbortError';
        return {
          ...item,
          data: null as GasSyncResponse | null,
          error: isAbort
            ? new Error('Googleカレンダー同期がタイムアウトしました（15秒）')
            : err instanceof Error
            ? err
            : new Error(String(err)),
          calendarFallback: false,
        };
      }
    })
  );

  const failedTargetLabels: string[] = [];
  let primaryTargetError: Error | null = null;
  let succeededTargetCount = 0;
  for (const fetched of fetchedResults) {
    const { target, deletions, upserts, taskDeletions, taskUpserts, data, error, calendarFallback } = fetched;
    if (calendarFallback) {
      // カレンダー同期をスキップしたため lastGoogleSyncedAt を進めない（未送信シフト・予定の永久欠落を防止）
      allTargetsSucceeded = false;
      failedTargetLabels.push(
        `${target.key === 'partnerB' ? store.metadata?.partners?.partnerB?.name || 'partnerB' : 'ゆうと'}カレンダー(ToDoは同期済)`
      );
    }
    if (error || !data) {
      allTargetsSucceeded = false;
      failedTargetLabels.push(
        target.key === 'partnerA'
          ? store.metadata?.partners?.partnerA?.name || 'ゆうと'
          : target.key === 'partnerB'
          ? store.metadata?.partners?.partnerB?.name || 'さや'
          : '共有'
      );
      if (target.key === 'partnerA') {
        primaryTargetError = error || new Error('Googleカレンダー同期中にエラーが発生しました');
      }
      continue;
    }
    succeededTargetCount++;

    // 2. Googleカレンダー側で採番された googleEventId をペアカレ側のイベントに記録
    const mapping = data.pushedMapping || data.idMap || {};
    const seenGoogleIdsInRemote = new Set<string>();
    const deletedShiftGoogleIds = new Set<string>(
      deletions
        .filter((d) => d.id.startsWith(SHIFT_PAIRCAL_ID_PREFIX) && d.googleEventId)
        .map((d) => String(d.googleEventId))
    );
    const idBumpIso = new Date().toISOString();

    for (const delItem of deletions) {
      if (delItem.id.startsWith(SHIFT_PAIRCAL_ID_PREFIX)) {
        const shiftId = delItem.id.slice(SHIFT_PAIRCAL_ID_PREFIX.length);
        const localShiftDel = nextShifts[shiftId];
        if (localShiftDel) {
          const nextGIds = { ...(localShiftDel.googleEventIds || {}) };
          delete nextGIds[target.key];
          nextShifts[shiftId] = {
            ...localShiftDel,
            googleEventIds: Object.keys(nextGIds).length > 0 ? nextGIds : undefined,
            googleCalSynced: Object.keys(nextGIds).length > 0,
            updatedAt: idBumpIso,
          };
        }
        continue;
      }
      const localDel = nextEvents[delItem.id];
      if (localDel) {
        const nextGIds = { ...(localDel.googleEventIds || {}) };
        delete nextGIds[target.key];
        nextEvents[delItem.id] = {
          ...localDel,
          googleEventId: target.key === 'partnerA' ? undefined : localDel.googleEventId,
          googleEventIds: Object.keys(nextGIds).length > 0 ? nextGIds : undefined,
          googleCalSynced: Object.keys(nextGIds).length === 0 ? true : localDel.googleCalSynced,
          updatedAt: idBumpIso,
        };
      }
    }

    for (const [paircalId, gEventId] of Object.entries(mapping)) {
      if (paircalId.startsWith(SHIFT_PAIRCAL_ID_PREFIX)) {
        const shiftId = paircalId.slice(SHIFT_PAIRCAL_ID_PREFIX.length);
        const localShift = nextShifts[shiftId];
        if (localShift && !localShift.deletedAt) {
          const prevGId = localShift.googleEventIds?.[target.key];
          if (prevGId !== gEventId || !localShift.googleCalSynced) {
            nextShifts[shiftId] = {
              ...localShift,
              googleCalSynced: true,
              googleEventIds: {
                ...(localShift.googleEventIds || {}),
                [target.key]: gEventId,
              },
              ...(prevGId && prevGId !== gEventId ? { updatedAt: idBumpIso } : {}),
            };
            totalPushed++;
          }
        }
        continue;
      }
      const localEv = nextEvents[paircalId];
      if (localEv && !localEv.deletedAt) {
        const prevGId = localEv.googleEventIds?.[target.key];
        if (prevGId !== gEventId || !localEv.googleCalSynced) {
          nextEvents[paircalId] = {
            ...localEv,
            googleCalSynced: true,
            googleEventId: target.key === 'partnerA' ? gEventId : localEv.googleEventId,
            googleEventIds: {
              ...(localEv.googleEventIds || {}),
              [target.key]: gEventId,
            },
            ...(prevGId && prevGId !== gEventId ? { updatedAt: idBumpIso } : {}),
          };
          totalPushed++;
        }
      }
    }

    // 3. Googleカレンダー側にある予定をペアカレへ取り込み・更新（tasksOnly高速モード時はスキップ）
    const remoteEvents = isTasksOnlyMode ? [] : data.remoteEvents || data.events || [];
    for (const rem of remoteEvents) {
      if (!rem.googleEventId || !rem.date) continue;
      seenGoogleIdsInRemote.add(rem.googleEventId);

      // ペアカレがGoogleへ書き込んだシフトイベントは通常予定として重複取り込みしない（Google側で編集されていればシフト枠を更新）
      // ※Googleカレンダー上で別の日へ「複製（コピー）」した予定は説明欄の古い [PAIRCAL_ID:paircal_shift_元の日付_...] が残るため、
      //   日付が一致する場合のみ元シフトとみなし、別日付なら通常のシフト自動取込へ流す！
      if (rem.paircalId && rem.paircalId.startsWith(SHIFT_PAIRCAL_ID_PREFIX)) {
        const shiftId = rem.paircalId.slice(SHIFT_PAIRCAL_ID_PREFIX.length);
        if (shiftId.startsWith(`${rem.date}_`)) {
          const curShift = nextShifts[shiftId];
          if (
            curShift &&
            !curShift.deletedAt &&
            (target.key === 'partnerA' || target.key === 'partnerB') &&
            curShift.partnerId === target.key &&
            canPullShift(target.key)
          ) {
            const remTimeMs = Date.parse(rem.updatedAt || '') || 0;
            const locTimeMs = Date.parse(curShift.updatedAt || '') || 0;
            if (remTimeMs > locTimeMs + 2000) {
              const matchedStamp = matchStampForRemoteShift(
                rem.title || '',
                store.stamps || [],
                target.key,
                store.metadata.partners[target.key]?.name
              );
              if (matchedStamp) {
                const nextStart = rem.isAllDay ? matchedStamp.startTime : rem.startTime || matchedStamp.startTime;
                const nextEnd = rem.isAllDay ? matchedStamp.endTime : rem.endTime || matchedStamp.endTime;
                if (
                  curShift.stampId !== matchedStamp.id ||
                  (curShift.startTime || '') !== (nextStart || '') ||
                  (curShift.endTime || '') !== (nextEnd || '')
                ) {
                  nextShifts[shiftId] = {
                    ...curShift,
                    stampId: matchedStamp.id,
                    customLabel: undefined,
                    startTime: nextStart,
                    endTime: nextEnd,
                    googleCalSynced: true,
                    googleEventIds: {
                      ...(curShift.googleEventIds || {}),
                      [target.key]: rem.googleEventId,
                    },
                    updatedAt: rem.updatedAt || new Date().toISOString(),
                  };
                  totalUpdated++;
                }
              }
            }
          }
          continue;
        }
      }

      if (rem.title && /^🔔 ペアカレ通知連携テスト/.test(rem.title)) {
        continue;
      }
      // ナスカレ(*nscale*)由来のイベントはシフト枠への自動取込のみ許可し、通常予定欄へは絶対に入れない
      const isNscaleMemo = Boolean(rem.memo && rem.memo.trim() === '*nscale*');

      // Googleカレンダーに直接入力されたシフト名（勤務リストまたは定番シフト語彙に一致するもの）をペアカレの「シフト枠」へ自動取り込み！
      // ※シフトと一致したものは絶対に通常予定欄（store.events）へ入れない
      const explicitShiftPartner = detectExplicitShiftPartnerPrefix(
        rem.title || '',
        store.metadata?.partners?.partnerA?.name,
        store.metadata?.partners?.partnerB?.name
      );
      const shiftTargetPartner: PartnerId | undefined =
        target.key === 'partnerA' || target.key === 'partnerB'
          ? explicitShiftPartner && explicitShiftPartner !== target.key
            ? undefined
            : target.key
          : target.key === 'shared' && explicitShiftPartner
          ? explicitShiftPartner
          : undefined;

      if (shiftTargetPartner && canPullShift(shiftTargetPartner)) {
        const partnerName = store.metadata.partners[shiftTargetPartner]?.name;
        const matchedStamp = matchStampForRemoteShift(
          rem.title || '',
          store.stamps || [],
          shiftTargetPartner,
          partnerName
        );
        const genericShift = matchedStamp
          ? undefined
          : matchGenericShiftLabel(rem.title || '', store.stamps || [], partnerName);

        if (matchedStamp || genericShift) {
          const shiftId = `${rem.date}_${shiftTargetPartner}`;
          const existingShift = nextShifts[shiftId];
          const remTimeMs = Date.parse(rem.updatedAt || '') || 0;
          const locTimeMs = Date.parse(existingShift?.updatedAt || '') || 0;
          const nowIso = new Date().toISOString();
          const nextStampId = matchedStamp ? matchedStamp.id : '';
          const nextCustomLabel = matchedStamp ? undefined : genericShift?.label;
          const nextStart = rem.isAllDay
            ? matchedStamp?.startTime
            : rem.startTime || matchedStamp?.startTime;
          const nextEnd = rem.isAllDay
            ? matchedStamp?.endTime
            : rem.endTime || matchedStamp?.endTime;
          const isHolWorkStamp = matchedStamp
            ? Boolean(
                matchedStamp.id === 'shift_hol_work' ||
                matchedStamp.label.includes('休出') ||
                matchedStamp.label.includes('休日出勤')
              )
            : Boolean(genericShift?.isHolidayWork);

          if (!existingShift || existingShift.deletedAt) {
            // 直前にペアカレ側で削除した同一Googleイベントは復活させないが、別IDのシフト（例: ナスカレ等）なら取り込む
            const isSameDeletedRemoteEvent = Boolean(
              existingShift?.deletedAt &&
                ((existingShift.googleEventIds?.[target.key] &&
                  existingShift.googleEventIds[target.key] === rem.googleEventId) ||
                  deletedShiftGoogleIds.has(rem.googleEventId))
            );
            if (!isSameDeletedRemoteEvent || remTimeMs > locTimeMs + 2000) {
              nextShifts[shiftId] = {
                id: shiftId,
                date: rem.date,
                partnerId: shiftTargetPartner,
                stampId: nextStampId,
                ...(nextCustomLabel ? { customLabel: nextCustomLabel } : {}),
                startTime: nextStart,
                endTime: nextEnd,
                isHolidayWork: isHolWorkStamp,
                googleCalSynced: true,
                googleEventIds: {
                  ...(existingShift?.googleEventIds || {}),
                  [target.key]: rem.googleEventId,
                },
                createdBy: shiftTargetPartner,
                createdAt: rem.updatedAt || nowIso,
                updatedAt: rem.updatedAt || nowIso,
                deletedAt: null,
              };
              totalImported++;
            }
          } else {
            const hasShiftDiff =
              existingShift.stampId !== nextStampId ||
              (existingShift.customLabel || '') !== (nextCustomLabel || '') ||
              (existingShift.startTime || '') !== (nextStart || '') ||
              (existingShift.endTime || '') !== (nextEnd || '');
            if (hasShiftDiff && remTimeMs > locTimeMs + 2000) {
              nextShifts[shiftId] = {
                ...existingShift,
                stampId: nextStampId,
                customLabel: nextCustomLabel,
                startTime: nextStart,
                endTime: nextEnd,
                isHolidayWork: isHolWorkStamp,
                googleCalSynced: true,
                googleEventIds: {
                  ...(existingShift.googleEventIds || {}),
                  [target.key]: rem.googleEventId,
                },
                updatedAt: rem.updatedAt || nowIso,
              };
              totalUpdated++;
            } else if (
              existingShift.googleEventIds?.[target.key] !== rem.googleEventId ||
              !existingShift.googleCalSynced
            ) {
              nextShifts[shiftId] = {
                ...existingShift,
                googleCalSynced: true,
                googleEventIds: {
                  ...(existingShift.googleEventIds || {}),
                  [target.key]: rem.googleEventId,
                },
              };
            }
          }

          // 過去に通常予定として取り込まれてしまっていた同一Googleイベントがあれば二重表示を防ぐため静かに整理（Google側からは消さない）
          for (const [evKey, evVal] of Object.entries(nextEvents)) {
            if (
              evVal &&
              !evVal.deletedAt &&
              evVal.syncedFromGoogle &&
              (evVal.googleEventIds?.[target.key] === rem.googleEventId ||
                (target.key === 'partnerA' && evVal.googleEventId === rem.googleEventId))
            ) {
              nextEvents[evKey] = {
                ...evVal,
                googleEventId: undefined,
                googleEventIds: undefined,
                googleCalSynced: true,
                deletedAt: nowIso,
                updatedAt: nowIso,
              };
            }
          }
          continue;
        }
      }

      // ナスカレ(*nscale*)由来のイベントはシフト一致しなかった場合（または取込OFF時）も通常予定欄へは入れない
      if (isNscaleMemo) {
        continue;
      }

      // すでにペアカレが作成したシフト出力用イベント（🐻ゆうと: ... / 🐰さや: ... 等）のみスキップ
      if (rem.title) {
        const pAName = (store.metadata?.partners?.partnerA?.name || 'ゆうと').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pBName = (store.metadata?.partners?.partnerB?.name || 'さや').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const exportedShiftPrefix = new RegExp(
          `^[🐻🐰🐱🐶🦊🐼🐨🦁🐥🐧🧑👩🤵👰]\\s*(?:${pAName}|${pBName}|夫|妻)\\s*[:：]`,
          'u'
        );
        if (exportedShiftPrefix.test(rem.title)) {
          continue;
        }
      }

      // 対応するローカルイベントを検索
      let matchedLocal: ScheduleEvent | undefined;
      if (rem.paircalId && nextEvents[rem.paircalId]) {
        const cand = nextEvents[rem.paircalId];
        const existingGId =
          cand.googleEventIds?.[target.key] ||
          (target.key === 'partnerA' ? cand.googleEventId : undefined);
        // Googleカレンダー上で別の日へ複製（コピー）された予定は別googleEventIdかつ別日付になるため、新規予定として取り込む
        const isDuplicatedOnOtherDate =
          Boolean(existingGId) &&
          existingGId !== rem.googleEventId &&
          cand.date !== rem.date;
        if (!isDuplicatedOnOtherDate) {
          matchedLocal = cand;
        }
      }
      if (!matchedLocal) {
        matchedLocal = Object.values(nextEvents).find(
          (e) =>
            e.googleEventIds?.[target.key] === rem.googleEventId ||
            e.googleEventId === rem.googleEventId
        );
      }
      // 同一日付・同一タイトル・同一開始時刻の未紐付けイベントがあれば重複作成せず紐付け統合する
      if (!matchedLocal && rem.title) {
        const normRemTitle = rem.title.trim();
        const normRemStart = rem.isAllDay ? '' : rem.startTime || '';
        matchedLocal = Object.values(nextEvents).find(
          (e) =>
            e &&
            !e.deletedAt &&
            !e.isTask &&
            e.date === rem.date &&
            e.title.trim() === normRemTitle &&
            (e.isAllDay ? '' : e.startTime || '') === normRemStart &&
            !e.googleEventIds?.[target.key]
        );
      }

      const rawTrimmed = (rem.title || '').trim();
      const rawMemo = (rem.memo || '').trim();
      const shoppingCalDet = detectShoppingItemFromRemote(rawTrimmed, rawMemo);
      const isShoppingCalDetected =
        shoppingCalDet.isShopping || Boolean(matchedLocal?.isShoppingItem);
      const isTaskDetected =
        isShoppingCalDetected ||
        /^(✅|⬜|☑️|【?タスク】?|\[タスク\]|タスク|TODO|ToDo|やること)/i.test(rawTrimmed) ||
        /(【?タスク】?|\[タスク\]|タスク|TODO|ToDo|やること)\s*$/i.test(rawTrimmed) ||
        /([（(【\[](タスク|TODO|ToDo|やること)[）)】\]])/i.test(rawTrimmed) ||
        /(#タスク|【タスク】|\[タスク\])/i.test(rawMemo);
      const cleanTitle = isShoppingCalDetected
        ? shoppingCalDet.cleanTitle
        : rawTrimmed
            .replace(/^(✅|⬜|☑️)\s*/, '')
            .replace(/^(【?タスク】?|\[タスク\]|タスク|TODO|ToDo|やること)[:：\s・]*/i, '')
            .replace(/\s*([（(【\[](タスク|TODO|ToDo|やること)[）)】\]])\s*$/i, '')
            .replace(/\s+(タスク|TODO|ToDo|やること)\s*$/i, '')
            .trim() || rawTrimmed || '(無題の予定)';
      const cleanCalMemo = isShoppingCalDetected ? shoppingCalDet.cleanMemo : rem.memo || undefined;

      if (matchedLocal) {
        // もしローカルで削除済みの場合は復活させない
        if (matchedLocal.deletedAt) continue;

        const remTimeMs = Date.parse(rem.updatedAt || '') || 0;
        const locTimeMs = Date.parse(matchedLocal.updatedAt || '') || 0;

        // Googleカレンダー側でタイトル・日付・時間が変更されていた場合、Google側が新しければペアカレ側を更新
        const hasDiff =
          matchedLocal.title !== cleanTitle ||
          matchedLocal.date !== rem.date ||
          (matchedLocal.endDate || '') !== (rem.endDate || '') ||
          matchedLocal.isAllDay !== rem.isAllDay ||
          (matchedLocal.startTime || '') !== (rem.startTime || '') ||
          (matchedLocal.endTime || '') !== (rem.endTime || '') ||
          (matchedLocal.memo || '') !== (cleanCalMemo || '');

        if (hasDiff && remTimeMs > locTimeMs + 2000) {
          nextEvents[matchedLocal.id] = {
            ...matchedLocal,
            title: cleanTitle,
            date: rem.date,
            endDate: rem.endDate || undefined,
            isAllDay: rem.isAllDay,
            startTime: rem.isAllDay ? undefined : rem.startTime || undefined,
            endTime: rem.isAllDay ? undefined : rem.endTime || undefined,
            memo: cleanCalMemo,
            ...(isShoppingCalDetected
              ? {
                  isTask: true,
                  isShoppingItem: true,
                  ...(shoppingCalDet.cleanPlace ? { shoppingPlace: shoppingCalDet.cleanPlace } : {}),
                }
              : {}),
            googleCalSynced: true,
            googleEventIds: {
              ...(matchedLocal.googleEventIds || {}),
              [target.key]: rem.googleEventId,
            },
            updatedAt: rem.updatedAt || new Date().toISOString(),
          };
          totalUpdated++;
        } else if (!matchedLocal.googleEventIds?.[target.key]) {
          nextEvents[matchedLocal.id] = {
            ...matchedLocal,
            googleCalSynced: true,
            googleEventIds: {
              ...(matchedLocal.googleEventIds || {}),
              [target.key]: rem.googleEventId,
            },
          };
        }
      } else {
        // 新規にGoogleカレンダー（またはスマホのGemini等）から作成された予定をペアカレに自動インポート！
        // 買い物リスト項目の場合は夫婦共有の買い物リストとして、通常タスクの場合は個人カレンダーとして取り込む
        let inferredCat: CalendarCategoryId = target.defaultCategory;
        if (isShoppingCalDetected) {
          inferredCat = 'shared';
        } else if (isTaskDetected) {
          inferredCat = target.defaultCreator;
        } else if (/二人|ふたり|デート|旅行|記念日|外食|結婚/.test(cleanTitle)) {
          inferredCat = 'shared';
        } else if (store.metadata.partners.partnerA.name && cleanTitle.includes(store.metadata.partners.partnerA.name)) {
          inferredCat = 'partnerA';
        } else if (store.metadata.partners.partnerB.name && cleanTitle.includes(store.metadata.partners.partnerB.name)) {
          inferredCat = 'partnerB';
        }

        const catInfo = resolveCategoryInfo(inferredCat, categories, store.metadata);
        const safeHash = stableGoogleIdKey(rem.googleEventId);
        const newId = `gcal_${target.key}_${safeHash}`;

        // 万一同じIDで削除済みだった場合はスキップ
        if (nextEvents[newId]?.deletedAt) continue;

        const nowIso = new Date().toISOString();
        const notifyTarget: NotifyTarget = isShoppingCalDetected
          ? 'both'
          : isTaskDetected
          ? target.defaultCreator
          : inferredCat === 'partnerA'
          ? 'partnerA'
          : inferredCat === 'partnerB'
          ? 'partnerB'
          : 'both';

        nextEvents[newId] = {
          id: newId,
          date: rem.date,
          ...(rem.endDate ? { endDate: rem.endDate } : {}),
          title: cleanTitle,
          categoryId: inferredCat,
          color: catInfo.accentColor,
          isAllDay: rem.isAllDay,
          startTime: rem.isAllDay ? undefined : rem.startTime || undefined,
          endTime: rem.isAllDay ? undefined : rem.endTime || undefined,
          memo: cleanCalMemo,
          isTask: isTaskDetected,
          ...(isShoppingCalDetected
            ? {
                isShoppingItem: true,
                ...(shoppingCalDet.cleanPlace ? { shoppingPlace: shoppingCalDet.cleanPlace } : {}),
              }
            : {}),
          isCompleted: false,
          notifyTarget,
          privateFor: isShoppingCalDetected ? undefined : isTaskDetected ? target.defaultCreator : undefined,
          googleCalSynced: true,
          syncedFromGoogle: true,
          googleEventId: target.key === 'partnerA' ? rem.googleEventId : undefined,
          googleEventIds: {
            [target.key]: rem.googleEventId,
          },
          createdBy: target.defaultCreator,
          createdAt: rem.updatedAt || nowIso,
          updatedAt: rem.updatedAt || nowIso,
        };
        totalImported++;
      }
    }

    // 4. Googleカレンダー側で削除された予定を検知してペアカレ側も論理削除する（tasksOnly高速モード時はスキップ）
    let totalSyncedInRange = 0;
    const calDeleteCandidates: string[] = [];
    if (!isTasksOnlyMode && !calendarFallback) {
    for (const [evId, localEv] of Object.entries(nextEvents)) {
      if (!localEv || localEv.deletedAt) continue;
      if (localEv.date <= minDateStr || localEv.date >= maxDateStr) continue;
      if (!shouldSyncEventToTarget(localEv, target.key, hasSharedCal)) continue;
      const syncedGId = localEv.googleEventIds?.[target.key];
      if (!syncedGId) continue;
      totalSyncedInRange++;
      if (!seenGoogleIdsInRemote.has(syncedGId) && !mapping[evId]) {
        calDeleteCandidates.push(evId);
      }
    }
    }
    const abortCalMassDelete =
      calDeleteCandidates.length >= 5 &&
      (seenGoogleIdsInRemote.size === 0 ||
        calDeleteCandidates.length / Math.max(1, totalSyncedInRange) >= 0.6);
    if (abortCalMassDelete) {
      console.warn(
        `[PairCal] Aborted suspicious mass calendar deletion on ${target.key}: ${calDeleteCandidates.length}/${totalSyncedInRange}`
      );
    } else {
      for (const evId of calDeleteCandidates) {
        const localEv = nextEvents[evId];
        if (!localEv) continue;
        const nowIso = new Date().toISOString();
        const nextGIds = { ...(localEv.googleEventIds || {}) };
        delete nextGIds[target.key];
        nextEvents[evId] = {
          ...localEv,
          googleEventId: target.key === 'partnerA' ? undefined : localEv.googleEventId,
          googleEventIds: nextGIds,
          deletedAt: nowIso,
          updatedAt: nowIso,
        };
        totalUpdated++;
      }
    }

    // 5. Google Tasks (Google ToDoリスト) との双方向同期（Tasks API有効時・買い物リストは2人へ双方向ミラー同期）
    if (target.syncTasks && data.tasksSupported) {
      anyTasksSupported = true;
      const tKey: 'partnerA' | 'partnerB' = target.key === 'partnerB' ? 'partnerB' : 'partnerA';
      const otherKey = getOtherPartnerKey(tKey);
      const pushedTaskMap = data.pushedTaskMapping || {};
      const pushedTaskIdsNow = new Set(taskUpserts.map((tu) => tu.id));
      const seenGoogleTaskIds = new Set<string>();

      for (const delTask of taskDeletions) {
        const localDel = nextEvents[delTask.id];
        if (localDel && localDel.deletedAt) {
          const { taskIds, taskListIds, syncedBy } = buildNormalizedTaskIdMaps(localDel);
          delete taskIds[tKey];
          delete taskListIds[tKey];
          syncedBy[tKey] = true;
          const remainingIds = Object.keys(taskIds).length > 0 ? taskIds : undefined;
          const remainingListIds = Object.keys(taskListIds).length > 0 ? taskListIds : undefined;
          nextEvents[delTask.id] = {
            ...localDel,
            googleTaskId: remainingIds ? taskIds.partnerA || taskIds.partnerB : undefined,
            googleTaskListId: remainingListIds
              ? taskListIds.partnerA || taskListIds.partnerB
              : undefined,
            googleTaskIds: remainingIds,
            googleTaskListIds: remainingListIds,
            googleTaskSyncedBy: syncedBy,
            googleTaskSynced: !remainingIds,
            updatedAt: idBumpIso,
          };
        }
      }

      for (const [paircalId, taskRef] of Object.entries(pushedTaskMap)) {
        const localTask = nextEvents[paircalId];
        if (localTask && !localTask.deletedAt && taskRef?.googleTaskId) {
          const { taskIds, taskListIds, syncedBy } = buildNormalizedTaskIdMaps(localTask);
          const prevTaskId = taskIds[tKey];
          const prevListId = taskListIds[tKey];
          const wasSynced = Boolean(syncedBy[tKey]);
          if (
            prevTaskId !== taskRef.googleTaskId ||
            (taskRef.googleTaskListId && prevListId !== taskRef.googleTaskListId) ||
            !wasSynced
          ) {
            const hadIdChange = prevTaskId !== taskRef.googleTaskId;
            taskIds[tKey] = taskRef.googleTaskId;
            if (taskRef.googleTaskListId) {
              taskListIds[tKey] = taskRef.googleTaskListId;
            }
            syncedBy[tKey] = true;
            const globalSynced = computeGlobalTaskSynced(localTask, syncedBy);
            nextEvents[paircalId] = {
              ...localTask,
              googleTaskSynced: globalSynced,
              googleTaskSyncedBy: syncedBy,
              googleTaskId: taskIds.partnerA || taskIds.partnerB || taskRef.googleTaskId,
              googleTaskListId:
                taskListIds.partnerA ||
                taskListIds.partnerB ||
                taskRef.googleTaskListId ||
                localTask.googleTaskListId,
              googleTaskIds: taskIds,
              googleTaskListIds: Object.keys(taskListIds).length > 0 ? taskListIds : undefined,
              ...(hadIdChange ? { updatedAt: idBumpIso } : {}),
            };
            totalPushed++;
          }
        }
      }

      const remoteTasks = data.remoteTasks || [];
      for (const remTask of remoteTasks) {
        if (!remTask.googleTaskId) continue;
        seenGoogleTaskIds.add(remTask.googleTaskId);

        const shopTaskDet = detectShoppingItemFromRemote(remTask.title, remTask.memo, {
          allowNaturalDictionary: true,
          taskListTitle: remTask.googleTaskListTitle,
        });

        // 1) このパートナー側の GoogleタスクID 完全一致を最優先
        let matchedLocal: ScheduleEvent | undefined = Object.values(nextEvents).find(
          (e) =>
            getTaskGoogleIdForTarget(e, tKey) === remTask.googleTaskId &&
            (Boolean(e.isShoppingItem) || getEffectivePrivateFor(e) === target.defaultCreator)
        );
        // 2) [PAIRCAL_ID:...] による突合（繰り返しタスク別インスタンス除外）
        let isDifferentRecurringInstance = false;
        if (!matchedLocal && remTask.paircalId && nextEvents[remTask.paircalId]) {
          const candidate = nextEvents[remTask.paircalId];
          const candTaskIdForThis = getTaskGoogleIdForTarget(candidate, tKey);
          isDifferentRecurringInstance =
            Boolean(candTaskIdForThis) &&
            candTaskIdForThis !== remTask.googleTaskId &&
            (Boolean(candidate.isCompleted) !== Boolean(remTask.isCompleted) ||
              Boolean(remTask.date && candidate.date && remTask.date !== candidate.date));
          if (!isDifferentRecurringInstance) {
            matchedLocal = candidate;
          }
        }
        // 3) 共有買い物の重複防止：同名買い物タスクにこのパートナー側IDが未紐付けなら paircalId の有無を問わず必ず統合
        if (!matchedLocal && shopTaskDet.isShopping) {
          const normalizedTitle = shopTaskDet.cleanTitle.replace(/^🛒\s*/, '').trim().toLowerCase();
          if (normalizedTitle) {
            matchedLocal = Object.values(nextEvents).find(
              (e) =>
                e &&
                !e.deletedAt &&
                Boolean(e.isShoppingItem) &&
                !e.privateFor &&
                Boolean(e.isCompleted) === Boolean(remTask.isCompleted) &&
                !getTaskGoogleIdForTarget(e, tKey) &&
                e.title.replace(/^🛒\s*/, '').trim().toLowerCase() === normalizedTitle
            );
          }
        }

        const isShoppingTask =
          shopTaskDet.isShopping || Boolean(matchedLocal?.isShoppingItem);
        const cleanTaskTitle = isShoppingTask
          ? shopTaskDet.cleanTitle
          : (remTask.title || '').trim() || '(無題のタスク)';
        const cleanTaskMemo = isShoppingTask ? shopTaskDet.cleanMemo : remTask.memo || undefined;
        const cleanTaskPlace = isShoppingTask ? shopTaskDet.cleanPlace : undefined;
        const nextTaskCompleted = Boolean(remTask.isCompleted);

        if (matchedLocal) {
          if (matchedLocal.deletedAt) continue;

          const { taskIds, taskListIds, syncedBy } = buildNormalizedTaskIdMaps(matchedLocal);
          const remTimeMs = Date.parse(remTask.updatedAt || '') || 0;
          const locTimeMs = Date.parse(matchedLocal.updatedAt || '') || 0;
          const nextTaskDate = remTask.date || matchedLocal.date;
          const nextShoppingHasDate = isShoppingTask
            ? Boolean(remTask.date)
            : matchedLocal.shoppingHasDate;
          const prevEffectiveDate = isShoppingTask
            ? matchedLocal.shoppingHasDate
              ? matchedLocal.date
              : ''
            : matchedLocal.date;
          const remEffectiveDate = isShoppingTask
            ? remTask.date || ''
            : nextTaskDate;

          const hasTaskDiff =
            matchedLocal.title !== cleanTaskTitle ||
            Boolean(matchedLocal.isCompleted) !== nextTaskCompleted ||
            prevEffectiveDate !== remEffectiveDate ||
            (matchedLocal.memo || '') !== (cleanTaskMemo || '') ||
            (isShoppingTask && (matchedLocal.shoppingPlace || '') !== (cleanTaskPlace || ''));

          const wasPushedNow = pushedTaskIdsNow.has(matchedLocal.id);
          const syncedForThis = isTaskSyncedForTarget(matchedLocal, tKey);
          const hasNoUnpushedLocalEdit =
            syncedForThis &&
            !wasPushedNow &&
            (lastSyncedMs === 0 || locTimeMs <= lastSyncedMs);
          // GAS側が「Google側の方が新しい」ため上書きをスキップしたケース（wasPushedNow=true かつ remTimeMs > locTimeMs + 5秒）でも
          // 完了・更新が永久に無視されるデッドロックを防ぎ、Google側の最新状態を確実に採用する
          const remoteIsClearlyNewer = remTimeMs > locTimeMs + 5000;

          // 今まさにプッシュした直後のタスクや未同期ローカル変更があるタスクは、
          // Google側の古い/ラグのある状態で絶対に上書き戻ししない（完了直後の復活バグ防止）
          if (
            hasTaskDiff &&
            (remoteIsClearlyNewer ||
              (!wasPushedNow &&
                syncedForThis &&
                (remTimeMs > locTimeMs + 2000 || hasNoUnpushedLocalEdit)))
          ) {
            taskIds[tKey] = remTask.googleTaskId;
            if (remTask.googleTaskListId) taskListIds[tKey] = remTask.googleTaskListId;
            syncedBy[tKey] = true;
            // 共有買い物が片方のGoogleタスクで完了・編集された場合、もう片方のGoogleタスクへも即ミラー反映する
            if (isShoppingTask && !matchedLocal.privateFor && canMirrorShoppingBoth) {
              syncedBy[otherKey] = false;
              needsMirrorFollowUp = true;
            }
            const nextUpdatedIso = new Date(
              Math.max(Date.now(), remTimeMs, locTimeMs + 1000)
            ).toISOString();
            const updatedEv: ScheduleEvent = {
              ...matchedLocal,
              title: cleanTaskTitle,
              date: nextTaskDate,
              isCompleted: nextTaskCompleted,
              memo: cleanTaskMemo,
              ...(isShoppingTask
                ? {
                    isShoppingItem: true,
                    shoppingPlace: cleanTaskPlace,
                    shoppingHasDate: nextShoppingHasDate,
                    categoryId: 'shared',
                    privateFor: undefined,
                  }
                : {}),
              googleTaskIds: taskIds,
              googleTaskListIds: Object.keys(taskListIds).length > 0 ? taskListIds : undefined,
              googleTaskSyncedBy: syncedBy,
              googleTaskId: taskIds.partnerA || taskIds.partnerB || remTask.googleTaskId,
              googleTaskListId:
                taskListIds.partnerA ||
                taskListIds.partnerB ||
                remTask.googleTaskListId ||
                matchedLocal.googleTaskListId,
              updatedAt: nextUpdatedIso,
            };
            updatedEv.googleTaskSynced = computeGlobalTaskSynced(updatedEv, syncedBy);
            nextEvents[matchedLocal.id] = updatedEv;
            totalUpdated++;
          } else if (
            !hasTaskDiff &&
            (taskIds[tKey] !== remTask.googleTaskId || !syncedBy[tKey])
          ) {
            // リモートとローカルの内容が一致している場合のみ同期済みとしてマークする
            // （※同一ループの1周目で相手側の完了により syncedBy[tKey]=false になった直後に、
            //   2周目の古いリモート応答で syncedBy[tKey]=true に戻してしまう巻き戻りバグを防止！）
            taskIds[tKey] = remTask.googleTaskId;
            if (remTask.googleTaskListId) taskListIds[tKey] = remTask.googleTaskListId;
            syncedBy[tKey] = true;
            const linkedEv: ScheduleEvent = {
              ...matchedLocal,
              googleTaskIds: taskIds,
              googleTaskListIds: Object.keys(taskListIds).length > 0 ? taskListIds : undefined,
              googleTaskSyncedBy: syncedBy,
              googleTaskId: taskIds.partnerA || taskIds.partnerB || remTask.googleTaskId,
              googleTaskListId:
                taskListIds.partnerA ||
                taskListIds.partnerB ||
                remTask.googleTaskListId ||
                matchedLocal.googleTaskListId,
            };
            linkedEv.googleTaskSynced = computeGlobalTaskSynced(linkedEv, syncedBy);
            nextEvents[matchedLocal.id] = linkedEv;
          } else if (hasTaskDiff && !taskIds[tKey]) {
            // 差分ありでローカル側が新しい場合、IDだけ紐付けて syncedBy[tKey]=false は維持（追従同期で上書きさせる）
            taskIds[tKey] = remTask.googleTaskId;
            if (remTask.googleTaskListId) taskListIds[tKey] = remTask.googleTaskListId;
            nextEvents[matchedLocal.id] = {
              ...matchedLocal,
              googleTaskIds: taskIds,
              googleTaskListIds: Object.keys(taskListIds).length > 0 ? taskListIds : undefined,
              googleTaskId: taskIds.partnerA || taskIds.partnerB || remTask.googleTaskId,
            };
          }
        } else {
          const safeHash = stableGoogleIdKey(remTask.googleTaskId);
          // 既に [PAIRCAL_ID:...] が付いているタスクは、別端末のGist同期より先にGoogle同期しても
          // 絶対に別ID（gtask_...）へ分裂させず、元の paircalId のまま取り込む（ピンポン増殖の完全防止）
          const hasExistingPaircalOrigin = Boolean(
            remTask.paircalId && !isDifferentRecurringInstance
          );
          const newId = hasExistingPaircalOrigin
            ? remTask.paircalId!
            : `gtask_${target.key}_${safeHash}`;
          if (nextEvents[newId]?.deletedAt) continue;

          const taskCatId = isShoppingTask ? 'shared' : target.defaultCreator;
          const catInfo = resolveCategoryInfo(taskCatId, categories, store.metadata);
          const nowIso = new Date().toISOString();

          const initTaskIds: { partnerA?: string; partnerB?: string } = {
            [tKey]: remTask.googleTaskId,
          };
          const initTaskListIds: { partnerA?: string; partnerB?: string } | undefined =
            remTask.googleTaskListId ? { [tKey]: remTask.googleTaskListId } : undefined;
          // 既にPairCal由来のIDがある場合は相手端末が既にプッシュ済みのため再ミラーしない
          const shouldMirrorToOther =
            isShoppingTask && canMirrorShoppingBoth && !hasExistingPaircalOrigin;
          const initSyncedBy: { partnerA?: boolean; partnerB?: boolean } = {
            [tKey]: true,
            ...(shouldMirrorToOther
              ? { [otherKey]: false }
              : hasExistingPaircalOrigin && isShoppingTask
              ? { [otherKey]: true }
              : {}),
          };
          if (shouldMirrorToOther) {
            needsMirrorFollowUp = true;
          }

          const importedEv: ScheduleEvent = {
            id: newId,
            date: remTask.date || getLocalTodayStr(),
            title: cleanTaskTitle,
            categoryId: taskCatId,
            color: catInfo.accentColor,
            isAllDay: true,
            memo: cleanTaskMemo,
            isTask: true,
            ...(isShoppingTask
              ? {
                  isShoppingItem: true,
                  ...(cleanTaskPlace ? { shoppingPlace: cleanTaskPlace } : {}),
                  shoppingHasDate: Boolean(remTask.date),
                }
              : {}),
            isCompleted: nextTaskCompleted,
            notifyTarget: isShoppingTask ? 'both' : target.defaultCreator,
            privateFor: isShoppingTask ? undefined : target.defaultCreator,
            googleTaskSynced: shouldMirrorToOther ? false : true,
            googleTaskSyncedBy: initSyncedBy,
            syncedFromGoogle: true,
            googleTaskId: remTask.googleTaskId,
            googleTaskListId: remTask.googleTaskListId || undefined,
            googleTaskIds: initTaskIds,
            googleTaskListIds: initTaskListIds,
            createdBy: target.defaultCreator,
            createdAt: remTask.updatedAt || nowIso,
            updatedAt: remTask.updatedAt || nowIso,
          };
          nextEvents[newId] = importedEv;
          totalImported++;
        }
      }

      // Google Tasks 側で完全削除されたタスクをペアカレ側でも論理削除する（エラー時はスキップ＋大量誤削除ガード）
      if (!data.tasksError) {
        let totalSyncedTasks = 0;
        const taskDeleteCandidates: string[] = [];
        for (const [evId, localEv] of Object.entries(nextEvents)) {
          if (!localEv || localEv.deletedAt || !localEv.isTask) continue;
          if (!shouldSyncTaskWithTarget(localEv, target.key, target.defaultCreator)) continue;
          const existingTaskId = getTaskGoogleIdForTarget(localEv, tKey);
          if (!isTaskSyncedForTarget(localEv, tKey) || !existingTaskId) continue;
          totalSyncedTasks++;
          if (!seenGoogleTaskIds.has(existingTaskId) && !pushedTaskMap[evId]) {
            taskDeleteCandidates.push(evId);
          }
        }
        const abortTaskMassDelete =
          taskDeleteCandidates.length >= 5 &&
          (seenGoogleTaskIds.size === 0 ||
            taskDeleteCandidates.length / Math.max(1, totalSyncedTasks) >= 0.6);
        if (abortTaskMassDelete) {
          console.warn(
            `[PairCal] Aborted suspicious mass task deletion on ${target.key}: ${taskDeleteCandidates.length}/${totalSyncedTasks}`
          );
        } else {
          for (const evId of taskDeleteCandidates) {
            const localEv = nextEvents[evId];
            if (!localEv) continue;
            const nowIso = new Date().toISOString();
            const { taskIds, taskListIds, syncedBy } = buildNormalizedTaskIdMaps(localEv);
            delete taskIds[tKey];
            delete taskListIds[tKey];
            syncedBy[tKey] = true;
            const hasOtherPartnerTask = Boolean(taskIds[otherKey]);
            if (hasOtherPartnerTask) {
              syncedBy[otherKey] = false;
              needsMirrorFollowUp = true;
            }
            nextEvents[evId] = {
              ...localEv,
              googleTaskId: hasOtherPartnerTask ? taskIds[otherKey] : undefined,
              googleTaskListId: hasOtherPartnerTask ? taskListIds[otherKey] : undefined,
              googleTaskIds: hasOtherPartnerTask ? taskIds : undefined,
              googleTaskListIds:
                hasOtherPartnerTask && Object.keys(taskListIds).length > 0
                  ? taskListIds
                  : undefined,
              googleTaskSyncedBy: syncedBy,
              googleTaskSynced: false,
              deletedAt: nowIso,
              updatedAt: nowIso,
            };
            totalUpdated++;
          }
        }
      }
    }
  }

  // 6. 共有買い物リストの重複自動クリーンアップ（同名＆同完了状態の重複を1件に統合し、余剰分はGoogleタスクからも自動削除）
  const dedupNowIso = new Date().toISOString();
  const shoppingGroups = new Map<string, ScheduleEvent[]>();
  for (const ev of Object.values(nextEvents)) {
    if (!ev || ev.deletedAt || !ev.isShoppingItem || ev.privateFor) continue;
    const normTitle = (ev.title || '').replace(/^🛒\s*/, '').trim().toLowerCase();
    if (!normTitle) continue;
    const gKey = `${normTitle}__${Boolean(ev.isCompleted)}`;
    const arr = shoppingGroups.get(gKey) || [];
    arr.push(ev);
    shoppingGroups.set(gKey, arr);
  }
  for (const group of shoppingGroups.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => {
      const aMaps = buildNormalizedTaskIdMaps(a);
      const bMaps = buildNormalizedTaskIdMaps(b);
      const aIdCount = (aMaps.taskIds.partnerA ? 1 : 0) + (aMaps.taskIds.partnerB ? 1 : 0);
      const bIdCount = (bMaps.taskIds.partnerA ? 1 : 0) + (bMaps.taskIds.partnerB ? 1 : 0);
      if (bIdCount !== aIdCount) return bIdCount - aIdCount;
      const aIsNative = !a.id.startsWith('gtask_');
      const bIsNative = !b.id.startsWith('gtask_');
      if (aIsNative !== bIsNative) return aIsNative ? -1 : 1;
      const aHasMemo = Boolean(a.memo?.trim());
      const bHasMemo = Boolean(b.memo?.trim());
      if (aHasMemo !== bHasMemo) return aHasMemo ? -1 : 1;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });

    const winner = group[0];
    const winnerMaps = buildNormalizedTaskIdMaps(winner);
    let winnerModified = false;

    for (const dup of group.slice(1)) {
      const dupMaps = buildNormalizedTaskIdMaps(dup);
      const extraIds: { partnerA?: string; partnerB?: string } = {};
      const extraListIds: { partnerA?: string; partnerB?: string } = {};

      for (const pk of ['partnerA', 'partnerB'] as const) {
        const dupGid = dupMaps.taskIds[pk];
        if (!dupGid) continue;
        if (!winnerMaps.taskIds[pk]) {
          // 勝者にこのパートナー側IDがまだ無ければ引き継ぐ（削除しない）
          winnerMaps.taskIds[pk] = dupGid;
          if (dupMaps.taskListIds[pk]) winnerMaps.taskListIds[pk] = dupMaps.taskListIds[pk];
          winnerMaps.syncedBy[pk] = dupMaps.syncedBy[pk] ?? true;
          winnerModified = true;
        } else if (winnerMaps.taskIds[pk] !== dupGid) {
          // 勝者とは別の余剰GoogleタスクIDなのでGoogleタスク側からも削除対象にする
          extraIds[pk] = dupGid;
          if (dupMaps.taskListIds[pk]) extraListIds[pk] = dupMaps.taskListIds[pk];
        }
      }

      const hasExtraGoogleTasks = Object.keys(extraIds).length > 0;
      if (hasExtraGoogleTasks) {
        needsMirrorFollowUp = true;
      }
      nextEvents[dup.id] = {
        ...dup,
        googleTaskId: hasExtraGoogleTasks ? extraIds.partnerA || extraIds.partnerB : undefined,
        googleTaskListId: hasExtraGoogleTasks
          ? extraListIds.partnerA || extraListIds.partnerB
          : undefined,
        googleTaskIds: hasExtraGoogleTasks ? extraIds : undefined,
        googleTaskListIds:
          hasExtraGoogleTasks && Object.keys(extraListIds).length > 0 ? extraListIds : undefined,
        googleTaskSyncedBy: undefined,
        googleTaskSynced: !hasExtraGoogleTasks,
        deletedAt: dedupNowIso,
        updatedAt: dedupNowIso,
      };
      totalUpdated++;
    }

    if (winnerModified) {
      const updatedWinner: ScheduleEvent = {
        ...winner,
        googleTaskIds:
          Object.keys(winnerMaps.taskIds).length > 0 ? winnerMaps.taskIds : undefined,
        googleTaskListIds:
          Object.keys(winnerMaps.taskListIds).length > 0 ? winnerMaps.taskListIds : undefined,
        googleTaskSyncedBy: winnerMaps.syncedBy,
        googleTaskId: winnerMaps.taskIds.partnerA || winnerMaps.taskIds.partnerB,
        googleTaskListId: winnerMaps.taskListIds.partnerA || winnerMaps.taskListIds.partnerB,
        updatedAt: dedupNowIso,
      };
      updatedWinner.googleTaskSynced = computeGlobalTaskSynced(updatedWinner, winnerMaps.syncedBy);
      nextEvents[winner.id] = updatedWinner;
    }
  }

  if (succeededTargetCount === 0 && primaryTargetError) {
    throw primaryTargetError;
  }

  const nowIso = new Date().toISOString();
  const updatedGcalConfig: GoogleCalendarSyncConfig = {
    ...config,
    lastGoogleSyncedAt:
      !isTasksOnlyMode && allTargetsSucceeded ? syncStartedIso : config.lastGoogleSyncedAt,
    updatedAt: nowIso,
  };
  saveGoogleCalendarSyncConfig(updatedGcalConfig);

  const rawNextStore: CalendarDataStore = {
    ...store,
    metadata: {
      ...store.metadata,
      googleCalendarSyncConfig: updatedGcalConfig,
      updatedAt: nowIso,
    },
    shifts: nextShifts,
    events: nextEvents,
    updatedAt: nowIso,
  };
  const { nextStore } = rolloverUnfinishedShoppingTasks(rawNextStore);

  const parts: string[] = [];
  if (totalImported > 0) parts.push(`Googleから+${totalImported}件取込`);
  if (totalPushed > 0) parts.push(`Googleへ${totalPushed}件反映`);
  if (totalUpdated > 0) parts.push(`${totalUpdated}件更新`);

  const syncLabel = anyTasksSupported ? 'Googleカレンダー＆Googleタスク' : 'Googleカレンダー';
  const warnSuffix =
    failedTargetLabels.length > 0
      ? `（※${failedTargetLabels.join('・')}側は一時エラーで未完了）`
      : '';
  const statusMessage =
    parts.length > 0
      ? `📅 ${syncLabel}同期完了（${parts.join('・')}）✨${warnSuffix}`
      : `📅 ${syncLabel}と双方向同期しました（最新の状態です✨）${warnSuffix}`;

  return {
    nextStore,
    importedCount: totalImported,
    updatedCount: totalUpdated,
    pushedCount: totalPushed,
    tasksSupported: anyTasksSupported,
    needsMirrorFollowUp,
    statusMessage,
  };
}


