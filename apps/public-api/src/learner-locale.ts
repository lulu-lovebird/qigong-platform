import { normalizeLocale, uiDictionary, type Locale } from './ui-localization.js';
export type LearnerLocale = Locale;
export const learnerLocale = normalizeLocale;

const english = {
  noteHeading: 'Practice notes and feelings',
  noteLabel: 'Private practice note (optional)',
  notePlaceholder: 'Write your reflections here. Selecting tags does not change this text.',
  feelingsLabel: 'Quick feelings (select any)',
  notePrivacy: 'Notes and selected feelings are visible only to authorized administrators.',
  noteLength: '{count}/1000 characters',
  noteTooLong: 'The note may contain at most 1000 characters.',
  applicationTitle: 'Join the Qigong Assistant',
  applicationIntro:
    'Enter your Baiyan Qigong membership details for regional administrator review. You cannot check in until approved.',
  privateLink: 'Do not forward this link.',
  lineLink: 'Get your application link in a private LINE chat.',
  name: 'Learner name',
  rosterNameHint:
    'Use the name you registered for the course with, including both names if you registered in Chinese and English.',
  email: 'Website registration email',
  phone: 'Phone including country code (e.g. +886912345678)',
  region: 'Region',
  selectRegion: 'Select a region',
  taiwan: 'Taiwan',
  malaysia: 'Malaysia',
  singapore: 'Singapore',
  hongKong: 'Hong Kong',
  other: 'Other',
  applyButton: 'Submit application',
  invalidApplication: 'Invalid link. Send /start in a private Telegram chat to get a new link.',
  applicationConflict:
    'This link has expired or cannot be accepted. Send /start in a private Telegram chat.',
  applicationFailed: 'Submission failed. Please try again later.',
  sending: 'Sending…',
  applicationSent:
    'Application submitted. Please wait for regional review; check-in is unavailable until approved.',
  applicationApproved:
    'Verification complete! Your account is approved and you can start checking in right away.',
  checkinTitle: 'Qigong check-in',
  checkinHeading: 'Practice check-in',
  checkinIntro:
    'Select a practice date and methods. One entry per date. Yesterday can be made up or corrected before noon in your practice time zone.',
  today: 'Today',
  yesterday: 'Make up yesterday',
  loading: 'Loading check-in data…',
  historyHeading: 'Recent check-ins',
  historyIntro: 'Latest 14 entries. Methods can be corrected before the deadline.',
  methodsHeading: 'Practice methods (select all that apply)',
  submit: 'Complete check-in',
  invalidCheckin: 'Invalid link. Send /checkin in Telegram for a new link.',
  checkinConflict:
    'The link has expired, the date is already recorded, or the correction deadline has passed. Send /checkin in Telegram for a new link.',
  lineConflict:
    'Check-in unavailable: confirm approval, LINE as your primary channel, and a valid date/correction deadline.',
  operationFailed: 'Operation failed. Please try again later.',
  stats: '🔥 {streak}-day streak · {total} days total · Practice time zone: {zone}',
  makeupClosed: 'Makeup closed',
  alreadyRecorded: '{date} recorded.',
  canCorrect: ' You can correct the selected methods.',
  makeupAvailable: '{date} not recorded. You may make it up before noon.',
  notRecorded: '{date} not recorded.',
  correcting: 'Correct methods for {date}',
  saveCorrection: 'Save correction',
  completeDate: 'Record {date}',
  completeMakeup: 'Make up {date}',
  makeupEntry: ' (makeup)',
  correctMethods: 'Correct methods',
  noHistory: 'No check-ins yet.',
  noMethods: 'No practice methods available. Please try again later.',
  expand: 'Expand ',
  selectGroup: ' Select all child methods',
  selectAtLeastOne: 'Select at least one method.',
  corrected: 'Correction saved.',
  checkedIn: 'Check-in saved!',
  languageFailed: 'Language could not be saved. Get a new link from the bot and try again.',
  languageSaved: 'Language set to English. Send /start to apply or /checkin to practice.',
  languagePrompt: 'Choose your interface language:',
  languageHelp: 'Use /language en, /language zh_TW or /language zh_CN.',
  approved: 'Your application is approved. Send /checkin to practice.',
  rejected: 'Your application was not approved. Please contact your regional administrator.',
  pending: 'Your application is under regional review. You cannot check in until approved.',
  linkPending:
    'Your previous link is still valid. Use that link, or send /start after it expires in 30 minutes.',
  applicationLink:
    'Within 30 minutes, complete your name, website email, international phone and region:',
  checkinLink: 'Open this check-in form within 15 minutes:',
  notApproved: 'You are not approved yet, or this is not your primary check-in channel.',
  notificationApproved:
    'Your application is approved! Send /checkin in a private bot chat to practice.',
  notificationRejected:
    'Your application was not approved. Contact your regional administrator for details.'
} as const;
export type LearnerTextKey = keyof typeof english;
const chinese: Record<LearnerTextKey, string> = {
  noteHeading: '心得與感受',
  noteLabel: '私密心得（可不填）',
  notePlaceholder: '記錄自己的心得；選取感受標籤不會改寫這裡的文字。',
  feelingsLabel: '快速感受（可複選）',
  notePrivacy: '心得與所選感受僅供具備權限的管理員查看。',
  noteLength: '{count}/1000 字元',
  noteTooLong: '心得最多 1000 個字元。',
  applicationTitle: '加入氣功小幫手',
  applicationIntro: '請填寫白雁氣功會員資料，供所在地區管理員人工核對。審核通過前無法打卡。',
  privateLink: '請勿將此連結轉傳他人。',
  lineLink: '請透過 LINE 私聊取得加入連結。',
  name: '學員姓名',
  rosterNameHint: '請填寫報名課程時使用的姓名。若以中英文姓名報名，請一併填寫。',
  email: '白雁官網註冊 Email',
  phone: '電話（含國碼，例如 +886912345678）',
  region: '所在地區',
  selectRegion: '請選擇',
  taiwan: '台灣',
  malaysia: '馬來西亞',
  singapore: '新加坡',
  hongKong: '香港',
  other: '其它',
  applyButton: '提交審核申請',
  invalidApplication: '連結無效，請回 Telegram 私聊重新輸入 /start。',
  applicationConflict: '連結已過期或資料無法受理，請回 Telegram 私聊重新輸入 /start。',
  applicationFailed: '提交失敗，請稍後再試。',
  sending: '送出中…',
  applicationSent: '申請已送出，請等待地區管理員核對；審核前無法打卡。',
  applicationApproved: '已通過學員名單驗證！您的帳號已開通，現在即可開始使用打卡小幫手。',
  checkinTitle: '氣功小幫手打卡',
  checkinHeading: '練功打卡',
  checkinIntro:
    '選擇練功日期與功法；每個日期只記錄一次。補登及更正昨天的功法須在練習時區中午 12:00 前。',
  today: '今天',
  yesterday: '補登昨天',
  loading: '載入打卡資料中…',
  historyHeading: '近期打卡紀錄',
  historyIntro: '最近 14 筆；在期限內可更正誤選的功法。',
  methodsHeading: '練習功法（可複選）',
  submit: '完成打卡',
  invalidCheckin: '連結無效，請回 Telegram 輸入 /checkin。',
  checkinConflict: '連結失效、日期已打卡或更正期限已過。請回 Telegram 輸入 /checkin 取得新連結。',
  lineConflict: '目前無法打卡：請確認已核准、LINE 是主要打卡管道，且日期未重複或超過更正期限。',
  operationFailed: '操作失敗，請稍後再試。',
  stats: '🔥 連續 {streak} 天 · 總計 {total} 天 · 練功時區：{zone}',
  makeupClosed: '補登已截止',
  alreadyRecorded: '{date} 已打卡。',
  canCorrect: '可更正所選功法。',
  makeupAvailable: '{date} 尚未打卡，可於中午 12:00 前補登。',
  notRecorded: '{date} 尚未打卡。',
  correcting: '更正 {date} 的功法',
  saveCorrection: '儲存更正',
  completeDate: '完成 {date} 打卡',
  completeMakeup: '完成 {date} 補登',
  makeupEntry: '（補登）',
  correctMethods: '更正功法',
  noHistory: '尚無打卡紀錄。',
  noMethods: '目前沒有可打卡的功法，請稍後再試。',
  expand: '展開',
  selectGroup: ' 勾選即全選子功法',
  selectAtLeastOne: '請至少選擇一項功法。',
  corrected: '更正已儲存。',
  checkedIn: '打卡成功！',
  languageFailed: '語言設定失敗，請回 Bot 取得新連結再試。',
  languageSaved: '已切換繁體中文。輸入 /start 申請或 /checkin 打卡。',
  languagePrompt: '請選擇介面語言：',
  languageHelp: '請輸入 /language en、/language zh_TW 或 /language zh_CN。',
  approved: '你已通過加入審核。請輸入 /checkin 開始打卡。',
  rejected: '你的申請目前未獲核准。如有疑問，請聯絡地區管理員。',
  pending: '你的加入申請已送審，請等待地區管理員核對。審核前尚無法打卡。',
  linkPending:
    '先前的申請連結仍有效，請使用上一則訊息的連結填寫資料；若連結已過期，請在 30 分鐘後重新輸入 /start。',
  applicationLink: '請在 30 分鐘內填寫姓名、官網註冊 Email、含國碼電話與地區，填妥後才會送審：',
  checkinLink: '請在 15 分鐘內開啟打卡表單：',
  notApproved: '尚未通過加入審核，或目前不是你的主要打卡管道。',
  notificationApproved: '你的氣功小幫手加入申請已核准！現在可以私訊 Bot 輸入 /checkin 開始打卡。',
  notificationRejected: '你的氣功小幫手加入申請未獲核准；如需了解原因，請聯絡所在地區管理員。'
};
export const learnerTexts = (locale: LearnerLocale) =>
  locale === 'en'
    ? english
    : {
        ...uiDictionary(locale, chinese),
        ...(locale === 'zh_CN'
          ? {
              rosterNameHint: '请填写报名课程时使用的姓名。若以中英文姓名报名，请一并填写。',
              languageSaved: '已切换简体中文。输入 /start 申请或 /checkin 打卡。',
              languagePrompt: '请选择界面语言：'
            }
          : {})
      };
export const learnerText = (locale: LearnerLocale, key: LearnerTextKey) =>
  learnerTexts(locale)[key];
export const localeQuery = (locale: LearnerLocale) => (locale === 'zh_TW' ? '' : '?lang=' + locale);
