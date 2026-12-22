// ペアカレ (PairCal) データモデル定義

export type PartnerId = 'partnerA' | 'partnerB';
// デフォルトの3項目（二人予定・夫予定・妻予定）に加え、ユーザーが自由に追加・削除可能、さらに操作者限定プライベートモードも可能
export type CalendarCategoryId = string;
export type FilterCategoryId = 'all' | 'private' | CalendarCategoryId;

// カレンダーの予定項目（カテゴリ）定義（追加・削除・カスタマイズ可能）
export interface CalendarCategoryItem {
  id: CalendarCategoryId;
  label: string;          // 例: "二人予定", "夫予定", "妻予定", "記念日", "家事"
  shortLabel: string;     // 例: "二人", "夫", "妻"
  icon: string;           // 例: "💕", "🐻", "🐰"
  accentColor: string;    // HEX
  bgColor: string;        // HEX
  textColor: string;      // HEX
  borderColor: string;    // HEX
  order: number;
}

// シフトスタンプの定義（ポチポチ連続入力用：夫用・妻用で別々に管理可能）
export interface StampPreset {
  id: string;
  partnerId?: PartnerId;  // 'partnerA' (夫の勤務リスト) | 'partnerB' (妻の勤務リスト)
  label: string;          // 例: "日勤", "遅A", "早A", "２夜", "明け", "準早", "準遅", "休み", "年休"
  shortLabel: string;     // カレンダーセル表示用（例: "日勤", "遅A", "早A", "２夜"）
  type: 'shift' | 'event';
  color: string;          // 背景パステルカラー (HEX)
  textColor: string;      // 文字カラー (HEX)
  startTime?: string;     // 付随する開始時間 例: "09:00"
  endTime?: string;       // 付随する終了時間 例: "18:05"
  icon?: string;          // 絵文字アイコン
  isHoliday?: boolean;    // ふたり休日一致判定用の休日フラグ（休・年休・有休・公休など）
  categoryId?: CalendarCategoryId;
  order: number;
}

// 日ごとのシフトデータ（2人並べて表示＋仕事終わりや休日のバイト重ね書き＋残業・休日出勤時間対応）
export interface ShiftEntry {
  id: string;             // `${date}_${partnerId}` (例: "2026-11-03_partnerA")
  date: string;           // "YYYY-MM-DD"
  partnerId: PartnerId;
  stampId: string;        // メインのシフト（例: 日勤、休み、休日出勤）
  customLabel?: string;
  customColor?: string;
  startTime?: string;
  endTime?: string;

  // 普通の仕事＋バイト、または休みの日のバイト等の2つ目（サブ）記載欄
  subStampId?: string;
  subCustomLabel?: string; // 例: "バイト", "副業", "夜バイト"
  subStartTime?: string;   // 例: "18:30"
  subEndTime?: string;     // 例: "22:00"

  // 残業・休日出勤の記録（分単位計算・月間集計対応）
  overtimeMinutes?: number;    // 残業時間（分単位：例 35, 90）
  overtimeStartTime?: string;  // 残業開始時刻（例: "11:00"）
  overtimeEndTime?: string;    // 残業終了時刻（例: "11:35"）
  overtimeHours?: number;      // 従来の時間小数（後方互換用：例 1.5）

  holidayWorkMinutes?: number;   // 休日出勤時間（分単位：例 240, 480）
  holidayWorkStartTime?: string; // 休日出勤開始時刻
  holidayWorkEndTime?: string;   // 休日出勤終了時刻
  holidayWorkHours?: number;     // 従来の時間小数（後方互換用：例 4.0）
  isHolidayWork?: boolean;       // 休日出勤フラグ

  // 仮・見込みフラグ（日終了時に実残業時間をそっちから確認して確定させる機能）
  isTentativeOvertime?: boolean;      // 残業が「仮・見込み予定」かどうか（未確定）
  isTentativeHolidayWork?: boolean;  // 休日出勤が「仮・見込み予定」かどうか（未確定）
  overtimeStatus?: 'tentative' | 'confirmed';      // 既存ヘルパー互換用ステータス
  holidayWorkStatus?: 'tentative' | 'confirmed';  // 既存ヘルパー互換用ステータス

  memo?: string;
  googleCalSynced?: boolean;
  googleEventIds?: {
    partnerA?: string;
    partnerB?: string;
    shared?: string;
  };
  createdBy: PartnerId;
  createdAt: string;      // ISO 8601
  updatedAt: string;      // ISO 8601
  deletedAt?: string | null;
}

// 通知の対象端末（夫の端末のみ／妻の端末のみ／両方）
export type NotifyTarget = PartnerId | 'both';

// カレンダー予定・タスクデータ
export interface ScheduleEvent {
  id: string;             // UUID
  date: string;           // "YYYY-MM-DD"
  endDate?: string;       // "YYYY-MM-DD"
  title: string;          // 予定・タスク名
  categoryId: CalendarCategoryId;
  color: string;          // 色分け用カラーコード
  isAllDay: boolean;
  startTime?: string;     // "HH:mm"
  endTime?: string;       // "HH:mm"
  memo?: string;
  supportBadges?: string[]; // 例: ["🍳夜ごはん不要", "🍱お弁当あり"]
  isTentative?: boolean;    // 仮予定フラグ（「〜予定」「〜かも」）

  // タスク機能＆買い物リスト＆Googleカレンダー端末別通知・双方向自動同期フィールド
  isTask?: boolean;           // true の場合はタスク（ToDoチェック付き）として扱う
  isShoppingItem?: boolean;   // true の場合は🛒買い物リスト項目として扱う（夫婦共有＆Googleタスク双方向連携）
  shoppingCategory?: 'food' | 'daily' | 'other'; // 買い物カテゴリ（食材 / 日用品 / ほしい物・その他）
  shoppingPlace?: string;     // 買う場所・お店（任意：未記載なら空欄）
  shoppingHasDate?: boolean;  // true の場合のみGoogleタスクに買う日(due)を設定する（未設定・falseなら日付なしで登録）
  isCompleted?: boolean;      // タスク・買い物の完了（購入済み）チェック状態
  notifyTarget?: NotifyTarget; // 通知を送る対象（'partnerA'=夫の端末のみ, 'partnerB'=妻の端末のみ, 'both'=両方）
  reminderMinutes?: number;   // Googleカレンダー通知タイミング（分前: 0=定刻, 10=10分前, 30=30分前, 60=1時間前, 1440=前日）
  googleCalSynced?: boolean;  // Googleカレンダーへ登録済みフラグ
  googleEventId?: string;     // Googleカレンダー側のイベントID（単一カレンダー連携・後方互換用）
  googleEventIds?: {          // ゆうと用・さや用・共有用それぞれのGoogleカレンダー内イベントID
    partnerA?: string;
    partnerB?: string;
    shared?: string;
  };
  googleTaskId?: string;      // Google Tasks (ToDoリスト) のタスクID（後方互換用）
  googleTaskListId?: string;  // Google Tasks のタスクリストID（後方互換用・既定: '@default'）
  googleTaskIds?: {           // ゆうと用・さや用それぞれのGoogle Tasks内タスクID（買い物リスト双方向ミラー同期用）
    partnerA?: string;
    partnerB?: string;
  };
  googleTaskListIds?: {       // ゆうと用・さや用それぞれのGoogle TasksタスクリストID
    partnerA?: string;
    partnerB?: string;
  };
  googleTaskSyncedBy?: {      // パートナー別のGoogle Tasks同期済みフラグ
    partnerA?: boolean;
    partnerB?: boolean;
  };
  googleTaskSynced?: boolean; // Google Tasks へ同期済みフラグ
  syncedFromGoogle?: boolean; // Googleカレンダー（またはGemini→Googleカレンダー）から自動取り込みされた予定フラグ

  // 🔒 操作者限定プライベート予定（相手の画面・通知・カレンダーには一切表示しない特別な予定）
  privateFor?: PartnerId;

  createdBy: PartnerId;   // 誰が入れたか
  updatedBy?: PartnerId;  // 誰が最後に更新したか
  createdAt: string;      // いつ予定を入れたか
  updatedAt: string;      // いつ更新したか
  deletedAt?: string | null;
}

// 日付ごとの「🍳すれ違いサポートアイコン（ごはん・家事目印）」記録
export interface DaySupportEntry {
  id: string;             // `support_${date}`
  date: string;           // "YYYY-MM-DD"
  badges: string[];       // 例: ["🍳夜ごはん不要", "🍱お弁当あり", "🚗お迎えお願い"]
  memo?: string;
  updatedBy: PartnerId;
  updatedAt: string;      // ISO 8601
}

// 夫婦のプロフィール＆最終確認（既読）ステータス
export interface PartnerProfile {
  name: string;
  avatar: string;
  themeColor: string;
  bgColor: string;
  lastSeenAt: string;     // ISO 8601
  profileUpdatedAt?: string; // プロフィール名・アイコンの更新日時（Google同期や既読時刻と分離）
}

// 起動時お気に入り画像・ウェルカム画面設定
export interface WelcomeImageConfig {
  enabled: boolean;          // 起動時に表示するかどうか
  dataUrl?: string;          // Base64画像データ または 画像URL（1枚目・後方互換用）
  photos?: string[];         // 複数のお気に入り写真リスト（2枚以上登録すると起動時にランダム表示）
  message?: string;          // 表示メッセージ（例：「今日も1日お疲れ様💕」）
  mode?: 'always' | 'daily'; // 'always'=毎回 / 'daily'=1日1回
  lastShownDate?: string;    // 最終表示日付 "YYYY-MM-DD"
  updatedAt?: string;        // 最終更新日時 ISO 8601
}

// シフトのGoogleカレンダー同期方向（双方向・片方向・OFFをパートナー別に設定可能）
export type ShiftSyncDirection = 'off' | 'fromGoogle' | 'toGoogle' | 'both';

// Googleカレンダー双方向自動同期（GASブリッジ）設定
export interface GoogleCalendarSyncConfig {
  enabled: boolean;
  autoSync: boolean;
  // ゆうと（partnerA）のGAS WebアプリURL と カレンダーID（未入力時は 'primary'）
  partnerAGasUrl?: string;
  partnerACalendarId?: string;
  // さや（partnerB）のGAS WebアプリURL と カレンダーID（未入力時は 'primary'。ゆうとと同じURLでカレンダーIDだけ変える運用も可）
  partnerBGasUrl?: string;
  partnerBCalendarId?: string;
  // ふたり共有GoogleカレンダーID（任意：指定すると二人予定をここへ同期）
  sharedCalendarId?: string;
  // パートナー別のシフト同期方向（'both'=双方向 / 'fromGoogle'=Google→ペアカレ / 'toGoogle'=ペアカレ→Google / 'off'=しない）
  partnerAShiftSyncDirection?: ShiftSyncDirection;
  partnerBShiftSyncDirection?: ShiftSyncDirection;
  // 1つのGAS URLで複数カレンダー（ゆうと・さや・共有）をまとめて同期する統合モードか、個別URLか
  syncShifts?: boolean;                      // 後方互換用フラグ（partnerA/BShiftSyncDirection 優先）
  syncPartnerShiftsToOwnCalendar?: boolean;  // 相手のシフトも自分のGoogleカレンダーに表示するか（デフォルトfalse）
  syncRangePastDays?: number;   // 過去何日分を同期するか（デフォルト30日）
  syncRangeFutureDays?: number; // 未来何日分を同期するか（デフォルト120日）
  lastGoogleSyncedAt?: string;  // 最終同期日時 ISO 8601
  updatedAt?: string;           // 設定自体の更新日時（クラウド共有用）
}

// 🔔 アプリ単体プッシュ通知（Web Push）設定（パートナーごとに通知種類ON/OFF可能）
export interface StoredPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  updatedAt: string;
}

export interface PartnerPushPrefs {
  enabled: boolean;               // このパートナー端末で通知を受け取るか
  onShoppingAdded: boolean;       // 🛒 相手が買い物リストに追加したとき
  onEventAddedOrUpdated: boolean; // 📅 相手が予定を追加・変更したとき
  onShiftUpdated: boolean;        // 🗓️ 相手がシフトを更新したとき
  morningSummary: boolean;        // 🌅 毎朝まとめ通知（リレー定期実行時）
  morningSummaryTime?: string;    // 例: "07:30"
  subscription?: StoredPushSubscription | null;
  updatedAt?: string;
}

export interface PushNotificationConfig {
  relayUrl?: string;       // 無料プッシュ中継URL（例: Cloudflare Workers URL）
  vapidPublicKey?: string; // Web Push VAPID公開鍵（Base64URL）
  partnerA: PartnerPushPrefs;
  partnerB: PartnerPushPrefs;
  updatedAt?: string;
}

export interface CoupleMetadata {
  partners: {
    partnerA: PartnerProfile;
    partnerB: PartnerProfile;
  };
  lastSyncedAt: string;
  updatedAt?: string;
  welcomeImageConfig?: WelcomeImageConfig;
  googleCalendarSyncConfig?: GoogleCalendarSyncConfig;
  pushNotificationConfig?: PushNotificationConfig;
}

// カレンダー全体の保存データストア構造（Conflict-Free Merge対応）
export interface CalendarDataStore {
  version: number;
  metadata: CoupleMetadata;
  categories?: CalendarCategoryItem[];      // カスタマイズ可能なカレンダー予定項目リスト
  categoriesUpdatedAt?: string;             // カテゴリの最終更新日時 ISO 8601
  stamps: StampPreset[];
  stampsUpdatedAt?: string;                 // スタンプ定義の最終更新日時 ISO 8601
  shifts: Record<string, ShiftEntry>;        // key: `${date}_${partnerId}`
  events: Record<string, ScheduleEvent>;     // key: event.id
  daySupports: Record<string, DaySupportEntry>; // key: date ("YYYY-MM-DD")
  updatedAt: string;
}

// クラウド同期設定（GitHub Gist または GitHub リポジトリ内専用データファイル）
export interface CloudSyncConfig {
  enabled: boolean;
  mode: 'gist' | 'repo';
  githubToken: string;
  gistId: string;
  repoOwner?: string;
  repoName?: string;
  repoBranch?: string;
  repoFilePath?: string;
  autoSync: boolean;
}

// 暗号化ペイロード形式（GitHub Gist / リポジトリ保存用）
export interface EncryptedPayload {
  app: 'FutariCal';
  version: number;
  cipher: 'AES-GCM-256';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;           // Base64
  iv: string;             // Base64
  ciphertext: string;     // Base64
  updatedAt: string;
}
