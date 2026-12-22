import { localeQuery, type LearnerLocale } from './learner-locale.js';
import { helpUrl } from './learner-help-content.js';
import { lineLoginScript } from './application-page.js';
import { htmlLocale } from './ui-localization.js';

export type EntryState =
  | 'form_required'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'unavailable'
  | 'privacy'
  | 'invite'
  | 'friend'
  | 'login'
  | 'retry';
type Copy = Record<EntryState, readonly [string, string, string]>;
const messages: Record<LearnerLocale, Copy> = {
  zh_TW: {
    form_required: [
      '打卡前，請先填寫基本資料',
      '請填寫姓名、網站註冊 Email、電話及所在地區，核准後即可打卡。若有專屬邀請，請返回原邀請頁，不必另填一般申請。',
      '填寫基本資料'
    ],
    pending: [
      '你的申請正在審核中',
      '已收到基本資料，不必重複填寫。核准後請回來按「練功打卡」。如需查詢，請聯絡所在地區管理員。',
      '查看協助說明'
    ],
    approved: ['已核准，可以打卡了！', '請點下方按鈕，記錄今天的練功。', '練功打卡'],
    rejected: [
      '申請尚未通過',
      '請聯絡報名時的老師或所在地區管理員，確認資料是否需要更正。',
      '查看協助說明'
    ],
    unavailable: [
      '目前無法使用打卡功能',
      '請聯絡所在地區管理員，確認學員資格及主要打卡管道。',
      '查看協助說明'
    ],
    privacy: [
      '請先確認隱私告知',
      '請先閱讀個人資料使用說明，確認後回小幫手傳送「打卡」。',
      '查看隱私告知'
    ],
    invite: [
      '請接續原本的邀請',
      '請繼續填寫邀請資料，不用另外申請。若無法接續，請重新開啟老師傳來的專屬邀請。',
      '接續邀請'
    ],
    friend: [
      '請先加入好友',
      '請加入白雁氣功打卡小幫手好友，回聊天室傳送「加入」。若有專屬邀請，請回原邀請頁。',
      '加入小幫手好友'
    ],
    login: ['需要重新確認 LINE 身分', '請回小幫手聊天室，再傳一次「打卡」。', '回小幫手聊天室'],
    retry: [
      '暫時無法確認狀態',
      '請稍後再試。也可以回小幫手聊天室傳送「加入」，查詢申請進度。',
      '回小幫手聊天室'
    ]
  },
  zh_CN: {
    form_required: [
      '打卡前，请先填写基本资料',
      '请填写姓名、网站注册 Email、电话及所在地区，核准后即可打卡。若有专属邀请，请返回原邀请页，不必另填一般申请。',
      '填写基本资料'
    ],
    pending: [
      '你的申请正在审核中',
      '已收到基本资料，不必重复填写。核准后请回来按「练功打卡」。如需查询，请联系所在地区管理员。',
      '查看帮助说明'
    ],
    approved: ['已核准，可以打卡了！', '请点下方按钮，记录今天的练功。', '练功打卡'],
    rejected: [
      '申请尚未通过',
      '请联系报名时的老师或所在地区管理员，确认资料是否需要更正。',
      '查看帮助说明'
    ],
    unavailable: [
      '目前无法使用打卡功能',
      '请联系所在地区管理员，确认学员资格及主要打卡渠道。',
      '查看帮助说明'
    ],
    privacy: [
      '请先确认隐私告知',
      '请先阅读个人资料使用说明，确认后回小帮手发送「打卡」。',
      '查看隐私告知'
    ],
    invite: [
      '请接续原本的邀请',
      '请继续填写邀请资料，不用另外申请。若无法接续，请重新打开老师发来的专属邀请。',
      '接续邀请'
    ],
    friend: [
      '请先添加好友',
      '请添加白雁气功打卡小帮手好友，回聊天室发送「加入」。若有专属邀请，请回原邀请页。',
      '添加小帮手好友'
    ],
    login: ['需要重新确认 LINE 身份', '请回小帮手聊天室，再发一次「打卡」。', '回小帮手聊天室'],
    retry: [
      '暂时无法确认状态',
      '请稍后再试。也可以回小帮手聊天室发送「加入」，查询申请进度。',
      '回小帮手聊天室'
    ]
  },
  en: {
    form_required: [
      'Before your first check-in',
      'Enter the name you used to register, website email, phone and region. You can check in after approval. If invited, reopen the original invitation instead.',
      'Complete details'
    ],
    pending: [
      'Application under review',
      'No need to apply again. After approval, choose Check-in. Contact your regional administrator for updates.',
      'Get help'
    ],
    approved: ['Ready to check in', 'Record today’s practice below.', 'Check-in'],
    rejected: [
      'Application not approved',
      'Ask your instructor or regional administrator to check your details.',
      'Get help'
    ],
    unavailable: [
      'Check-in unavailable',
      'Ask your regional administrator to check eligibility and your primary check-in channel.',
      'Get help'
    ],
    privacy: [
      'Review the privacy notice',
      'Read how your information is used, then return to chat and send checkin.',
      'Privacy notice'
    ],
    invite: [
      'Resume your invitation',
      'Continue with your invitation instead of applying separately. Reopen the original invitation if needed.',
      'Resume invitation'
    ],
    friend: [
      'Add the assistant as a friend',
      'Add the assistant and send join. If invited, return to the original invitation.',
      'Add friend'
    ],
    login: [
      'Sign in to LINE again',
      'Return to the assistant and send checkin again.',
      'Return to chat'
    ],
    retry: [
      'Status temporarily unavailable',
      'Try again later or send join in the assistant chat to check your application.',
      'Return to chat'
    ]
  }
};
export const entryCard = (
  locale: LearnerLocale,
  state: EntryState,
  base: string,
  privateToken?: string,
  welcome = false
) => {
  const [heading, description, label] = messages[locale][state];
  const title =
    welcome && state === 'form_required'
      ? locale === 'en'
        ? 'Welcome to Baiyin Qigong!'
        : locale === 'zh_CN'
          ? '欢迎加入白雁气功！'
          : '歡迎加入白雁氣功！'
      : heading;
  const language = localeQuery(locale);
  const chat = 'https://line.me/R/oaMessage/%40556fjenc';
  if ((state === 'invite' || state === 'privacy') && !privateToken)
    throw Error('Missing entry token');
  const uri =
    state === 'invite'
      ? base + '/invite' + language + '#' + privateToken
      : state === 'privacy'
        ? 'https://checkin.baiyinqigong.org/privacy?platform=line&lang=' +
          locale +
          '#' +
          privateToken
        : state === 'approved'
          ? base + '/checkin' + language
          : state === 'form_required'
            ? base + '/start' + language
            : state === 'friend'
              ? 'https://line.me/R/ti/p/%40556fjenc'
              : state === 'login' || state === 'retry'
                ? chat
                : helpUrl('line', locale);
  const invitation =
    state === 'form_required' || state === 'privacy'
      ? { zh_TW: '接續專屬邀請', zh_CN: '接续专属邀请', en: 'Resume invitation' }[locale]
      : undefined;
  const invitationHint = invitation
    ? {
        zh_TW: '請重新打開老師傳給你的原邀請連結，不必另填一般申請。',
        zh_CN: '请重新打开老师发给你的原邀请链接，不必另填一般申请。',
        en: 'Reopen the original invitation from your instructor instead of applying separately.'
      }[locale]
    : undefined;
  return { title, description, label, uri, invitation, invitationHint };
};
export type EntryCard = ReturnType<typeof entryCard>;
export const flexReply = ({ title, description, label, uri, invitation }: EntryCard) => ({
  type: 'flex',
  altText: '白雁氣功 · LINE',
  contents: {
    type: 'bubble',
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'md',
      contents: [
        { type: 'text', text: title, wrap: true, weight: 'bold', size: 'lg', color: '#143F53' },
        { type: 'text', text: description, wrap: true, size: 'md', color: '#243644' }
      ]
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      contents: [
        { type: 'button', style: 'primary', color: '#106753', action: { type: 'uri', label, uri } },
        ...(invitation
          ? [
              {
                type: 'button',
                style: 'link',
                action: { type: 'message', label: invitation, text: invitation }
              }
            ]
          : [])
      ]
    }
  }
});

export const entryPanel =
  '<section id="line-entry" class="card" role="status" hidden><h2 id="entry-title"></h2><p id="entry-copy"></p><a id="entry-cta" style="display:block;padding:13px;text-align:center;color:white;background:#106753;border-radius:9px;text-decoration:none"></a><details id="entry-invitation" hidden><summary style="padding:12px;cursor:pointer;color:#1166a0;text-align:center" id="entry-resume"></summary><p id="entry-hint"></p></details></section>';
// Never insert HTML or navigate to a server-supplied arbitrary origin.
export const entryScript = (locale: LearnerLocale, liffId: string) => {
  const base = 'https://liff.line.me/' + encodeURIComponent(liffId);
  return `
const lineEntry=async(start,unauthenticated=false)=>{
  const login=${JSON.stringify(entryCard(locale, 'login', base))}, retry=${JSON.stringify(entryCard(locale, 'retry', base))};
  let card=login;
  if(!unauthenticated){
    try{
      await lineReady;
      card=retry;
      const accessToken=start?liff.getAccessToken?.():undefined;
      const response=await fetch('/line/onboarding/entry',{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},signal:typeof AbortSignal!=='undefined'&&AbortSignal.timeout?AbortSignal.timeout(25000):undefined,body:JSON.stringify({idToken,locale:${JSON.stringify(locale)},start,accessToken:accessToken||undefined})});
      if(response.status===401)card=login;
      if(response.ok){
        const data=await response.json();
        if(start&&/^[A-Za-z0-9_-]{43}$/.test(data.token||'')){
          location.replace('/line/apply?lang='+${JSON.stringify(locale)}+'#'+data.token);return;
        }
        const target=new URL(data.uri);
        if(['https://liff.line.me','https://checkin.baiyinqigong.org','https://line.me'].includes(target.origin)&&!target.username&&!target.password)card=data;
      }
    }catch{/* No credential, URL or provider error goes into the page. */}
  }
  document.getElementById('entry-title').textContent=card.title;
  document.getElementById('entry-copy').textContent=card.description;
  const link=document.getElementById('entry-cta');link.textContent=card.label;link.href=card.uri;
  const details=document.getElementById('entry-invitation');details.hidden=!card.invitation;details.open=false;
  document.getElementById('entry-resume').textContent=card.invitation||'';
  document.getElementById('entry-hint').textContent=card.invitationHint||'';
  document.getElementById('line-entry').hidden=false;
};`;
};
export const lineStartPage = (
  liffId: string,
  locale: LearnerLocale
) => `<!doctype html><html lang="${htmlLocale(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>白雁氣功 · LINE</title><script src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script><style>body{font:16px/1.6 system-ui;color:#153347;background:#f4f7f8;padding:16px}.card{max-width:440px;margin:auto;background:white;padding:20px;border-radius:16px}</style></head><body><main><p id="checking">${locale === 'en' ? 'Checking your status…' : locale === 'zh_CN' ? '正在确认申请状态…' : '正在確認申請狀態…'}</p>${entryPanel}</main><script>${lineLoginScript(liffId, locale)}${entryScript(locale, liffId)}
lineEntry(true).finally(()=>{document.getElementById('checking').hidden=true;});</script></body></html>`;
