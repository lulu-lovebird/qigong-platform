import { uiTemplate, uiText, htmlLocale, languageOptions } from './ui-localization.js';
import { adminLayoutStyles } from './admin-layout-styles.js';
import { adminBrandColors, adminBrandStyles, renderAdminLogo } from './admin-branding.js';
import {
  adminLocaleCookie,
  adminLocaleQuery,
  adminLocaleScript,
  adminTexts,
  type AdminLocale,
  type AdminTextKey
} from './admin-locale.js';
export type AdminPage =
  | 'overview'
  | 'leaderboard'
  | 'achievements'
  | 'methods'
  | 'review'
  | 'access'
  | 'journal'
  | 'tags'
  | 'learners'
  | 'learnerRoster'
  | 'shared'
  | 'privacy'
  | 'invites'
  | 'channelInvites'
  | 'venuePeople'
  | 'notifications'
  | 'achievementManagement'
  | 'fieldSchedule'
  | 'attendance'
  | 'venueWeekendAttendance'
  | 'venueLearnerAttendance'
  | 'guidance'
  | 'mcpOperations';

const nfcNavLabels: Record<AdminLocale, Record<string, string>> = {
  zh_TW: {
    navFieldSchedule: '團練場出席管理 · 場地設定',
    navAttendance: '團練場出席管理 · 出席報表',
    navVenueWeekendAttendance: '團練場出席管理 · 週末出席報表',
    navVenueLearnerAttendance: '團練場出席管理 · 學員出席歷程',
    fieldSchedule: '團練場出席管理',
    attendance: '團練場出席管理',
    venueWeekendAttendance: '團練場出席管理 · 週末出席報表',
    venueLearnerAttendance: '團練場出席管理 · 學員出席歷程',
    navGuidance: '練功指引管理',
    guidance: '練功指引管理',
    navMcpOperations: 'MCP 操作核准',
    mcpOperations: 'MCP 操作核准'
  },
  zh_CN: {
    navFieldSchedule: '团练场出席管理 · 场地设置',
    navAttendance: '团练场出席管理 · 出席报表',
    navVenueWeekendAttendance: '团练场出席管理 · 周末出席报表',
    navVenueLearnerAttendance: '团练场出席管理 · 学员出席历程',
    fieldSchedule: '团练场出席管理',
    attendance: '团练场出席管理',
    venueWeekendAttendance: '团练场出席管理 · 周末出席报表',
    venueLearnerAttendance: '团练场出席管理 · 学员出席历程',
    navGuidance: '练功指引管理',
    guidance: '练功指引管理',
    navMcpOperations: 'MCP 操作核准',
    mcpOperations: 'MCP 操作核准'
  },
  en: {
    navFieldSchedule: 'Group Practice Attendance · Venues',
    navAttendance: 'Group Practice Attendance · Reports',
    navVenueWeekendAttendance: 'Group Practice Attendance · Weekend Reports',
    navVenueLearnerAttendance: 'Group Practice Attendance · Learner History',
    fieldSchedule: 'Group Practice Attendance',
    attendance: 'Group Practice Attendance · Reports',
    venueWeekendAttendance: 'Group Practice Attendance · Weekend Reports',
    venueLearnerAttendance: 'Group Practice Attendance · Learner History',
    navGuidance: 'Practice Guides',
    guidance: 'Practice Guidance Management',
    navMcpOperations: 'MCP Operation Approvals',
    mcpOperations: 'MCP Operation Approvals'
  }
};

const navigation: ReadonlyArray<{ page: AdminPage; path: string; label: AdminTextKey }> = [
  { page: 'overview', path: '/admin/', label: 'navOverview' },
  { page: 'leaderboard', path: '/admin/leaderboard', label: 'navLeaderboard' },
  { page: 'achievements', path: '/admin/achievements', label: 'navAchievements' },
  { page: 'methods', path: '/admin/method-analysis', label: 'navMethods' },
  { page: 'review', path: '/admin/applications', label: 'navReview' },
  { page: 'access', path: '/admin/administrators', label: 'navAccess' },
  { page: 'journal', path: '/admin/journal', label: 'navJournal' },
  { page: 'tags', path: '/admin/practice-feeling-tags', label: 'navTags' },
  { page: 'learners', path: '/admin/learners', label: 'navLearners' },
  { page: 'learnerRoster', path: '/admin/learner-roster', label: 'navLearnerRoster' },
  { page: 'shared', path: '/admin/shared-journal', label: 'navShared' },
  { page: 'privacy', path: '/admin/privacy-policy', label: 'navPrivacy' },
  { page: 'invites', path: '/admin/line-invites', label: 'navInvites' },
  { page: 'notifications', path: '/admin/notifications', label: 'navNotifications' },
  {
    page: 'achievementManagement',
    path: '/admin/achievement-management',
    label: 'navAchievementManagement'
  },
  {
    page: 'attendance',
    path: '/admin/attendance',
    label: 'navAttendance' as AdminTextKey
  },
  {
    page: 'venueWeekendAttendance',
    path: '/admin/venue-weekend-attendance',
    label: 'navVenueWeekendAttendance' as AdminTextKey
  },
  {
    page: 'venueLearnerAttendance',
    path: '/admin/venue-learner-attendance',
    label: 'navVenueLearnerAttendance' as AdminTextKey
  },
  {
    page: 'fieldSchedule',
    path: '/admin/fields',
    label: 'navFieldSchedule' as AdminTextKey
  },
  {
    page: 'guidance',
    path: '/admin/practice-guidance',
    label: 'navGuidance' as AdminTextKey
  },
  {
    page: 'mcpOperations',
    path: '/admin/mcp-operations',
    label: 'navMcpOperations' as AdminTextKey
  }
];

const navigationGroups: ReadonlyArray<{
  id: string;
  label: AdminTextKey;
  pages: readonly AdminPage[];
}> = [
  {
    id: 'reports',
    label: 'navGroupReports',
    pages: ['overview', 'leaderboard', 'achievements', 'methods', 'attendance']
  },
  {
    id: 'learners',
    label: 'navGroupLearners',
    pages: ['review', 'learners', 'learnerRoster', 'invites', 'guidance']
  },
  { id: 'journal', label: 'navGroupJournal', pages: ['journal', 'shared', 'tags'] },
  {
    id: 'settings',
    label: 'navGroupSettings',
    pages: [
      'access',
      'privacy',
      'notifications',
      'achievementManagement',
      'fieldSchedule',
      'mcpOperations'
    ]
  }
];
const deferredNavigation = (page: AdminPage) =>
  [
    'journal',
    'tags',
    'learners',
    'learnerRoster',
    'shared',
    'privacy',
    'invites',
    'achievements',
    'achievementManagement',
    'fieldSchedule',
    'attendance',
    'venueWeekendAttendance',
    'venueLearnerAttendance'
  ].includes(page);
// All shell inputs come from source-controlled page definitions, never user data.
export const renderAdminShell = (
  page: AdminPage,
  content: string,
  script: string,
  locale: AdminLocale = 'zh_TW',
  canManageAdmins = false,
  canManageFields = false
) => {
  const text = adminTexts(locale);
  const resolveText = (key: string) =>
    (text as Record<string, string>)[key] ?? nfcNavLabels[locale]?.[key] ?? key;
  const pageLabel =
    page === 'channelInvites'
      ? locale === 'en'
        ? 'Telegram / WhatsApp invitations'
        : uiText(locale, 'Telegram／WhatsApp邀請')
      : page === 'venuePeople'
        ? locale === 'en'
          ? 'Group Practice Attendance · Participants / CSV'
          : locale === 'zh_CN'
            ? '团练场出席管理 · 人员／CSV'
            : '團練場出席管理 · 人員／CSV'
        : resolveText(page);
  const languageSwitcher = uiTemplate(
    locale
  )`<div class="languages"><select id="admin-language" aria-label="${text.language}">${languageOptions(locale)}</select></div>`;
  const suiteLabels =
    locale === 'en'
      ? ['GP Attendance', 'Venues', 'Weekend Attendance', 'Attendance History', 'Personnel / CSV']
      : locale === 'zh_CN'
        ? ['团练场出席管理', '场地设置', '周末出席报表', '学员出席历程', '人员／CSV']
        : ['團練場出席管理', '場地設定', '週末出席報表', '學員出席歷程', '人員／CSV'];
  const suiteNavigation = `<details class="nav-group" name="admin-navigation-groups" data-nav-group="venue-suite" aria-labelledby="nav-group-venue-suite" hidden><summary class="nav-group-title" id="nav-group-venue-suite">${suiteLabels[0]}</summary><div class="nav-group-links"><a href="/admin/venue-management${adminLocaleQuery(locale)}" class="journal-nav" data-venue-suite-nav="management" hidden>${suiteLabels[1]}</a><a href="/admin/venue-weekend-attendance${adminLocaleQuery(locale)}" class="journal-nav" data-venue-suite-nav="people" hidden>${suiteLabels[2]}</a><a href="/admin/venue-learner-attendance${adminLocaleQuery(locale)}" class="journal-nav" data-venue-suite-nav="people" hidden>${suiteLabels[3]}</a><a href="/admin/venue-people" class="journal-nav" data-venue-suite-nav="people" hidden>${suiteLabels[4]}</a></div></details>`;
  const navigationMarkup = navigationGroups
    .map((group) => {
      const items = group.pages
        .flatMap((p) => navigation.filter((item) => item.page === p))
        .filter(
          (item) =>
            ((item.page !== 'access' && item.page !== 'mcpOperations') || canManageAdmins) &&
            ((item.page !== 'fieldSchedule' && item.page !== 'attendance') ||
              canManageFields ||
              page === 'fieldSchedule' ||
              page === 'attendance')
        );
      if (!items.length) return '';
      const visible = items.some((item) => !deferredNavigation(item.page));
      return `<details class="nav-group" name="admin-navigation-groups" data-nav-group="${group.id}"${group.pages.includes(page) ? ' data-current-group="true"' : ''} aria-labelledby="nav-group-${group.id}"${visible ? '' : ' hidden'}><summary class="nav-group-title" id="nav-group-${group.id}">${text[group.label]}</summary><div class="nav-group-links">${items.map((item) => `<a href="${item.path + adminLocaleQuery(locale)}"${item.page === 'achievementManagement' ? ' class="journal-nav" data-achievement-management-nav hidden' : item.page === 'achievements' ? ' class="journal-nav" data-achievements-nav hidden' : item.page === 'invites' ? ' class="journal-nav" data-line-invites-nav hidden' : item.page === 'fieldSchedule' ? ' class="journal-nav" data-fields-nav hidden' : item.page === 'attendance' ? ' class="journal-nav" data-attendance-nav hidden' : ['journal', 'tags', 'learners', 'learnerRoster', 'shared', 'privacy'].includes(item.page) ? ` class="journal-nav" data-journal-nav="${item.page}" hidden` : ''}${item.page === page ? ' aria-current="page"' : ''}>${resolveText(item.label)}</a>${item.page === 'invites' ? '<a href="/admin/channel-invites' + adminLocaleQuery(locale) + '" class="journal-nav" data-channel-invites-nav hidden>' + (locale === 'en' ? 'Telegram / WhatsApp invitations' : uiText(locale, 'Telegram／WhatsApp邀請')) + '</a>' : ''}`).join('')}</div></details>`;
    })
    .join('');
  return `<!doctype html>
<html lang="${htmlLocale(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${pageLabel}｜${text.siteTitle}</title>
<style>
${adminBrandStyles}
${adminLayoutStyles}
</style></head><body><a class="skip" href="#main">${text.skip}</a><div class="shell"><aside class="sidebar"><div class="brand"><div class="brand-title">${renderAdminLogo(locale)}<span class="brand-title-text">${text.brand}</span></div><small>${text.brandSubtitle}</small></div><details id="admin-nav-disclosure" class="nav-disclosure" open><summary>${text.navigation}<span>${pageLabel}</span></summary><nav id="admin-navigation" aria-label="${text.navigation}">${navigationMarkup}${suiteNavigation}</nav></details>${languageSwitcher}<button id="logout" type="button">${text.logout}</button></aside>
<div class="workspace"><header><div><h1>${pageLabel}</h1><span class="muted">${text.scope}</span></div></header><div id="main">${content}</div><footer>Developed with ❤️ by Bean, Bird &amp; Badminton Tech Consulting</footer></div></div>
<script>
(() => {
  ${adminLocaleScript(locale)}
  const language=document.getElementById('admin-language');
  language.value=locale;
  const navigationGroups=()=>typeof document.querySelectorAll==='function'?Array.from(document.querySelectorAll('[data-nav-group]')):[];
  const disclosure=document.getElementById('admin-nav-disclosure');
  const mobile=typeof matchMedia==='function'?matchMedia('(max-width:760px)'):null;
  const isCurrentLink=link=>{const currentUrl=new URL(location.href);return new URL(link.href,currentUrl).pathname===currentUrl.pathname;};
  let restoreCurrent=true;
  let mobileDisclosureTouched=false;
  disclosure?.querySelector?.('summary')?.addEventListener('click',()=>{mobileDisclosureTouched=true;});
  if(disclosure&&mobile){const adaptNavigation=()=>{disclosure.open=!mobile.matches;};adaptNavigation();mobile.addEventListener?.('change',adaptNavigation);}
  const refreshNavigationGroups=()=>{
    for(const group of navigationGroups()){
      const links=Array.from(group.querySelectorAll('a'));
      const current=links.find(link=>!link.hidden&&isCurrentLink(link));
      for(const link of links){if(link===current)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');}
      if(current)group.setAttribute('data-current-group','true');else group.removeAttribute('data-current-group');
      group.hidden=!links.some(link=>!link.hidden);
      if(group.hidden)group.open=false;
      if(current&&restoreCurrent){
        restoreCurrent=false;
        group.open=true;
        if(disclosure&&mobile?.matches&&!mobileDisclosureTouched)disclosure.open=true;
      }
    }
  };
  for(const group of navigationGroups())group.addEventListener('toggle',()=>{if(group.hidden){group.open=false;return;}if(!group.open)return;restoreCurrent=false;for(const other of navigationGroups())if(other!==group)other.open=false;});
  refreshNavigationGroups();
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-journal-nav]').length)fetch('/admin/api/journal/capabilities?lang='+locale,{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-journal-nav]'))a.hidden=!(c&&c[({journal:'canReadJournal',tags:'canManageTags',learners:'canManageLearners',learnerRoster:'canImportRoster',shared:'canReadShared',privacy:'canPublishPrivacy'})[a.dataset.journalNav]]===true);refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-line-invites-nav]').length)fetch('/admin/api/line-invites/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-line-invites-nav]'))a.hidden=c?.canManage!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-channel-invites-nav]').length)fetch('/admin/api/channel-invites/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-channel-invites-nav]'))a.hidden=c?.canManage!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-achievements-nav]').length)fetch('/admin/api/achievements/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-achievements-nav]'))a.hidden=c?.canReadAchievements!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-achievement-management-nav]').length)fetch('/admin/api/achievement-management/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-achievement-management-nav]'))a.hidden=c?.canManage!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-fields-nav]').length)fetch('/admin/api/fields/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-fields-nav]'))a.hidden=c?.canManage!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-attendance-nav]').length)fetch('/admin/api/attendance/capabilities',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-attendance-nav]'))a.hidden=c?.canRead!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  if(typeof document.querySelectorAll==='function'&&document.querySelectorAll('[data-venue-suite-nav]').length)fetch('/admin/api/venue-suite',{credentials:'same-origin',cache:'no-store'}).then(r=>r.ok?r.json():null).then(c=>{for(const a of document.querySelectorAll('[data-venue-suite-nav]'))a.hidden=c?.[a.dataset.venueSuiteNav]!==true;refreshNavigationGroups();}).catch(refreshNavigationGroups);
  const mayLeave=()=>typeof window==='undefined'||!window.qigongJournalMayLeave||window.qigongJournalMayLeave();
  language.addEventListener('change',() => {
    const next=language.value;
    if(next!=='en' && next!=='zh_TW' && next!=='zh_CN') {language.value=locale;return;}
    if(next === locale) return;
    if(${JSON.stringify(page === 'review' || page === 'access')} && !confirm(t.${page === 'access' ? 'accessSwitchConfirm' : 'reviewSwitchConfirm'})) {language.value=locale;return;}
    if(!mayLeave()){language.value=locale;return;}
    const url=new URL(location.href); url.searchParams.set('lang',next);
    document.cookie='${adminLocaleCookie}='+next+'; Path=/; Max-Age=31536000; Secure; SameSite=Lax';
    location.assign(url.pathname+url.search+url.hash);
  });
  document.getElementById('admin-navigation')?.addEventListener('click',event=>{if(event.target.closest('a')&&!mayLeave())event.preventDefault();});
  document.getElementById('logout').addEventListener('click',async () => {
    if(!mayLeave())return;
    const csrf = document.cookie.split('; ').find(part => part.startsWith('__Host-qigong-admin-csrf='))?.split('=')[1] || '';
    try {
      const response = await fetch('/admin/auth/logout',{ method:'POST',credentials:'same-origin',headers:{'x-csrf-token':csrf} });
      if (response.ok || response.status===401) location.assign('/admin/auth/login');
      else throw new Error(t.logoutFailed);
    } catch { if(typeof window!=='undefined')window.qigongJournalLeaveCancelled?.();const status=document.getElementById('status')||document.getElementById('journal-status');if(status)status.textContent=t.logoutFailed; }
  });
})();
${script}
</script></body></html>`;
};

export const renderAdminDashboard = (
  page: Exclude<AdminPage, 'review' | 'access'>,
  locale: AdminLocale = 'zh_TW',
  canManageAdmins = false
) => {
  const text = adminTexts(locale);
  return renderAdminShell(
    page,
    `
<form id="filters" class="card filters">
<label>${text.period}<select id="period"><option value="week">${text.week}</option><option value="month">${text.month}</option><option value="quarter">${text.quarter}</option><option value="year">${text.year}</option><option value="30d">${text.days30}</option><option value="90d">${text.days90}</option></select></label>
<label>${text.region}<select id="region"><option value="">${text.allRegions}</option></select></label>
<label>${text.platform}<select id="platform"><option value="">${text.allPlatforms}</option><option value="telegram">Telegram</option><option value="line">LINE</option><option value="whatsapp">WhatsApp</option></select></label>
<label>${text.learnerName}<input id="q" maxlength="100" placeholder="${text.searchName}"></label>
${page === 'overview' ? `<label>${text.checkinDate}<input id="date" type="date"></label>` : ''}
${page === 'leaderboard' ? `<label>${text.periodRanking}<select id="top"><option value="10">Top 10</option><option value="20">Top 20</option><option value="30">Top 30</option></select></label>` : ''}
<button type="submit">${text.applyFilters}</button></form>
<p id="status" role="status" aria-live="polite">${text.loading}</p><p id="range" class="muted"></p><main id="report"></main>`,
    `
(() => {
  ${adminLocaleScript(locale)}
  const mode=${JSON.stringify(page)};
  const $=id => document.getElementById(id);
  const params=new URLSearchParams(location.search);
  for (const key of ['period','platform','q','date','top']) if ($(key) && params.has(key)) $(key).value=params.get(key);
  let regionWanted=params.get('region') || '';
  let selectedPerson=params.get('personId');
  let currentPage=1,checkedPage=1,pendingPage=1,historyPage=1,generation=0;
  let mainController=null,appliedQuery=null,appliedDate='';
  const panelControllers={checked:null,pending:null,leaderboard:null,search:null,person:null};
  const panelGens={checked:0,pending:0,leaderboard:0,search:0,person:0};
  const panelErrors=new Map();
  const setStatusOk=()=>{
    if(panelErrors.size){
      $('status').textContent=panelErrors.values().next().value;
      $('status').dataset.error='true';
      return;
    }
    $('status').textContent=t.loaded;
    $('status').dataset.error='false';
  };
  const abortSlot=(holder,key)=>{if(holder[key]){try{holder[key].abort();}catch{}} holder[key]=typeof AbortController==='function'?new AbortController():null;return holder[key]?.signal;};
  const abortMain=()=>{if(mainController){try{mainController.abort();}catch{}} mainController=typeof AbortController==='function'?new AbortController():null;for(const key of Object.keys(panelControllers)){if(panelControllers[key]){try{panelControllers[key].abort();}catch{}} panelControllers[key]=null;}return mainController?.signal;};
  const isAbortError=error=>Boolean(error&&typeof error==='object'&&error.name==='AbortError');
  const abortedError=()=>{const e=new Error('Aborted');e.name='AbortError';return e;};
  const node=(tag,text,cls) => { const el=document.createElement(tag); if(text!==undefined) el.textContent=String(text ?? '—'); if(cls) el.className=cls; return el; };
  const card=title => { const el=node('section',undefined,'card'); el.append(node('h2',title)); return el; };
  const personLink=row => { const a=node('a',row.display_name || t.unnamedLearner); a.href='/admin/method-analysis?lang='+locale+'&personId='+encodeURIComponent(row.id); return a; };
  function table(headers,rows) {
    const wrap=node('div',undefined,'table-wrap'),t=node('table'),head=node('thead'),tr=node('tr'),body=node('tbody');
    for(const title of headers) { const th=node('th',title); th.scope='col'; tr.append(th); } head.append(tr);
    for(const cells of rows) { const row=node('tr'); for(const cell of cells) { const td=node('td'); td.append(typeof cell==='object' && cell!==null ? cell : node('span',cell)); row.append(td); } body.append(row); }
    if(!rows.length) { const row=node('tr'),td=node('td',t.noData); td.colSpan=headers.length; row.append(td); body.append(row); }
    t.append(head,body); wrap.append(t); return wrap;
  }
  function pager(target,data,change) {
    const controls=node('div',undefined,'pager'),previous=node('button',t.previous,'secondary'),next=node('button',t.next,'secondary'); previous.type=next.type='button';
    previous.disabled=data.page<=1; next.disabled=data.page>=data.totalPages;
    previous.addEventListener('click',()=>change(data.page-1)); next.addEventListener('click',()=>change(data.page+1));
    controls.append(previous,node('span',message('pager',{page:data.page,pages:data.totalPages,total:data.total})),next); target.append(controls);
  }
  async function api(view,query,signal,isCurrent) {
    const opts={credentials:'same-origin',cache:'no-store'};
    if(signal) opts.signal=signal;
    const response=await fetch('/admin/api/reports/'+view+'?'+query.toString(),opts).catch(error=>{if(isAbortError(error)) throw error; if(signal?.aborted||(isCurrent&&!isCurrent())) throw abortedError(); throw new Error(t.loadFailed);});
    if(signal?.aborted||(isCurrent&&!isCurrent())) throw abortedError();
    if(response.status===401) { if(!globalThis.__qigongLoginRedirect){globalThis.__qigongLoginRedirect=true;location.assign('/admin/auth/login');} throw new Error(t.loginExpired); }
    if(!response.ok) { const err=new Error(response.status===403 ? t.permissionDenied : response.status===404 ? t.learnerNotFound : response.status===400 ? t.invalidFilter : t.loadFailed); err.status=response.status; throw err; }
    const data=await response.json().catch(error=>{if(isAbortError(error)) throw error; if(signal?.aborted||(isCurrent&&!isCurrent())) throw abortedError(); throw new Error(t.loadFailed);});
    if(signal?.aborted||(isCurrent&&!isCurrent())) throw abortedError();
    return data;
  }
  function query() {
    const value=new URLSearchParams({lang:locale});
    for(const key of ['period','region','platform','q','top']) if($(key)?.value) value.set(key,$(key).value);
    return value;
  }
  const withValues=(query,values) => { const copy=new URLSearchParams(query); for(const [key,value] of Object.entries(values)) if(value) copy.set(key,String(value)); return copy; };
  function failPage(error) {
    ++generation;
    panelErrors.clear();
    abortMain();
    $('report').replaceChildren();
    $('status').textContent=localizedFailure(error,t.loadFailed);
    $('status').dataset.error='true';
  }
  function chart(rows) {
    const ns='http://www.w3.org/2000/svg'; const svg=document.createElementNS(ns,'svg'); svg.setAttribute('viewBox','0 0 900 210'); svg.setAttribute('class','chart'); svg.setAttribute('role','img'); svg.setAttribute('aria-label',t.trendAccessible);
    const actualMax=Math.max(0,...rows.map(row=>row.count)),max=Math.max(1,actualMax),width=880/Math.max(1,rows.length);
    rows.forEach((row,index)=>{ const rect=document.createElementNS(ns,'rect'),title=document.createElementNS(ns,'title'); rect.setAttribute('x',String(10+index*width)); rect.setAttribute('y',String(185-row.count/max*165)); rect.setAttribute('width',String(Math.max(1,width-2))); rect.setAttribute('height',String(row.count/max*165)); rect.setAttribute('fill','${adminBrandColors.secondary}'); title.textContent=message('chartPoint',{date:row.date,count:row.count}); rect.append(title); svg.append(rect); });
    const label=document.createElementNS(ns,'text'); label.setAttribute('x','10'); label.setAttribute('y','205'); label.textContent=message('trendLabel',{start:rows[0]?.date || '',end:rows.at(-1)?.date || '',max:actualMax}); svg.append(label); return svg;
  }
  function methodTable(methods,personal=false,total=0) {
    return table([t.method,t.category,personal ? t.practiceDays : t.personDays,personal ? t.personalShare : t.selectionShare],methods.map(row=>{
      const percentage=personal ? (total ? row.days*100/total : 0) : row.share;
      const bar=node('div',undefined,'bar'),fill=node('span'); fill.style.width=Math.min(100,percentage)+'%'; bar.append(fill);
      const share=node('div',personal ? percentage.toFixed(1)+'%' : percentage+'%'); share.append(bar);
      return [row.name,row.parent_name || '—',row.days,share];
    }));
  }
  function applyMeta(meta) {
    $('range').textContent=message('range',{start:meta.range.start,end:meta.range.today,timezone:meta.range.timezone});
    const regionSelect=$('region'); const wanted=regionSelect.value || regionWanted; regionSelect.replaceChildren();
    const all=node('option',t.allRegions); all.value=''; regionSelect.append(all);
    for(const region of meta.regions) { const option=node('option',region.name); option.value=region.id; regionSelect.append(option); }
    if(wanted && !meta.regions.some(region=>region.id===wanted)) { const unavailable=node('option',t.unavailableRegion); unavailable.value=wanted; regionSelect.append(unavailable); }
    regionSelect.value=wanted; regionWanted='';
  }
  function renderStatusPanel(panel,data,state) {
    panel.replaceChildren(node('h2',message(state==='checked'?'checkedTitle':'pendingTitle',{count:data.total})),table([t.learner,t.region,t.platform],data.rows.map(row=>[personLink(row),row.region_name,row.platforms])));
    pager(panel,data,page=>{ if(state==='checked') checkedPage=page; else pendingPage=page; void reloadStatus(panel,state); });
  }
  async function reloadStatus(panel,state) {
    const ownGen=generation,ownPanel=++panelGens[state],signal=abortSlot(panelControllers,state),q=appliedQuery||query(),date=appliedDate;
    const isCurrent=()=>ownGen===generation&&ownPanel===panelGens[state];
    panelErrors.delete(state);
    if(!panelErrors.size) { $('status').textContent=t.loading; $('status').dataset.error='false'; }
    try {
      const data=await api('status',withValues(q,{date,state,page:state==='checked'?checkedPage:pendingPage}),signal,isCurrent);
      if(!isCurrent()) return;
      panelErrors.delete(state);
      renderStatusPanel(panel,data,state);
      setStatusOk();
    } catch(error) {
      if(isAbortError(error) || !isCurrent()) return;
      if(error?.status===403) { failPage(error); return; }
      panel.replaceChildren();
      const msg=localizedFailure(error,t.loadFailed);
      panelErrors.set(state,msg);
      $('status').textContent=msg; $('status').dataset.error='true';
    }
  }
  function renderLeaderboardAll(panel,data) {
    panel.replaceChildren(node('h2',t.lifetimeList),table([t.learner,t.region,t.platform,t.totalDays,t.currentStreak,t.lastCheckin],data.rows.map(row=>[personLink(row),row.region_name,row.platforms,row.total_days,row.current_streak,row.last_checkin])));
    pager(panel,data,page=>{currentPage=page; void reloadLeaderboard(panel);});
  }
  async function reloadLeaderboard(panel) {
    const ownGen=generation,ownPanel=++panelGens.leaderboard,signal=abortSlot(panelControllers,'leaderboard'),q=appliedQuery||query();
    const isCurrent=()=>ownGen===generation&&ownPanel===panelGens.leaderboard;
    panelErrors.delete('leaderboard');
    if(!panelErrors.size) { $('status').textContent=t.loading; $('status').dataset.error='false'; }
    try {
      const data=await api('leaderboard',withValues(q,{page:currentPage}),signal,isCurrent);
      if(!isCurrent()) return;
      panelErrors.delete('leaderboard');
      renderLeaderboardAll(panel,data);
      setStatusOk();
    } catch(error) {
      if(isAbortError(error) || !isCurrent()) return;
      if(error?.status===403) { failPage(error); return; }
      panel.replaceChildren();
      const msg=localizedFailure(error,t.loadFailed);
      panelErrors.set('leaderboard',msg);
      $('status').textContent=msg; $('status').dataset.error='true';
    }
  }
  function renderSearchPanel(panel,people,personContainer) {
    const choices=people.rows.map(row=>{ const button=node('button',row.display_name,'secondary'); button.type='button'; button.addEventListener('click',()=>{ selectedPerson=row.id; historyPage=1; const url=new URL(location.href); url.searchParams.set('personId',row.id); history.replaceState(null,'',url.pathname+url.search); void reloadPerson(personContainer); }); return [button,row.region_name,row.platforms]; });
    panel.replaceChildren(node('h2',t.selectLearner),table([t.learner,t.region,t.platform],choices));
    pager(panel,people,page=>{currentPage=page; void reloadSearch(panel,personContainer);});
  }
  async function reloadSearch(panel,personContainer) {
    const ownGen=generation,ownPanel=++panelGens.search,signal=abortSlot(panelControllers,'search'),q=appliedQuery||query();
    const isCurrent=()=>ownGen===generation&&ownPanel===panelGens.search;
    panelErrors.delete('search');
    if(!panelErrors.size) { $('status').textContent=t.loading; $('status').dataset.error='false'; }
    try {
      const people=await api('search',withValues(q,{page:currentPage}),signal,isCurrent);
      if(!isCurrent()) return;
      panelErrors.delete('search');
      renderSearchPanel(panel,people,personContainer);
      setStatusOk();
    } catch(error) {
      if(isAbortError(error) || !isCurrent()) return;
      if(error?.status===403) { failPage(error); return; }
      panel.replaceChildren();
      const msg=localizedFailure(error,t.loadFailed);
      panelErrors.set('search',msg);
      $('status').textContent=msg; $('status').dataset.error='true';
    }
  }
  function renderPersonContainer(container,data) {
    const detail=card(message('personalTitle',{name:data.person.display_name})); detail.append(node('p',message('personalNotice',{timezone:data.person.practice_timezone}),'muted'));
    for(const analysis of data.analyses) { detail.append(node('h3',message('personalPeriod',{days:analysis.days,total:analysis.totalDays})),methodTable(analysis.methods,true,analysis.totalDays)); }
    detail.append(node('p',t.personalExplanation,'muted'));
    const historyPanel=card(t.history); historyPanel.append(table([t.practiceDate,t.practiceTimezone,t.entryType,t.platform,t.method],data.history.rows.map(row=>[row.practice_date,row.practice_timezone,row.entry_kind==='makeup'?t.makeup:t.regular,row.platform,row.methods.join(t.listSeparator)]))); pager(historyPanel,data.history,page=>{historyPage=page; void reloadPerson(container);});
    container.replaceChildren(detail,historyPanel);
  }
  async function reloadPerson(container) {
    if(!selectedPerson) { panelErrors.delete('person'); container.replaceChildren(); return; }
    const ownGen=generation,ownPanel=++panelGens.person,signal=abortSlot(panelControllers,'person'),q=appliedQuery||query();
    const isCurrent=()=>ownGen===generation&&ownPanel===panelGens.person;
    panelErrors.delete('person');
    if(!panelErrors.size) { $('status').textContent=t.loading; $('status').dataset.error='false'; }
    try {
      const data=await api('person',withValues(q,{personId:selectedPerson,page:historyPage}),signal,isCurrent);
      if(!isCurrent()) return;
      panelErrors.delete('person');
      renderPersonContainer(container,data);
      setStatusOk();
    } catch(error) {
      if(isAbortError(error) || !isCurrent()) return;
      if(error?.status===403) { failPage(error); return; }
      container.replaceChildren();
      const msg=localizedFailure(error,t.loadFailed);
      panelErrors.set('person',msg);
      $('status').textContent=msg; $('status').dataset.error='true';
    }
  }
  async function load() {
    const own=++generation,signal=abortMain(),q=query(),requestedDate=$('date')?.value||'';
    panelErrors.clear();
    appliedQuery=q; appliedDate=requestedDate;
    const isCurrent=()=>own===generation;
    $('report').replaceChildren();
    $('status').textContent=t.loading; $('status').dataset.error='false';
    const root=node('div');
    try {
      if(mode==='overview') {
        let overview,checked,pending;
        if(requestedDate) {
          [overview,checked,pending]=await Promise.all([
            api('overview',q,signal,isCurrent),
            api('status',withValues(q,{date:requestedDate,state:'checked',page:checkedPage}),signal,isCurrent),
            api('status',withValues(q,{date:requestedDate,state:'pending',page:pendingPage}),signal,isCurrent)
          ]);
        } else {
          overview=await api('overview',q,signal,isCurrent);
          if(!isCurrent()) return;
          appliedDate=overview.range.today;
          [checked,pending]=await Promise.all([
            api('status',withValues(q,{date:appliedDate,state:'checked',page:checkedPage}),signal,isCurrent),
            api('status',withValues(q,{date:appliedDate,state:'pending',page:pendingPage}),signal,isCurrent)
          ]);
        }
        if(!isCurrent()) return;
        applyMeta(overview);
        const kpis=node('div',undefined,'kpis');
        for(const [label,value] of [[t.checkinPersonDays,overview.kpis.total_checkins],[t.practicingLearners,overview.kpis.active_users],[t.averageDaily,overview.kpis.average_daily],[t.activeLearners,overview.kpis.learners]]) { const item=node('section',undefined,'card kpi'); item.append(node('span',label),node('strong',value)); kpis.append(item); } root.append(kpis);
        const trend=card(t.dailyTrend),details=node('details'); details.append(node('summary',t.dailyValues),table([t.date,t.checkinCount],overview.trend.map(row=>[row.date,row.count]))); trend.append(chart(overview.trend),details); root.append(trend);
        const date=requestedDate || overview.range.today; appliedDate=date; $('date').value=date; $('date').max=overview.range.today;
        const grid=node('div',undefined,'grid');
        const checkedPanel=node('section',undefined,'card'),pendingPanel=node('section',undefined,'card');
        renderStatusPanel(checkedPanel,checked,'checked');
        renderStatusPanel(pendingPanel,pending,'pending');
        grid.append(checkedPanel,pendingPanel); root.append(grid);
      } else if(mode==='leaderboard') {
        const [meta,data]=await Promise.all([
          api('filters',q,signal,isCurrent),
          api('leaderboard',withValues(q,{page:currentPage}),signal,isCurrent)
        ]);
        if(!isCurrent()) return;
        applyMeta(meta);
        const grid=node('div',undefined,'grid');
        for(const [title,rows,field] of [[t.periodTotals,data.top,'period_days'],[t.periodStreaks,data.streaks,'max_streak']]) { const panel=card(title); panel.append(table([t.rank,t.learner,t.days],rows.map((row,index)=>[index+1,personLink(row),row[field]]))); grid.append(panel); } root.append(grid);
        const all=node('section',undefined,'card');
        renderLeaderboardAll(all,data);
        root.append(all);
      } else {
        const [meta,data,people,personData]=await Promise.all([
          api('filters',q,signal,isCurrent),
          api('methods',q,signal,isCurrent),
          api('search',withValues(q,{page:currentPage}),signal,isCurrent),
          selectedPerson ? api('person',withValues(q,{personId:selectedPerson,page:historyPage}),signal,isCurrent) : Promise.resolve(null)
        ]);
        if(!isCurrent()) return;
        applyMeta(meta);
        const summary=card(t.methodDistribution); summary.append(node('p',t.selectionExplanation,'muted'),methodTable(data.methods)); root.append(summary);
        const search=node('section',undefined,'card');
        const personContainer=node('div');
        renderSearchPanel(search,people,personContainer);
        root.append(search,personContainer);
        if(personData) renderPersonContainer(personContainer,personData);
      }
      if(!isCurrent()) return;
      $('report').replaceChildren(root); $('status').textContent=t.loaded;
    } catch(error) { if(isAbortError(error) || !isCurrent()) return; failPage(error); }
  }
  $('filters').addEventListener('submit',event=>{event.preventDefault(); currentPage=checkedPage=pendingPage=historyPage=1; selectedPerson=null; const url=new URL(location.href); url.search=query().toString(); if($('date')?.value) url.searchParams.set('date',$('date').value); history.replaceState(null,'',url.pathname+url.search); void load();});
  // Preserve a requested region for the initial fetch, before options arrive.
  if(regionWanted) { const initial=node('option',t.specifiedRegion); initial.value=regionWanted; $('region').append(initial); $('region').value=regionWanted; }
  void load();
})();`,
    locale,
    canManageAdmins
  );
};
