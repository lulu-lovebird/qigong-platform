import { learnerTexts, type LearnerLocale, type LearnerTextKey } from './learner-locale.js';
import { htmlLocale, languageOptions, uiTemplate, uiText } from './ui-localization.js';
import { lineUiText } from './line-ui-localization.js';
import { channelInviteTexts } from './channel-invites.js';

export type LearnerPageChannel = (
  { platform: 'telegram' | 'whatsapp' } | { platform: 'line'; liffId: string }
) & { locale?: LearnerLocale };

// Submission protocol ACK only: not proof that the notice was read or legal consent.
export const telegramReviewNoticeVersion = 'telegram-learner-review-v1';

const providerLabel = (locale: LearnerLocale) =>
  ({ zh_TW: '系統提供', zh_CN: '系统提供', en: 'System provider' })[locale];

export const telegramReviewTransferDisclosure = (locale: LearnerLocale) =>
  locale === 'en'
    ? 'Baiyin Qigong is your point of contact for learner applications and reviews. To review this application, the system may send your self-reported name, phone and email, source-platform nickname, verified source system ID and requested region to explicitly opted-in, currently authorized reviewers in private Telegram cloud chats, solely to review this learner application. A LINE system ID is not a chosen LINE handle; other-platform identities are not inferred. Telegram cloud chats are not end-to-end encrypted or Secret Chats. Already delivered or forwarded data cannot be recalled. Reviewers must not forward or reuse it.'
    : locale === 'zh_CN'
      ? '本服务的学员申请与审核对口为白雁气功（Baiyin Qigong）。为审核本次申请，系统可能将您自行填写的姓名、电话及电子邮箱、来源平台昵称、已验证的来源系统 ID 与申请地区，传送至已明确同意且当前获授权的审核员的私人 Telegram 云端聊天，仅供审核本次学员申请。LINE 系统 ID 不是自选 LINE 帐号；不推断其他平台身份。Telegram 云端聊天并非端到端加密或秘密聊天；已送达或转发的资料无法收回。审核员不得转发或另作他用。'
      : '本服務的學員申請與審核對口為白雁氣功（Baiyin Qigong）。為審核本次申請，系統可能將您自行填寫的姓名、電話及電子信箱、來源平台暱稱、已驗證來源系統 ID 與申請地區，傳送至已明確同意且目前具權限的審核員之私人 Telegram 雲端聊天，僅供審核此學員申請。LINE 系統 ID 不是自選 LINE 帳號；不推斷其他平台身分。Telegram 雲端聊天並非端對端加密或秘密聊天；已送達或轉傳的資料無法收回。審核員不得轉傳或另作他用。';

const whatsappDisclosure = (locale: LearnerLocale) =>
  ({
    zh_TW:
      '您正在透過 WhatsApp 向白雁氣功（Baiyin Qigong）申請加入。僅為審核本次申請，您填寫的姓名、電話、電子信箱及地區，以及 WhatsApp 暱稱與已驗證的 WhatsApp 帳號識別碼，可能傳送至已明確同意且目前具權限的審核員之私人 Telegram 雲端聊天。這類聊天並非端對端加密或秘密聊天；已送達或轉傳的資料無法收回。審核員不得轉傳或另作他用。',
    zh_CN:
      '您正在通过 WhatsApp 向白雁气功（Baiyin Qigong）申请加入。仅为审核本次申请，您填写的姓名、电话、电子邮箱及地区，以及 WhatsApp 昵称与已验证的 WhatsApp 账号标识符，可能发送至已明确同意且当前获授权的审核员的私人 Telegram 云端聊天。这类聊天并非端到端加密或秘密聊天；已送达或转发的资料无法收回。审核员不得转发或另作他用。',
    en: 'You are applying to Baiyin Qigong through WhatsApp. Solely to review this application, your name, phone, email and requested region, along with your WhatsApp nickname and verified WhatsApp account ID, may be sent to currently authorized reviewers who have opted in, in their private Telegram cloud chats. These are not end-to-end encrypted or Secret Chats. Delivered or forwarded data cannot be recalled. Reviewers must not forward or reuse it.'
  })[locale];
const callingCodeLabel = (locale: LearnerLocale) =>
  ({ zh_TW: '國碼', zh_CN: '国家区号', en: 'Calling code' })[locale];

export const pageTexts = (channel: LearnerPageChannel) =>
  channel.platform === 'line'
    ? {
        ...learnerTexts(channel.locale ?? 'zh_TW'),
        applicationIntro: {
          zh_TW:
            '請在 30 分鐘內填寫報名資料。符合名單及資格者可自動核准，其餘申請由地區管理員審核。',
          zh_CN:
            '请在 30 分钟内填写报名资料。符合名单及资格者可自动核准，其余申请由地区管理员审核。',
          en: 'Complete your details within 30 minutes. Eligible roster matches may be approved automatically. Other applications go to regional review.'
        }[channel.locale ?? 'zh_TW'],
        lineLink: learnerTexts(channel.locale ?? 'zh_TW').privateLink,
        invalidApplication: lineUiText(
          channel.locale ?? 'zh_TW',
          '連結無效，請回 LINE 私聊輸入「加入」。'
        ),
        applicationConflict: lineUiText(
          channel.locale ?? 'zh_TW',
          '連結已過期或資料無法受理，請回 LINE 私聊輸入「加入」。'
        ),
        invalidCheckin: lineUiText(channel.locale ?? 'zh_TW', '請回 LINE 私聊輸入「打卡」。'),
        checkinConflict: learnerTexts(channel.locale ?? 'zh_TW').lineConflict
      }
    : channel.platform === 'whatsapp'
      ? {
          ...learnerTexts(channel.locale ?? 'zh_TW'),
          invalidApplication:
            channel.locale === 'en'
              ? 'Invalid link. Reply join in WhatsApp for a new link.'
              : uiText(channel.locale ?? 'zh_TW', '連結無效，請回 WhatsApp 私聊輸入「加入」。'),
          applicationConflict:
            channel.locale === 'en'
              ? 'Application link expired or unavailable. Reply join in WhatsApp.'
              : uiText(
                  channel.locale ?? 'zh_TW',
                  '申請連結過期或無法受理，請回 WhatsApp 私聊輸入「加入」。'
                ),
          invalidCheckin:
            channel.locale === 'en'
              ? 'Invalid link. Reply checkin in WhatsApp.'
              : uiText(channel.locale ?? 'zh_TW', '連結無效，請回 WhatsApp 私聊輸入「打卡」。'),
          checkinConflict:
            channel.locale === 'en'
              ? 'Link expired, date already recorded or correction deadline passed. Reply checkin in WhatsApp.'
              : uiText(
                  channel.locale ?? 'zh_TW',
                  '連結失效、日期已打卡或更正期限已過。請回 WhatsApp 私聊輸入「打卡」。'
                )
        }
      : learnerTexts(channel.locale ?? 'zh_TW');

export const languageSwitchScript = (
  platform: 'telegram' | 'whatsapp' | 'line',
  locale: LearnerLocale
) => `
    document.getElementById('languageSwitch').addEventListener('change', async () => {
      const selector=document.getElementById('languageSwitch'),next=selector.value;
      if(!['zh_TW','zh_CN','en'].includes(next)||next===${JSON.stringify(locale)}||(document.getElementById('submitButton')?.disabled||form.querySelector('button')?.disabled)){selector.value=${JSON.stringify(locale)};return;}
      if([...new FormData(form)].some(([,value])=>String(value).trim())&&!confirm(${JSON.stringify(locale === 'en' ? 'Switching language discards unsent details. Continue?' : uiText(locale, '切換語言會清除未送出的資料，確定繼續？'))})) {selector.value=${JSON.stringify(locale)};return;}
      try {
        ${platform === 'line' ? 'await lineReady;' : ''}
        const response=await fetch('/${platform}/preferences/language',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({${platform === 'line' ? 'idToken' : 'token'},locale:next})});
        if(!response.ok)throw Error(ui.languageFailed);
        document.cookie='__Host-qigong-learner-locale='+next+'; Path=/; Max-Age=31536000; Secure; SameSite=Lax';
        location.replace(location.pathname+'?lang='+next+'#'+token);
      } catch {selector.value=${JSON.stringify(locale)};status.textContent=ui.languageFailed;}
    });
`;

const whatsappApplicationLanguageScript = (locale: LearnerLocale) => `
    const applicationInterfaces = ${JSON.stringify(
      Object.fromEntries(
        (['zh_TW', 'zh_CN', 'en'] as const).map((language) => [
          language,
          {
            ...pageTexts({ platform: 'whatsapp', locale: language }),
            languageLabel: language === 'en' ? 'Language' : uiText(language, '介面語言'),
            reviewTransferDisclosure: whatsappDisclosure(language),
            callingCodeLabel: callingCodeLabel(language),
            providerLabel: providerLabel(language),
            notificationConsentLabel:
              language === 'en'
                ? 'I agree to receive WhatsApp messages about my application decision. Reply STOP to opt out.'
                : uiText(language, '我同意透過 WhatsApp 接收申請審核結果通知；可回覆 STOP 取消。')
          }
        ])
      )
    ).replaceAll('<', '\\u003c')};
    let applicationLocale = ${JSON.stringify(locale)};
    const renderApplicationLanguage = next => {
      const statusKey=Object.keys(ui).find(key=>ui[key]===status.textContent);
      applicationLocale=next;ui=applicationInterfaces[next];
      document.documentElement.lang=next==='en'?'en':next==='zh_CN'?'zh-Hans':'zh-Hant';
      document.title=ui.applicationTitle;
      for(const [id,key]of Object.entries({applicationCodeLabel:'callingCodeLabel',applicationTitleText:'applicationTitle',applicationLanguageText:'languageLabel',applicationNameText:'name',applicationNameHint:'rosterNameHint',applicationEmailText:'email',applicationPhoneText:'phone',applicationRegionText:'region',applicationRegionPlaceholder:'selectRegion',applicationRegionTw:'taiwan',applicationRegionMy:'malaysia',applicationRegionSg:'singapore',applicationRegionHk:'hongKong',applicationRegionOther:'other',applicationOtherCode:'other',applicationConsentText:'notificationConsentLabel',applicationSubmitButton:'applyButton',applicationReviewDisclosureText:'reviewTransferDisclosure',applicationProviderLabel:'providerLabel'}))document.getElementById(id).textContent=ui[key];
      document.getElementById('applicationNotesLabel').textContent=next==='en'?'Notes':next==='zh_CN'?'备注':'備註';
      document.getElementById('applicationIntroText').textContent=ui.applicationIntro+' '+ui.privateLink;
      document.getElementById('languageSwitch').value=next;
      if(statusKey)status.textContent=ui[statusKey];
      document.cookie='__Host-qigong-learner-locale='+next+'; Path=/; Max-Age=31536000; Secure; SameSite=Lax';
      history.replaceState(null,'',location.pathname+'?lang='+next);
    };
    renderApplicationLanguage(applicationLocale);
    document.getElementById('languageSwitch').addEventListener('change',()=>{
      const selector=document.getElementById('languageSwitch'),next=selector.value;
      if(!Object.hasOwn(applicationInterfaces,next)||next===applicationLocale||form.querySelector('button')?.disabled){selector.value=applicationLocale;return;}
      renderApplicationLanguage(next);
    });
`;

// continuation is a server-built, allowlisted public preview path, never a callback URL.
// localeOptions preserves whether the public entry really supplied a language;
// omitted options retain the existing callers' bootstrap contract.
export const lineLoginScript = (
  liffId: string,
  locale: LearnerLocale = 'zh_TW',
  continuation?: string,
  localeOptions?: { readonly explicitLocale: LearnerLocale | null }
) => {
  const messages = {
    primary: lineUiText(
      locale,
      '正在開啟 LINE 頁面，請稍候；若停留在此頁，請回 LINE 聊天重新取得連結。'
    ),
    incomplete: lineUiText(
      locale,
      'LINE 登入未完成，已停止重複導向登入；請回 LINE 聊天重新輸入「加入」或「打卡」，使用新 LIFF 連結開啟。'
    ),
    loggingIn: lineUiText(locale, '正在前往 LINE 登入，請完成登入後再試。'),
    missing: lineUiText(locale, 'LINE 登入尚未完成，請重新開啟頁面。'),
    switching: lineUiText(locale, '正在切換介面語言，請稍候。')
  };
  return `
    const liffId = ${JSON.stringify(liffId).replaceAll('<', '\\u003c')};
    const lineInterfaceLocale=${JSON.stringify(locale)},lineLoginText=${JSON.stringify(messages)};
    let loginRedirectUri = ${continuation ? `new URL(${JSON.stringify(continuation).replaceAll('<', '\\u003c')}, location.href).href` : 'location.href'};
    const lineInitialQuery = new URLSearchParams(location.search || '');
    const linePrimaryRedirect = lineInitialQuery.has('liff.state');
    const lineLoginReturned = ['_line_login_attempt','code','error','liffClientId'].some(key => lineInitialQuery.has(key));
    const linePrivateFragment=${continuation ? "''" : "/^#([A-Za-z0-9_-]{43})(?:[?&]|$)/.exec(location.hash||'')?.[1]||''"};
    const lineLocaleCodes=['zh_TW','zh_CN','en'];
    const lineRequestedLocale=${localeOptions ? JSON.stringify(localeOptions.explicitLocale) : continuation ? JSON.stringify(locale) : "lineInitialQuery.get('lang')"};
    const lineSavedLocale=(document.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('__Host-qigong-learner-locale='))?.slice('__Host-qigong-learner-locale='.length);
    let idToken = '';
    const lineReady = (async () => {
      await liff.init({ liffId });
      if (linePrimaryRedirect) throw new Error(lineLoginText.primary);
      if (!liff.isLoggedIn()) {
        if ((typeof liff.isInClient === 'function' && liff.isInClient()) || lineLoginReturned)throw new Error(lineLoginText.incomplete);
        const redirect = new URL(loginRedirectUri);redirect.searchParams.set('_line_login_attempt', '1');loginRedirectUri = redirect.href;liff.login({ redirectUri: loginRedirectUri });throw new Error(lineLoginText.loggingIn);
      }
      idToken = liff.getIDToken() || '';if(!idToken)throw new Error(lineLoginText.missing);
      history.replaceState(null, '', ${continuation ? JSON.stringify(continuation).replaceAll('<', '\\u003c') : "location.pathname+(lineLocaleCodes.includes(lineRequestedLocale)?'?lang='+lineRequestedLocale:'')"});
      if(!lineLocaleCodes.includes(lineRequestedLocale)&&!lineLocaleCodes.includes(lineSavedLocale)){
        let preferred=null;
        try{const r=await fetch('/line/preferences/language',{method:'POST',cache:'no-store',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({idToken})});if(r.ok){const saved=await r.json();if(lineLocaleCodes.includes(saved.locale))preferred=saved.locale;}}catch{/* Presentation preference failure never bypasses the later authenticated API. */}
        if(preferred&&preferred!==lineInterfaceLocale){const target=new URL(${continuation ? JSON.stringify(continuation).replaceAll('<', '\\u003c') : 'location.pathname'},location.href);target.searchParams.set('lang',preferred);location.replace(target.pathname+target.search+(linePrivateFragment?'#'+linePrivateFragment:''));throw new Error(lineLoginText.switching);}
      }
    })();
  `;
};

export const renderApplicationPage = (channel: LearnerPageChannel) => {
  const locale = channel.locale ?? 'zh_TW';
  const texts = pageTexts(channel);
  const t = (key: LearnerTextKey) => texts[key];
  const intro = `<p id="applicationIntroText">${t('applicationIntro')} ${t(channel.platform === 'line' ? 'lineLink' : 'privateLink')}</p>`;
  return uiTemplate(locale)`<!doctype html>
<html lang="${htmlLocale(locale)}">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow"><title>${t('applicationTitle')}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 34rem; margin: 2rem auto; padding: 0 1rem; color: #203027; background: #f8faf8; }
    main { background: white; padding: 1.5rem; border-radius: .7rem; border: 1px solid #dae5db; }
    label { display: block; margin: 1rem 0; } input, select { display: block; box-sizing: border-box; width: 100%; padding: .65rem; margin-top: .35rem; }
    [hidden] { display: none !important; }
    .field-group { margin: 1rem 0; } .field-group > label { margin: 0; }
    .phone-row { display: flex; gap: 6px; align-items: center; margin-top: .35rem; }
    .phone-row select { width: auto; flex: 0 0 auto; max-width: 48%; min-height: 44px; padding: 6px; margin-top: 0; border: 1px solid #305888; border-radius: 6px; background: white; }
    .phone-row input { flex: 1 1 0%; min-width: 0; width: auto; margin-top: 0; }
    button { padding: .7rem 1rem; background: #285c3b; border: 0; border-radius: .4rem; color: white; cursor: pointer; }
    button:disabled { opacity: .5; } #status { min-height: 2rem; }
    input[type="checkbox"] { display: inline; width: auto; margin-right: .5rem; }
  </style>
${channel.platform === 'line' ? '<script src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>' : ''}
</head>
<body>
  <main>
    <h1 id="applicationTitleText">${t('applicationTitle')}</h1>
    <nav><label><span id="applicationLanguageText">${locale === 'en' ? 'Language' : uiText(locale, '介面語言')}</span> <select id="languageSwitch">${languageOptions(locale)}</select></label></nav>
    <p id="applicationReviewDisclosureText">${(channel.platform === 'whatsapp' ? whatsappDisclosure(locale) : telegramReviewTransferDisclosure(locale)).replaceAll('&', '&amp;')}</p>
    <form id="application">
      <label><span id="applicationNameText">${t('name')}</span><input name="name" id="applicationNameInput" autocomplete="name" maxlength="150" aria-describedby="applicationNameHint" required></label>
      <small id="applicationNameHint">${t('rosterNameHint')}</small>
      <label><span id="applicationEmailText">${t('email')}</span><input name="email" id="applicationEmailInput" type="email" autocomplete="email" maxlength="254" required></label>
      <div class="field-group"><label for="applicationPhoneInput"><span id="applicationPhoneText">${t('phone')}</span></label>
        <div class="phone-row">
          <select id="applicationCountryCode" aria-label="Country code">
            <option value="+886">${channel.platform === 'whatsapp' ? 'TW +886' : '🇹🇼 台灣 (+886)'}</option>
            <option value="+852">${channel.platform === 'whatsapp' ? 'HK +852' : '🇭🇰 香港 (+852)'}</option>
            <option value="+60">${channel.platform === 'whatsapp' ? 'MY +60' : '🇲🇾 馬來西亞 (+60)'}</option>
            <option value="+65">${channel.platform === 'whatsapp' ? 'SG +65' : '🇸🇬 新加坡 (+65)'}</option>
            <option value="other" id="applicationOtherCode">${channel.platform === 'whatsapp' ? t('other') : '🌐 其它'}</option>
          </select>
          <input name="phone" id="applicationPhoneInput" type="tel" autocomplete="tel" placeholder="0912345678" required>
        </div>
      </div>
      ${channel.platform === 'whatsapp' ? `<label id="applicationCustomCodeRow" hidden><span id="applicationCodeLabel">${callingCodeLabel(locale)}</span><input id="applicationCustomCode" type="tel" autocomplete="tel-country-code" placeholder="+1" pattern="[+]?[1-9][0-9]{0,2}" maxlength="4" disabled></label>` : ''}
      <label><span id="applicationRegionText">${t('region')}</span><select name="region" id="applicationRegionInput" required>
        <option value="" id="applicationRegionPlaceholder">${t('selectRegion')}</option><option value="tw-general" id="applicationRegionTw">${t('taiwan')}</option>
        <option value="my-general" id="applicationRegionMy">${t('malaysia')}</option><option value="sg-general" id="applicationRegionSg">${t('singapore')}</option>
        <option value="hk-general" id="applicationRegionHk">${t('hongKong')}</option><option value="other-general" id="applicationRegionOther">${t('other')}</option>
      </select></label>
      ${channel.platform === 'whatsapp' ? `<label><input name="notificationConsent" type="checkbox" required id="applicationConsentInput"><span id="applicationConsentText">${channel.locale === 'en' ? 'I agree to receive WhatsApp messages about my application decision. Reply STOP to opt out.' : uiText(locale, '我同意透過 WhatsApp 接收申請審核結果通知；可回覆 STOP 取消。')}</span></label>` : ''}
      <button type="submit" id="applicationSubmitButton">${t('applyButton')}</button>
    </form>
    <p id="status" role="status" aria-live="polite"></p>
    ${
      channel.platform === 'line'
        ? `<a id="line-next" hidden style="display:block;text-align:center;background:#106753;color:white;border-radius:9px;padding:13px;text-decoration:none" href="/line/checkin?lang=${locale}">${locale === 'en' ? 'Check-in' : locale === 'zh_CN' ? '练功打卡' : '練功打卡'}</a>
    <a id="line-chat" hidden href="https://line.me/R/oaMessage/%40556fjenc">${locale === 'en' ? 'Return to the assistant chat' : locale === 'zh_CN' ? '回小帮手聊天室' : '回小幫手聊天室'}</a>`
        : ''
    }
    <aside style="margin:24px 0 12px;border-top:1px solid #d1d5db;padding-top:12px;font-size:14px;color:#4b5563"><strong id="applicationNotesLabel">${locale === 'en' ? 'Notes' : locale === 'zh_CN' ? '备注' : '備註'}</strong>${intro}</aside>
  </main>
  <footer><span id="applicationProviderLabel">${providerLabel(locale)}</span>: Bean, Bird &amp; Badminton Tech Consulting</footer>
  <script>
    const token = location.hash.slice(1);
    ${channel.platform === 'whatsapp' ? 'let' : 'const'} ui = ${JSON.stringify(texts).replaceAll('<', '\\u003c')};
    ${channel.platform === 'line' ? lineLoginScript(channel.liffId, channel.locale ?? 'zh_TW') : "history.replaceState(null, '', location.pathname);"}
    const form = document.getElementById('application');
    const status = document.getElementById('status');
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      form.hidden = true; status.textContent = ui.invalidApplication;
      ${channel.platform === 'line' ? "document.getElementById('line-chat').hidden=false;" : ''}
    }
    ${
      channel.platform === 'line'
        ? `
    form.querySelector('button').disabled = true;
    lineReady.then(() => { form.querySelector('button').disabled = false; }).catch(error => { form.hidden = true; status.textContent = error.message;document.getElementById('line-chat').hidden=false; });`
        : ''
    }
    ${channel.platform === 'whatsapp' ? whatsappApplicationLanguageScript(locale) : languageSwitchScript(channel.platform, locale)}
    const regionSelect = document.getElementById('applicationRegionInput');
    const countrySelect = document.getElementById('applicationCountryCode');
    const phoneInput = document.getElementById('applicationPhoneInput');
    const updateCountryPlaceholder = () => {
      if (!countrySelect || !phoneInput) return;
      const code = countrySelect.value;
      ${
        channel.platform === 'whatsapp'
          ? `const custom=document.getElementById('applicationCustomCode'), other=code==='other';
      document.getElementById('applicationCustomCodeRow').hidden=!other; custom.disabled=!other;custom.required=other;`
          : ''
      }
      if (code === '+886') phoneInput.placeholder = '0912345678';
      else if (code === '+852') phoneInput.placeholder = '91234567';
      else if (code === '+60') phoneInput.placeholder = '0123456789';
      else if (code === '+65') phoneInput.placeholder = '81234567';
      else phoneInput.placeholder = ${channel.platform === 'whatsapp' ? "'2025550123'" : "'+886912345678'"};
    };
    if (regionSelect && countrySelect) {
      regionSelect.addEventListener('change', () => {
        const r = regionSelect.value;
        if (r === 'tw-general') countrySelect.value = '+886';
        else if (r === 'hk-general') countrySelect.value = '+852';
        else if (r === 'my-general') countrySelect.value = '+60';
        else if (r === 'sg-general') countrySelect.value = '+65';
        else countrySelect.value = 'other';
        updateCountryPlaceholder();
      });
      countrySelect.addEventListener('change', updateCountryPlaceholder);
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      let normalizedPhone;
      if (phoneInput && countrySelect) {
        let val = phoneInput.value.trim().replace(/[\\s\\-\\(\\)\\.]+/g, '');
        const code = countrySelect.value;
        if (code === '+886') {
          if (val.startsWith('+8860')) val = '+886' + val.slice(5);
          else if (val.startsWith('0')) val = '+886' + val.slice(1);
          else if (!val.startsWith('+')) val = '+886' + val;
        } else if (code === '+60') {
          if (val.startsWith('+600')) val = '+60' + val.slice(4);
          else if (val.startsWith('0')) val = '+60' + val.slice(1);
          else if (!val.startsWith('+')) val = '+60' + val;
        } else if (code === '+852') {
          if (!val.startsWith('+')) val = '+852' + val;
        } else if (code === '+65') {
          if (!val.startsWith('+')) val = '+65' + val;
        } else if (!val.startsWith('+')) {
          val = ${channel.platform === 'whatsapp' ? "(code==='other' ? '+'+document.getElementById('applicationCustomCode').value.replace(/^\\+/, '') : '+')" : "'+'"} + val;
        }
        ${channel.platform === 'whatsapp' ? 'normalizedPhone = val;' : 'phoneInput.value = val;'}
      }
      const button = form.querySelector('button');
      button.disabled = true;
      status.textContent = ui.sending;
      const data = Object.fromEntries(new FormData(form));
      if(normalizedPhone) data.phone=normalizedPhone;
      try {
        ${channel.platform === 'line' ? 'await lineReady;' : ''}
        const response = await fetch('/${channel.platform}/onboarding/apply', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token, ${channel.platform === 'line' ? 'idToken,' : ''} ...data, telegramReviewNoticeVersion: ${JSON.stringify(telegramReviewNoticeVersion)} ${channel.platform === 'whatsapp' ? `,locale: applicationLocale, notificationConsent: data.notificationConsent === 'on'` : ''} })
        });
        if (!response.ok) {
          ${
            channel.platform === 'line'
              ? `
          if ([401,403,409].includes(response.status)) document.getElementById('line-chat').hidden=false;
          if (response.status === 409) {
            const conflict = await response.json();
            if (conflict.error === 'line_invite_continuation_required') {
              form.hidden = true;
              status.textContent = '正在接續有效邀請，請在邀請頁確認本人資料後直接核准。';
              location.replace(${JSON.stringify('https://liff.line.me/' + encodeURIComponent(channel.liffId) + '/invite')} + (/^[A-Za-z0-9_-]{43}$/.test(conflict.resumeToken || '') ? '#' + conflict.resumeToken : ''));
              return;
            }
          }
          `
              : `
          if (response.status === 409) {
            const conflict = await response.json();
            if (conflict.error === 'channel_invite_continuation_required') {
              form.hidden = true;
              status.textContent = ${JSON.stringify(Object.fromEntries((['zh_TW', 'zh_CN', 'en'] as const).map((lang) => [lang, channelInviteTexts(lang).continueRequired])))}[${channel.platform === 'whatsapp' ? 'applicationLocale' : JSON.stringify(locale)}];
              return;
            }
          }
          `
          }
          throw new Error(response.status === 409 ? ui.applicationConflict : ui.applicationFailed);
        }
        const result = await response.json().catch(() => ({}));
        form.hidden = true;
        status.textContent = result && result.status === 'approved' ? ui.applicationApproved : ui.applicationSent;
        ${channel.platform === 'line' ? "document.getElementById(result?.status==='approved'?'line-next':'line-chat').hidden=false;" : ''}
      } catch (error) { status.textContent = error.message; button.disabled = false; }
    });
  </script>
</body>
</html>`;
};
