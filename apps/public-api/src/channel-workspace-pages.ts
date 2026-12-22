import { entryPanel, entryScript } from './line-onboarding-cards.js';
import { lineUiText } from './line-ui-localization.js';
import { linePracticeReceiptClient } from './line-practice-receipt-client.js';
import { journalTexts } from './journal-locale.js';
import { uiText, uiDictionary } from './ui-localization.js';
import { whatsappBrowserBootstrap, whatsappLoginMarkup } from './whatsapp-browser-bootstrap.js';
import { addWhatsAppCheckinCompletion } from './whatsapp-checkin-completion.js';
import type { LearnerLocale } from './learner-locale.js';
import { telegramWorkspaceTexts } from './telegram-workspace-locale.js';
import { lineLoginScript } from './application-page.js';
import {
  renderTelegramWorkspacePage,
  telegramWorkspaceBootstrap,
  type TelegramWorkspacePage
} from './telegram-workspace-pages.js';
import { renderLearnerJournalPage } from './learner-journal-pages.js';
export type WorkspaceChannel = { platform: 'line'; liffId: string } | { platform: 'whatsapp' };
export type ChannelWorkspacePage = TelegramWorkspacePage | 'journal';
export const channelWorkspacePaths = {
  checkin: '/checkin',
  leaderboard: '/leaderboard',
  methods: '/method-analysis',
  achievements: '/achievements',
  history: '/achievements',
  journal: '/journal'
} as const;
export const renderChannelWorkspacePage = (
  channel: WorkspaceChannel,
  page: ChannelWorkspacePage,
  locale: LearnerLocale = 'zh_TW'
) => {
  const lang = locale;
  let html = (
    page === 'journal'
      ? renderLearnerJournalPage(lang, {
          lineStream: channel.platform === 'line',
          communityNotes: true
        })
      : renderTelegramWorkspacePage(page, lang, { communityNotes: true })
  )
    .replace(telegramWorkspaceBootstrap, 'CHANNEL_AUTH_BOOTSTRAP')
    .replaceAll('/telegram/', '/' + channel.platform + '/');
  if (channel.platform === 'whatsapp') {
    const authorDisclosure =
      lang === 'en'
        ? 'Shared reflections may show your WhatsApp profile name; if unavailable, a sharing nickname or learner alias is used.'
        : lang === 'zh_CN'
          ? '分享心得时可能显示你的 WhatsApp 个人资料名称；无法取得时使用分享昵称或学员代称。'
          : '分享心得時可能顯示你的 WhatsApp 個人檔案名稱；無法取得時使用分享暱稱或學員代稱。';
    html = html
      .replace(
        '<p id="community-note-disclosure"',
        '<p class="hint">' + authorDisclosure + '</p><p id="community-note-disclosure"'
      )
      .replace(
        '<p id="mine-help"',
        '<p class="muted" id="whatsapp-author-disclosure">' +
          authorDisclosure +
          '</p><p id="mine-help"'
      );
  }
  html = html
    .replace('<script src="https://telegram.org/js/telegram-web-app.js"></script>', '')
    .replaceAll('window.Telegram?.WebApp', 'undefined')
    .replaceAll('window.Telegram.WebApp', 'undefined');
  if (page === 'achievements') {
    const calendar =
      "const renderChannelCalendar=data=>{const root=$('channel-calendar');root.replaceChildren();const parts=data.month.split('-').map(Number),year=parts[0],month=parts[1]-1,first=(new Date(Date.UTC(year,month,1)).getUTCDay()+6)%7,days=new Date(Date.UTC(year,month+1,0)).getUTCDate();for(const label of (locale==='en'?['Mon','Tue','Wed','Thu','Fri','Sat','Sun']:['一','二','三','四','五','六','日']))root.append(node('span',label,'cal-week'));for(let i=0;i<first;i++)root.append(node('span',''));for(let day=1;day<=days;day++){const date=data.month+'-'+String(day).padStart(2,'0'),entry=data.entries.find(e=>e.date===date),button=node('button',String(day)+(entry?' ✓':''),'cal-day'+(entry?' saved':''));button.type='button';button.setAttribute('aria-label',date+(entry?' '+t.earned:''));button.disabled=!entry;button.onclick=()=>{const target=Array.from($('historyEntries').children).find(e=>e.dataset.date===date);target?.scrollIntoView({behavior:'smooth',block:'start'});};root.append(button);}};\n";
    html = html
      .replace(
        '<div id="historyEntries"></div>',
        '<div id="channel-calendar" class="channel-calendar"></div><div id="historyEntries"></div>'
      )
      .replace(
        '</style>',
        ' .channel-calendar{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;margin:16px 0}.cal-week{text-align:center;font-size:12px}.cal-day{padding:6px 2px;min-width:0;white-space:normal;font-size:13px;background:#edf3ee;color:#203027}.cal-day.saved{background:#285c3b;color:white}</style>'
      )
      .replace('const loadMonthly = async () => {', calendar + 'const loadMonthly = async () => {')
      .replace(
        "entries($('historyEntries'),data.entries);",
        "entries($('historyEntries'),data.entries);renderChannelCalendar(data);"
      )
      .replace(
        "const card=node('article',undefined,'entry');card.append",
        "const card=node('article',undefined,'entry');card.dataset.date=entry.date;card.append"
      );
  }
  if (channel.platform === 'line') {
    const marker =
      page === 'journal' ? '<script>const journalLocale=' : '<script>const workspacePage=';
    if (!html.includes(marker) || !html.includes('CHANNEL_AUTH_BOOTSTRAP'))
      throw new Error('Workspace template changed');
    html = html
      .replace(
        marker,
        '<script src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>' + marker
      )
      .replace(
        'CHANNEL_AUTH_BOOTSTRAP',
        lineLoginScript(channel.liffId, lang) +
          "\nconst workspaceCredential='';const workspaceAuthorization=async()=>workspaceCredential;\n"
      );
    html = html
      .replace("history.replaceState(null, '', location.pathname + location.search);", '')
      .replace("history.replaceState(null,'',location.pathname+location.search);", '')
      .replace(
        'const validToken = /^[A-Za-z0-9_-]{43}$/.test(token)||!!undefined?.initData;',
        'const validToken = true;'
      )
      .replace('if(!/^[A-Za-z0-9_-]{43}$/.test(token)&&!undefined?.initData)', 'if(false)');
    html = html
      .replace(
        'const response=await fetch(path,',
        'await lineReady;const response=await fetch(path,'
      )
      .replace('const r=await fetch(path,', 'await lineReady;const r=await fetch(path,')
      .replaceAll(
        'JSON.stringify({token,locale,...values})',
        'JSON.stringify({idToken,locale,...values})'
      );
    if (page !== 'journal') {
      const previousClose =
        "const closeMiniapp=()=>{const app=undefined;if(!app?.initData||typeof app.close!=='function')return false;leaving=true;syncClosing();try{app.close();return true;}catch{leaving=false;syncClosing();return false;}};";
      const previousButton =
        "if($('return-chat')){$('return-chat').hidden=!undefined?.initData;$('return-chat').onclick=()=>{if(mayLeave())closeMiniapp();};}";
      if (!html.includes(previousClose) || !html.includes(previousButton))
        throw new Error('Workspace closing template changed');
      html = html
        .replace(previousClose, linePracticeReceiptClient(lang))
        .replace(
          previousButton,
          "if($('return-chat')){const button=$('return-chat');button.hidden=true;lineReady.then(()=>{button.hidden=!canCloseLine();}).catch(()=>{button.hidden=true;});button.onclick=()=>{if(!lineDeliveryBusy&&mayLeave())closeMiniapp();};}"
        );
      if (page === 'checkin') {
        // Only the initial profile failure can replace the editor. Never redirect
        // a learner in the middle of a save or with a draft already on screen.
        const reloadCatch =
          '}catch(error){if(profile&&statusBefore===t.saved)status(t.savedRefresh,true);else showError(error);}';
        const reloadStart = "const sequence=++loadSequence,statusBefore=$('status').textContent;";
        if (!html.includes(reloadCatch) || !html.includes(reloadStart))
          throw Error('LINE entry template changed');
        html = html
          .replace('<main>', '<main>' + entryPanel)
          .replace(
            '</style>',
            'main:has(#line-entry:not([hidden])) > :not(#line-entry):not(#reload):not(#return-chat){display:none!important}</style>'
          )
          .replace(
            'const workspaceCredential=',
            () => entryScript(lang, channel.liffId) + '\nconst workspaceCredential='
          )
          .replace(
            reloadStart,
            reloadStart + "if(!profile&&$('line-entry'))$('line-entry').hidden=true;"
          )
          .replace(
            reloadCatch,
            `}catch(error){
            if(!profile&&sequence===loadSequence&&(error.status===401||error.status===403&&!linePrimaryRedirect||!idToken&&!linePrimaryRedirect)){
              await lineEntry(false,error.status===401||!idToken);
              status('');
            }else if(profile&&statusBefore===t.saved)status(t.savedRefresh,true);else showError(error);
          }`
          );
        const savePayload = 'requestId:draft.requestId,date:selectedDate,';
        const saveGuard = 'if(!draft.methods.length){status(t.choose,true);return;}';
        const saveReturn = 'return body;';
        const apiError = 'error.status=response.status; throw error;';
        const apiStart = 'const api = async (path, values={}) => {';
        const transportStart = 'const response=await fetch(path,';
        const responseBody = 'const body=await response.json();';
        const oldShowError =
          'const showError = error => status(error.status===401||error.status===403?t.expired:error.status===409?t.conflict:t.failed,true);';
        const uncertain = JSON.stringify(
          lang === 'en'
            ? 'Check-in result not confirmed. Check history or retry the same action; do not create another check-in.'
            : uiText(lang, '打卡結果尚未確認，請查看紀錄或重試原操作，不要另外重複新增打卡。')
        );
        if (
          ![saveReturn, apiError, oldShowError, apiStart, transportStart, responseBody].every(
            (value) => html.includes(value)
          )
        )
          throw new Error('LINE response template changed');
        html = html
          .replace(
            apiStart,
            "const lineRequestFailure=(cause,phase,response)=>{const error=new Error('line_save_unconfirmed');if(response?.status>=400&&response.status<500){error.status=response.status;return error;}error.lineOutcomeUnconfirmed=true;error.lineFailure=response?.status>=500?'SAVE_SERVER':cause?.name==='TimeoutError'?'SAVE_TIMEOUT':phase==='network'||cause?.name==='AbortError'||cause?.name==='TypeError'?'SAVE_NETWORK':'SAVE_RESPONSE';return error;};\n" +
              apiStart
          )
          .replace(transportStart, 'let response;try{response=await fetch(path,')
          .replace(
            responseBody,
            "}catch(cause){if(path==='/line/workspace/save')throw lineRequestFailure(cause,'network');throw cause;}let body;try{body=await response.json();}catch(cause){if(path==='/line/workspace/save')throw lineRequestFailure(cause,'response',response);throw cause;}"
          )
          .replace(
            saveReturn,
            "if(path==='/line/workspace/save'&&!lineSaveResponseValid(body))throw lineRequestFailure(null,'response',response);" +
              saveReturn
          )
          .replace(
            apiError,
            "error.status=response.status;if(path==='/line/workspace/save'&&response.status>=500)throw lineRequestFailure(null,'response',response);throw error;"
          )
          .replace(
            oldShowError,
            `const showError = error => status(error.lineOutcomeUnconfirmed?${uncertain}+' ['+(['SAVE_TIMEOUT','SAVE_NETWORK','SAVE_RESPONSE','SAVE_SERVER'].includes(error.lineFailure)?error.lineFailure:'SAVE_UNCONFIRMED')+']':error.status===401||error.status===403?t.expired:error.status===409?t.conflict:t.failed,true);`
          );
        if (!html.includes(savePayload) || !html.includes(saveGuard))
          throw new Error('LINE save template changed');
        html = html
          .replace(savePayload, "lineReceiptMode:'liff-summary-v1'," + savePayload)
          .replace(
            saveGuard,
            'if(lineSavedDates.has(selectedDate)&&signature(draft)===baselines.get(selectedDate))return;' +
              saveGuard
          );
        const profileRefresh =
          "try{const data=await api('/line/workspace/profile');profile=data;metrics(data);zones(data);const savedDate=selectedDate;";
        if (!html.includes(profileRefresh))
          throw new Error('LINE profile refresh template changed');
        html = html.replace(
          profileRefresh,
          "try{const data=await api('/line/workspace/profile'),lineZoneValue=$('zone').value,lineZoneDirty=profile&&lineZoneValue!==profile.timezone;profile=data;metrics(data);zones(data);if(lineZoneDirty)$('zone').value=lineZoneValue;const savedDate=selectedDate;"
        );
        const previousSubmitClose =
          'writing=false;setBusy(false);if(!preserved&&!dirty()&&closeMiniapp())return;';
        if (!html.includes(previousSubmitClose))
          throw new Error('Workspace submit close template changed');
        html = html.replace(
          previousSubmitClose,
          'const lineDelivered=await sendLineSavedReceipt(result);writing=false;setBusy(false);if(!lineDelivered)return;if(!preserved&&!dirty()&&closeMiniapp())return;'
        );
      }
    }
    // All three presentation languages are supported; the verified LINE subject remains unchanged.
  }
  if (channel.platform === 'whatsapp' && page !== 'journal') {
    const original = telegramWorkspaceTexts(lang),
      next = {
        ...original,
        saved:
          lang === 'en'
            ? 'Check-in saved on the website. No WhatsApp summary is sent.'
            : '打卡已儲存於網頁，不回傳 WhatsApp 聊天摘要。',
        expired:
          lang === 'en'
            ? 'Login expired or access unavailable. Send checkin in WhatsApp and open a new private link.'
            : '登入已到期或資格／同意無法使用，請回 WhatsApp 輸入 checkin 並開啟新連結。',
        savedRefresh:
          lang === 'en'
            ? 'Saved. Refresh failed; your saved input is retained. Reload before another correction.'
            : '已儲存，但重新整理失敗；已儲存的輸入保留，請重新載入後再修改。'
      };
    html = html.replace(
      'workspaceText=' + JSON.stringify(original),
      'workspaceText=' + JSON.stringify(uiDictionary(lang, next))
    );
  }
  if (channel.platform === 'whatsapp') {
    html = html
      .replace('</style>', '#wa-bookmark{overflow-wrap:anywhere}</style>')
      .replace('<main>', '<main>' + whatsappLoginMarkup(lang))
      .replace('CHANNEL_AUTH_BOOTSTRAP', whatsappBrowserBootstrap(lang));
    html = html
      .replace(
        'const validToken = /^[A-Za-z0-9_-]{43}$/.test(token)||!!undefined?.initData;',
        'const validToken = true;'
      )
      .replace('if(!/^[A-Za-z0-9_-]{43}$/.test(token)&&!undefined?.initData)', 'if(false)')
      .replaceAll('JSON.stringify({token,locale,...values})', 'JSON.stringify({locale,...values})')
      .replaceAll(
        "headers:{'content-type':'application/json'}",
        "credentials:'same-origin',headers:{'content-type':'application/json','x-whatsapp-csrf-token':whatsappCsrf()}"
      )
      .replace(
        'const body=await response.json();',
        'const body=await response.json();if(response.status===401)whatsappAuthExpired();'
      )
      .replace(
        "if(!r.ok){const e=new Error('journal');",
        "if(r.status===401)whatsappAuthExpired();if(!r.ok){const e=new Error('journal');"
      );
    if (page === 'journal')
      html = html.replace(
        'const mayLeave=()=>!busy&&(!dirty()||confirm(t.discard));',
        'const mayLeave=()=>!busy&&(!dirty()||confirm(t.discard));window.whatsappMayLeave=()=>{if(!mayLeave())return false;leaving=true;closing();return true;};window.whatsappLeaveCancelled=()=>{leaving=false;closing();};'
      );
    else
      html = html.replace(
        'const mayLeave = (includeZone=true) => !busy && (!dirty(includeZone)||window.confirm(t.discard));',
        'const mayLeave = (includeZone=true) => !busy && (!dirty(includeZone)||window.confirm(t.discard));window.whatsappMayLeave=()=>{if(!mayLeave())return false;leaving=true;syncClosing();return true;};window.whatsappLeaveCancelled=()=>{leaving=false;syncClosing();};'
      );
  }
  if (channel.platform === 'whatsapp' && page === 'checkin')
    html = addWhatsAppCheckinCompletion(html, lang);
  if (channel.platform === 'line' && page === 'journal') {
    // Move only the introductory paragraph. Never move consent, eligibility or save status.
    const introPattern = /(<section id="line-feed">)(<p class="line-feed-notice">[^<]+<\/p>)/;
    const intro = html.match(introPattern);
    if (!intro) throw new Error('LINE introduction template changed');
    const label = lang === 'en' ? 'Notes' : lineUiText(lang, '備註');
    html = html
      .replace(intro[0], () => intro[1]!)
      .replace(
        '<footer>',
        () =>
          '<aside class="line-menu-notes"><strong>' +
          label +
          '</strong>' +
          intro[2] +
          '</aside><footer>'
      )
      .replace(
        '</style>',
        '.line-menu-notes{margin:24px 0 12px;border-top:1px solid #d1d5db;padding-top:12px;color:#4b5563;font-size:14px;line-height:1.6}.line-menu-notes p{margin:4px 0}main:has(#line-feed[hidden]) .line-menu-notes{display:none}</style>'
      );
  }
  // The cross-author disclosure names both providers, not just the current reader channel.
  const authorNotice = journalTexts(lang).authorNameNotice;
  return html
    .replaceAll(JSON.stringify(authorNotice), JSON.stringify('AUTHOR_NOTICE_JSON_SLOT'))
    .replaceAll(authorNotice, 'AUTHOR_NOTICE_HTML_SLOT')
    .replaceAll('Telegram', channel.platform === 'line' ? 'LINE' : 'WhatsApp')
    .replaceAll(JSON.stringify('AUTHOR_NOTICE_JSON_SLOT'), JSON.stringify(authorNotice))
    .replaceAll('AUTHOR_NOTICE_HTML_SLOT', authorNotice);
};
