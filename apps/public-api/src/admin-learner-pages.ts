import { renderAdminShell } from './admin-dashboard.js';
import { adminLocaleQuery, type AdminLocale } from './admin-locale.js';
import { learnerPrivacyTexts } from './learner-privacy-locale.js';
import { renderPrivacyDocument } from './learner-privacy-pages.js';
import { learnerPrivacyHash, learnerPrivacyVersion } from './learner-privacy-policy.js';

export type AdminLearnerPage = 'learners' | 'shared' | 'privacy';

export interface AdminPrivacyEditorText {
  readonly versionLabel: string;
  readonly stateLabel: string;
  readonly updatedLabel: string;
  readonly publicLinkLabel: string;
  readonly previewHeading: string;
  readonly previewZh: string;
  readonly previewEn: string;
  readonly editHeading: string;
  readonly editHelp: string;
  readonly contentZhLabel: string;
  readonly contentEnLabel: string;
  readonly editReasonLabel: string;
  readonly saveChanges: string;
  readonly revertChanges: string;
  readonly confirmSaveActive: string;
  readonly saveBeforePublish: string;
  readonly publishHeading: string;
}

export const adminPrivacyEditorTexts = (locale: AdminLocale): AdminPrivacyEditorText => {
  if (locale === 'en') {
    return {
      versionLabel: 'Version',
      stateLabel: 'Status',
      updatedLabel: 'Last updated',
      publicLinkLabel: 'View public policy page',
      previewHeading: 'Current policy preview',
      previewZh: 'Traditional Chinese',
      previewEn: 'English',
      editHeading: 'Edit privacy policy content',
      editHelp:
        'Supports plain text / Markdown (# heading, ## subheading, - bullet, 1. numbered, **bold**, [label](https://...)). Changes take effect on /privacy-policy, /privacy, and /admin/privacy-policy immediately after saving.',
      contentZhLabel: 'Traditional Chinese content',
      contentEnLabel: 'English content',
      editReasonLabel: 'Reason for update (required for audit log)',
      saveChanges: 'Save policy changes',
      revertChanges: 'Revert unsaved edits',
      confirmSaveActive:
        'This policy is currently active. Saving changes updates its document hash so learners must re-accept the updated policy before their next check-in. Continue?',
      saveBeforePublish:
        'Save or revert your edited policy content before publishing so the preview matches the published document.',
      publishHeading: 'Policy publication'
    };
  }
  if (locale === 'zh_CN') {
    return {
      versionLabel: '版本',
      stateLabel: '状态',
      updatedLabel: '最后更新',
      publicLinkLabel: '查看公开政策页',
      previewHeading: '目前政策内容预览',
      previewZh: '繁体中文',
      previewEn: 'English',
      editHeading: '修改隐私权政策内容',
      editHelp:
        '支持纯文字与安全 Markdown（# 标题、## 次标题、- 项目清单、1. 编号清单、**粗体**、[文字](https://...)）。保存后将同步更新 /privacy-policy、/privacy 与后台预览内容。',
      contentZhLabel: '繁体中文政策内容',
      contentEnLabel: 'English 政策内容',
      editReasonLabel: '修改原因（写入稽核纪录，必填）',
      saveChanges: '保存修改内容',
      revertChanges: '还原为已保存内容',
      confirmSaveActive:
        '目前政策已处于发布生效状态。保存修改后会更新文件杂凑，已同意旧版的学员下次打卡前须重新确认新版内容。确定保存？',
      saveBeforePublish: '请先保存或还原编辑中的政策内容，再执行发布，以确保公开内容与预览一致。',
      publishHeading: '发布审核与生效控制'
    };
  }
  return {
    versionLabel: '版本',
    stateLabel: '狀態',
    updatedLabel: '最後更新',
    publicLinkLabel: '查看公開政策頁',
    previewHeading: '目前政策內容預覽',
    previewZh: '繁體中文',
    previewEn: 'English',
    editHeading: '修改隱私權政策內容',
    editHelp:
      '支援純文字與安全 Markdown（# 標題、## 次標題、- 項目清單、1. 編號清單、**粗體**、[文字](https://...)）。儲存後將同步更新 /privacy-policy、/privacy 與後台預覽內容。',
    contentZhLabel: '繁體中文政策內容',
    contentEnLabel: 'English 政策內容',
    editReasonLabel: '修改原因（寫入稽核紀錄，必填）',
    saveChanges: '儲存修改內容',
    revertChanges: '還原為已儲存內容',
    confirmSaveActive:
      '目前政策已處於發布生效狀態。儲存修改後會更新文件雜湊，已同意舊版的學員下次打卡前須重新確認新版內容。確定儲存？',
    saveBeforePublish: '請先儲存或還原編輯中的政策內容，再執行發布，以確保公開內容與預覽一致。',
    publishHeading: '發布審查與生效控制'
  };
};

export interface AdminLearnerDirectoryText {
  readonly kpiTotal: string;
  readonly kpiActive: string;
  readonly kpiAttention: string;
  readonly kpiSuspended: string;
  readonly filterAttentionQuick: string;
  readonly showAllQuick: string;
  readonly pendingBanner: string;
  readonly reviewPendingLink: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  readonly statusLabel: string;
  readonly statusAll: string;
  readonly attentionLabel: string;
  readonly attentionAll: string;
  readonly attentionAny: string;
  readonly attentionInactive: string;
  readonly platformLabel: string;
  readonly platformAll: string;
  readonly regionLabel: string;
  readonly regionAll: string;
  readonly sortLabel: string;
  readonly sortAttention: string;
  readonly sortName: string;
  readonly sortLastCheckin: string;
  readonly sortJoined: string;
  readonly limitLabel: string;
  readonly resetFilters: string;
  readonly colName: string;
  readonly colEmail: string;
  readonly colRegionPlatform: string;
  readonly colStatusConsent: string;
  readonly colCheckin: string;
  readonly colNotices: string;
  readonly colActions: string;
  readonly unassigned: string;
  readonly noPlatform: string;
  readonly privacyAccepted: string;
  readonly privacyPending: string;
  readonly privacyRevoked: string;
  readonly privacyNotRequired: string;
  readonly reflectionDeclinedShort: string;
  readonly totalDays: string;
  readonly neverCheckedInShort: string;
  readonly pagerSummary: string;
  readonly legalNamePrefix: string;
  readonly notices: Readonly<Record<string, string>>;
}

export const adminLearnerDirectoryTexts = (locale: AdminLocale): AdminLearnerDirectoryText => {
  if (locale === 'en') {
    return {
      kpiTotal: 'Learners in scope',
      kpiActive: 'Active learners',
      kpiAttention: 'Needs admin attention',
      kpiSuspended: 'Suspended',
      filterAttentionQuick: 'Filter attention needed',
      showAllQuick: 'Show all',
      pendingBanner: '{count} pending onboarding application(s) waiting for review.',
      reviewPendingLink: 'Review pending applications',
      searchLabel: 'Name / Email / Phone',
      searchPlaceholder: 'Search name, email, or phone',
      statusLabel: 'Status',
      statusAll: 'All statuses',
      attentionLabel: 'Attention filter',
      attentionAll: 'All learners',
      attentionAny: 'Needs attention only',
      attentionInactive: 'Inactive / never checked in',
      platformLabel: 'Platform',
      platformAll: 'All platforms',
      regionLabel: 'Region',
      regionAll: 'All regions in scope',
      sortLabel: 'Sort by',
      sortAttention: 'Attention needed first',
      sortName: 'Name (A–Z)',
      sortLastCheckin: 'Last check-in',
      sortJoined: 'Newest joined',
      limitLabel: 'Per page',
      resetFilters: 'Reset',
      colName: 'Learner',
      colEmail: 'Email',
      colRegionPlatform: 'Region / Platform',
      colStatusConsent: 'Status & Consent',
      colCheckin: 'Check-in Activity',
      colNotices: 'Needs Admin Attention',
      colActions: 'Actions',
      unassigned: 'Unassigned',
      noPlatform: 'No active platform',
      privacyAccepted: 'Supplement accepted',
      privacyPending: 'Supplement pending',
      privacyRevoked: 'Supplement revoked',
      privacyNotRequired: 'No active supplement',
      reflectionDeclinedShort: 'No reflection consent',
      totalDays: '{count} day(s) total',
      neverCheckedInShort: 'No check-ins yet',
      pagerSummary: 'Page {page} / {pages} ({total} total)',
      legalNamePrefix: 'Form name: ',
      notices: {
        suspended: 'Suspended',
        privacy_pending: 'Privacy supplement not accepted (cannot check in)',
        reflection_declined: 'Reflection consent declined (check-in only)',
        no_active_channel: 'No active messaging channel',
        no_region: 'No primary region assigned',
        pending_transfer: 'Pending region transfer request',
        open_privacy_case: 'Open privacy case',
        missing_email: 'Missing email address',
        never_checked_in: 'Joined > 7 days ago with no check-ins',
        inactive_14d: 'No check-in for {days}+ days'
      }
    };
  }
  if (locale === 'zh_CN') {
    return {
      kpiTotal: '范围内学员总数',
      kpiActive: '有效学员',
      kpiAttention: '需管理员注意',
      kpiSuspended: '已停用',
      filterAttentionQuick: '仅看需注意学员',
      showAllQuick: '显示全部',
      pendingBanner: '目前有 {count} 笔待审核新学员申请。',
      reviewPendingLink: '前往审核',
      searchLabel: '姓名 / Email / 电话',
      searchPlaceholder: '搜寻姓名、Email 或电话',
      statusLabel: '使用资格',
      statusAll: '全部状态',
      attentionLabel: '注意讯息筛选',
      attentionAll: '全部学员',
      attentionAny: '仅显示需注意',
      attentionInactive: '久未打卡 / 尚未打卡',
      platformLabel: '平台',
      platformAll: '全部平台',
      regionLabel: '地区',
      regionAll: '全部授权地区',
      sortLabel: '排序方式',
      sortAttention: '需注意优先',
      sortName: '姓名',
      sortLastCheckin: '最近打卡日',
      sortJoined: '最近加入',
      limitLabel: '每页笔数',
      resetFilters: '重设',
      colName: '学员名称',
      colEmail: 'Email',
      colRegionPlatform: '地区／平台',
      colStatusConsent: '资格与隐私同意',
      colCheckin: '打卡近况',
      colNotices: '需要 Admin 注意的讯息',
      colActions: '操作',
      unassigned: '未指派',
      noPlatform: '无有效平台',
      privacyAccepted: '已同意补充说明',
      privacyPending: '待同意补充说明',
      privacyRevoked: '同意已撤销',
      privacyNotRequired: '尚未发布补充说明',
      reflectionDeclinedShort: '未同意心得处理',
      totalDays: '累计 {count} 天',
      neverCheckedInShort: '尚未打卡',
      pagerSummary: '第 {page} / {pages} 页，共 {total} 笔',
      legalNamePrefix: '报名姓名：',
      notices: {
        suspended: '已停用资格',
        privacy_pending: '尚未同意最新隐私补充说明（目前无法打卡）',
        reflection_declined: '未同意心得／感受处理（仅可纯打卡）',
        no_active_channel: '无有效互动管道',
        no_region: '未设定主要地区',
        pending_transfer: '有待处理转区申请',
        open_privacy_case: '有进行中隐私案件',
        missing_email: '缺少 Email 资料',
        never_checked_in: '加入逾 7 天尚未打卡',
        inactive_14d: '超过 {days} 天未打卡'
      }
    };
  }
  return {
    kpiTotal: '範圍內學員總數',
    kpiActive: '有效學員',
    kpiAttention: '需管理員注意',
    kpiSuspended: '已停用',
    filterAttentionQuick: '僅看需注意學員',
    showAllQuick: '顯示全部',
    pendingBanner: '目前有 {count} 筆待審核新學員申請。',
    reviewPendingLink: '前往審核',
    searchLabel: '姓名 / Email / 電話',
    searchPlaceholder: '搜尋姓名、Email 或電話',
    statusLabel: '使用資格',
    statusAll: '全部狀態',
    attentionLabel: '注意訊息篩選',
    attentionAll: '全部學員',
    attentionAny: '僅顯示需注意',
    attentionInactive: '久未打卡 / 尚未打卡',
    platformLabel: '平台',
    platformAll: '全部平台',
    regionLabel: '地區',
    regionAll: '全部授權地區',
    sortLabel: '排序方式',
    sortAttention: '需注意優先',
    sortName: '姓名',
    sortLastCheckin: '最近打卡日',
    sortJoined: '最近加入',
    limitLabel: '每頁筆數',
    resetFilters: '重設',
    colName: '學員名稱',
    colEmail: 'Email',
    colRegionPlatform: '地區／平台',
    colStatusConsent: '資格與隱私同意',
    colCheckin: '打卡近況',
    colNotices: '需要 Admin 注意的訊息',
    colActions: '操作',
    unassigned: '未指派',
    noPlatform: '無有效平台',
    privacyAccepted: '已同意補充說明',
    privacyPending: '待同意補充說明',
    privacyRevoked: '同意已撤銷',
    privacyNotRequired: '尚未發布補充說明',
    reflectionDeclinedShort: '未同意心得處理',
    totalDays: '累計 {count} 天',
    neverCheckedInShort: '尚未打卡',
    pagerSummary: '第 {page} / {pages} 頁，共 {total} 筆',
    legalNamePrefix: '報名姓名：',
    notices: {
      suspended: '已停用資格',
      privacy_pending: '尚未同意最新隱私補充說明（目前無法打卡）',
      reflection_declined: '未同意心得／感受處理（僅可純打卡）',
      no_active_channel: '無有效互動管道',
      no_region: '未設定主要地區',
      pending_transfer: '有待處理轉區申請',
      open_privacy_case: '有進行中隱私案件',
      missing_email: '缺少 Email 資料',
      never_checked_in: '加入逾 7 天尚未打卡',
      inactive_14d: '超過 {days} 天未打卡'
    }
  };
};

export const renderAdminLearnerPage = (
  kind: AdminLearnerPage,
  locale: AdminLocale,
  canManageAdmins: boolean
) => {
  const t = learnerPrivacyTexts(locale);
  const d = adminLearnerDirectoryTexts(locale);
  const p = adminPrivacyEditorTexts(locale);
  const learnersControls =
    '<section id="learner-pending-banner" class="learner-banner" hidden><span id="learner-pending-text"></span><a id="learner-pending-link" href="/admin/applications' +
    adminLocaleQuery(locale) +
    '">' +
    d.reviewPendingLink +
    '</a></section>' +
    '<div id="learner-kpis" class="kpis">' +
    '<section class="card kpi"><span>' +
    d.kpiTotal +
    '</span><strong id="kpi-total">—</strong></section>' +
    '<section class="card kpi"><span>' +
    d.kpiActive +
    '</span><strong id="kpi-active">—</strong></section>' +
    '<section class="card kpi learner-kpi-attention"><span>' +
    d.kpiAttention +
    '</span><strong id="kpi-attention">—</strong><button id="kpi-attention-filter" type="button" class="secondary learner-kpi-btn">' +
    d.filterAttentionQuick +
    '</button></section>' +
    '<section class="card kpi"><span>' +
    d.kpiSuspended +
    '</span><strong id="kpi-suspended">—</strong></section>' +
    '</div>' +
    '<form id="learner-filter" class="card filters">' +
    '<label>' +
    d.searchLabel +
    '<input id="learner-query" maxlength="100" placeholder="' +
    d.searchPlaceholder +
    '"></label>' +
    '<label>' +
    d.statusLabel +
    '<select id="learner-status"><option value="all">' +
    d.statusAll +
    '</option><option value="active">' +
    t.active +
    '</option><option value="suspended">' +
    t.inactive +
    '</option></select></label>' +
    '<label>' +
    d.attentionLabel +
    '<select id="learner-attention">' +
    '<option value="all">' +
    d.attentionAll +
    '</option>' +
    '<option value="attention">' +
    d.attentionAny +
    '</option>' +
    '<option value="privacy_pending">' +
    d.notices.privacy_pending +
    '</option>' +
    '<option value="reflection_declined">' +
    d.notices.reflection_declined +
    '</option>' +
    '<option value="no_active_channel">' +
    d.notices.no_active_channel +
    '</option>' +
    '<option value="no_region">' +
    d.notices.no_region +
    '</option>' +
    '<option value="pending_transfer">' +
    d.notices.pending_transfer +
    '</option>' +
    '<option value="open_privacy_case">' +
    d.notices.open_privacy_case +
    '</option>' +
    '<option value="missing_email">' +
    d.notices.missing_email +
    '</option>' +
    '<option value="inactive">' +
    d.attentionInactive +
    '</option>' +
    '<option value="suspended">' +
    d.notices.suspended +
    '</option>' +
    '</select></label>' +
    '<label>' +
    d.platformLabel +
    '<select id="learner-platform"><option value="">' +
    d.platformAll +
    '</option><option value="line">LINE</option><option value="telegram">Telegram</option><option value="whatsapp">WhatsApp</option></select></label>' +
    '<label id="learner-region-wrap" hidden>' +
    d.regionLabel +
    '<select id="learner-region"><option value="">' +
    d.regionAll +
    '</option></select></label>' +
    '<label>' +
    d.sortLabel +
    '<select id="learner-sort"><option value="attention">' +
    d.sortAttention +
    '</option><option value="name">' +
    d.sortName +
    '</option><option value="last_checkin">' +
    d.sortLastCheckin +
    '</option><option value="joined">' +
    d.sortJoined +
    '</option></select></label>' +
    '<label>' +
    d.limitLabel +
    '<select id="learner-limit"><option value="20">20</option><option value="50" selected>50</option><option value="100">100</option></select></label>' +
    '<button type="submit">' +
    t.apply +
    '</button>' +
    '<button id="learner-reset" type="button" class="secondary">' +
    d.resetFilters +
    '</button>' +
    '<button id="learner-reload" type="button" class="secondary">' +
    t.reload +
    '</button>' +
    '</form>';

  const privacyControls =
    '<section id="policy-meta" class="card policy-meta">' +
    '<span>' +
    p.versionLabel +
    ': <strong id="policy-version">' +
    learnerPrivacyVersion +
    '</strong></span>' +
    '<span>' +
    p.stateLabel +
    ': <span id="policy-state-badge" class="learner-badge">' +
    t.loading +
    '</span></span>' +
    '<span>' +
    p.updatedLabel +
    ': <span id="policy-updated" class="muted">—</span></span>' +
    '<a href="/privacy-policy' +
    (locale === 'en' ? '?lang=en' : '') +
    '" target="_blank" rel="noopener noreferrer">' +
    p.publicLinkLabel +
    '</a>' +
    '</section>' +
    '<section id="policy-preview-card" class="card">' +
    '<div class="policy-preview-header"><h2>' +
    p.previewHeading +
    '</h2><div class="actions"><button id="policy-preview-zh" type="button" class="secondary">' +
    p.previewZh +
    '</button><button id="policy-preview-en" type="button" class="secondary">' +
    p.previewEn +
    '</button></div></div>' +
    '<article id="policy-preview" class="admin-policy-document">' +
    renderPrivacyDocument(locale) +
    '</article></section>' +
    '<fieldset id="policy-edit-fields" class="card policy-edit-card"><legend>' +
    p.editHeading +
    '</legend><p class="muted">' +
    p.editHelp +
    '</p><label>' +
    p.contentZhLabel +
    '<textarea id="policy-content-zh" class="policy-editor-textarea" maxlength="50000"></textarea></label><label>' +
    p.contentEnLabel +
    '<textarea id="policy-content-en" class="policy-editor-textarea" maxlength="50000"></textarea></label><label>' +
    p.editReasonLabel +
    '<input id="policy-edit-reason" maxlength="500"></label><div class="actions"><button id="policy-save" type="button">' +
    p.saveChanges +
    '</button><button id="policy-revert" type="button" class="secondary">' +
    p.revertChanges +
    '</button></div></fieldset>' +
    '<fieldset id="policy-fields"><legend>' +
    p.publishHeading +
    '</legend><label>' +
    t.publishReason +
    '<textarea id="policy-reason" maxlength="1000"></textarea></label><button id="policy-publish" type="button">' +
    t.publish +
    '</button></fieldset>';

  const content =
    '<p>' +
    { learners: t.suspendHelp, shared: t.staffHelp, privacy: t.policyHelp }[kind] +
    '</p><p id="status" role="status" aria-live="polite"></p>' +
    (kind === 'learners' ? learnersControls : '') +
    (kind === 'privacy' ? privacyControls : '<div id="learner-entries"></div>') +
    (kind === 'learners'
      ? ''
      : '<button id="learner-reload" type="button" class="secondary">' + t.reload + '</button>') +
    (kind === 'privacy'
      ? ''
      : '<div class="pager"><button id="learner-prev" type="button">' +
        t.previous +
        '</button><span id="learner-page"></span><button id="learner-next" type="button">' +
        t.next +
        '</button></div>') +
    '<style>' +
    'article p{white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.eligibility-panel[hidden]{display:none!important}' +
    '.policy-meta{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem 1.25rem}' +
    '.policy-preview-header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem;margin-bottom:.65rem}' +
    '.policy-preview-header h2{margin:0}' +
    '.policy-edit-card{display:grid;gap:.65rem}' +
    '.policy-edit-card legend,#policy-fields legend{font-weight:700;padding:0 .35rem}' +
    '.policy-editor-textarea{min-height:15rem;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8125rem;line-height:1.5}' +
    '.policy-edit-card input{width:100%}' +
    '.learner-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem;padding:.6rem .85rem;margin-bottom:.75rem;border:1px solid var(--brand-secondary);border-left:4px solid var(--brand-deep);border-radius:.4rem;background:var(--surface-muted)}' +
    '.learner-banner[hidden]{display:none!important}' +
    '.learner-kpi-attention .learner-kpi-btn{margin-top:.35rem;width:100%;font-size:.8125rem}' +
    '#learner-limit{width:5.5rem}' +
    '.learner-table{font-size:.8125rem}' +
    '.learner-table th,.learner-table td{padding:.38rem .45rem;white-space:normal;overflow-wrap:anywhere}' +
    '.learner-table td:nth-child(3),.learner-table td:nth-child(5),.learner-table td:last-child{white-space:nowrap}' +
    '.learner-table td:last-child button{font-size:.8125rem;padding:.25rem .45rem}' +
    '.learner-name{font-weight:700}' +
    '.learner-sub{font-size:.78rem;margin-top:.15rem}' +
    '.learner-phone{white-space:nowrap}' +
    '.learner-email{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.78rem;overflow-wrap:anywhere;word-break:normal}' +
    '.learner-badges,.learner-notices{display:flex;flex-wrap:wrap;gap:.25rem;align-items:center}' +
    '.learner-notices{flex-direction:column;align-items:flex-start}' +
    '.learner-badge{display:inline-block;font-size:.75rem;padding:.1rem .45rem;border-radius:1rem;background:var(--surface-muted);border:1px solid var(--border);white-space:nowrap}' +
    '.learner-badge-ok{border-color:var(--brand-secondary);color:var(--brand-primary);font-weight:600}' +
    '.learner-badge-warn{border-color:var(--brand-deep);color:var(--brand-deep);font-weight:700;background:#fff5f5}' +
    '.learner-notice{display:inline-block;font-size:.75rem;line-height:1.35;padding:.15rem .5rem;border-radius:.3rem;background:#fff5f5;border:1px solid var(--brand-deep);color:var(--brand-deep);font-weight:600}' +
    '.learner-notice-info{background:var(--surface-muted);border-color:var(--brand-secondary);color:var(--brand-primary)}' +
    '.learner-action-row td{background:var(--surface-muted);padding:.65rem .85rem}' +
    '.learner-action-row .eligibility-panel{margin:0;background:white}' +
    '</style>';

  return renderAdminShell(
    kind,
    content,
    'const learnerAdminConfig=' +
      JSON.stringify({
        kind,
        locale,
        version: learnerPrivacyVersion,
        hash: learnerPrivacyHash
      }).replaceAll('<', '\\u003c') +
      ',learnerAdminUI=' +
      JSON.stringify(t).replaceAll('<', '\\u003c') +
      ',learnerDirectoryUI=' +
      JSON.stringify(d).replaceAll('<', '\\u003c') +
      ',privacyEditorUI=' +
      JSON.stringify(p).replaceAll('<', '\\u003c') +
      ';' +
      adminLearnerScript,
    locale,
    canManageAdmins
  );
};

export const adminLearnerScript = String.raw`
(()=>{const $=id=>document.getElementById(id),c=learnerAdminConfig,t=learnerAdminUI,d=learnerDirectoryUI,pe=privacyEditorUI;
let page=1,limit=50,total=0,q='',statusFilter='all',attentionFilter='all',platformFilter='',regionFilter='',sortBy='attention';
let busy=false,leaving=false,generation=0,panel=null,panelRow=null,reason=null,currentData=null;
let policyVersion=c.version,policyHash=c.hash,policyActive=false,savedZh='',savedEn='',previewLang=c.locale==='en'?'en':'zh_TW';
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=String(text);if(cls)e.className=cls;return e;};
const policyContentDirty=()=>!!($('policy-edit-reason')&&$('policy-edit-reason').value)
  ||($('policy-content-zh')&&$('policy-content-zh').value!==savedZh)
  ||($('policy-content-en')&&$('policy-content-en').value!==savedEn);
const dirty=()=>!!(reason&&reason.value)
  ||!!($('policy-reason')&&$('policy-reason').value)
  ||policyContentDirty();
const mayDiscard=()=>!busy&&(!dirty()||confirm(t.discard));
window.qigongJournalMayLeave=()=>{if(!mayDiscard())return false;leaving=true;return true;};
window.qigongJournalLeaveCancelled=()=>{leaving=false;};
window.addEventListener('beforeunload',e=>{if(!leaving&&(busy||dirty())){e.preventDefault();e.returnValue='';}});
const status=(text,error=false)=>{$('status').textContent=text;$('status').dataset.error=String(error);};
const pageSize=()=>c.kind==='learners'?limit:20;
const pager=()=>{
  if(!$('learner-prev'))return;
  const sz=pageSize(),pages=Math.max(1,Math.ceil(total/sz));
  $('learner-prev').disabled=busy||page<=1;
  $('learner-next').disabled=busy||page*sz>=total;
  $('learner-page').textContent=c.kind==='learners'
    ? d.pagerSummary.replace('{page}',String(page)).replace('{pages}',String(pages)).replace('{total}',String(total))
    : page+' / '+pages;
};
const lock=value=>{
  busy=value;
  for(const id of ['learner-reload','learner-query','learner-status','learner-attention','learner-platform','learner-region','learner-sort','learner-limit','learner-reset','kpi-attention-filter','policy-fields','policy-edit-fields'])
    if($(id))$(id).disabled=value;
  if(panel)panel.disabled=value;
  pager();
};
const api=async(path,values)=>{
  const csrf=document.cookie.split('; ').find(x=>x.startsWith('__Host-qigong-admin-csrf='))?.split('=')[1]||'';
  const r=await fetch(path,{method:values?'POST':'GET',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000),headers:values?{'content-type':'application/json','x-csrf-token':csrf}:{},...(values?{body:JSON.stringify(values)}:{})});
  if(!r.ok){const e=new Error('learner');e.status=r.status;throw e;}
  return r.json();
};
const failure=e=>status(e.status===409?t.conflict:e.status===403||e.status===401?t.suspended:t.failed,true);
const platformLabel=p=>p==='line'?'LINE':p==='telegram'?'Telegram':p==='whatsapp'?'WhatsApp':p;
const formatNotice=(code,entry)=>{
  if(code==='suspended'){
    const date=entry.suspendedAt?String(entry.suspendedAt).slice(0,10):'';
    const base=d.notices.suspended+(date?' ('+date+')':'');
    return entry.suspensionReason?base+': '+entry.suspensionReason:base;
  }
  if(code==='inactive_14d'){
    return d.notices.inactive_14d.replace('{days}',String(entry.daysSinceLastCheckin??14));
  }
  return d.notices[code]||code;
};
const noticeClass=code=>['reflection_declined','pending_transfer','missing_email','never_checked_in','inactive_14d'].includes(code)?'learner-notice learner-notice-info':'learner-notice';
const updateSummary=summary=>{
  if(!summary)return;
  if($('kpi-total'))$('kpi-total').textContent=String(summary.totalLearners??0);
  if($('kpi-active'))$('kpi-active').textContent=String(summary.activeCount??0);
  if($('kpi-attention'))$('kpi-attention').textContent=String(summary.attentionCount??0);
  if($('kpi-suspended'))$('kpi-suspended').textContent=String(summary.suspendedCount??0);
  if($('kpi-attention-filter'))$('kpi-attention-filter').textContent=attentionFilter==='attention'?d.showAllQuick:d.filterAttentionQuick;
  const banner=$('learner-pending-banner');
  if(banner){
    const count=summary.pendingApplicationsCount;
    if(typeof count==='number'&&count>0){
      $('learner-pending-text').textContent=d.pendingBanner.replace('{count}',String(count));
      banner.hidden=false;
    }else{
      banner.hidden=true;
    }
  }
};
const syncRegions=regions=>{
  const select=$('learner-region'),wrap=$('learner-region-wrap');
  if(!select||!wrap||!Array.isArray(regions))return;
  const prev=regionFilter||select.value;
  select.replaceChildren();
  const allOpt=node('option',d.regionAll);allOpt.value='';select.append(allOpt);
  for(const r of regions){
    const opt=node('option',r.name);opt.value=r.id;select.append(opt);
  }
  select.value=regions.some(r=>r.id===prev)?prev:'';
  regionFilter=select.value;
  wrap.hidden=regions.length<=1;
};
const closePanel=()=>{
  if(panelRow)panelRow.remove();
  if(panel)panel.remove();
  panel=null;panelRow=null;reason=null;
};
const populateLearnerRow=(tr,entry,tbody)=>{
  tr.replaceChildren();
  const nameTd=node('td');
  nameTd.append(node('div',entry.name||entry.id,'learner-name'));
  const altNames=[entry.legalName,entry.applicationName].filter((v,i,a)=>v&&v!==entry.name&&a.indexOf(v)===i);
  if(altNames.length)nameTd.append(node('div',d.legalNamePrefix+altNames.join(' / '),'learner-sub muted'));
  if(entry.phone)nameTd.append(node('div',entry.phone,'learner-sub learner-phone muted'));
  tr.append(nameTd);

  const emailTd=node('td');
  emailTd.append(node('span',entry.email||'—',entry.email?'learner-email':'muted'));
  tr.append(emailTd);

  const rpTd=node('td');
  rpTd.append(node('div',entry.regionName||d.unassigned));
  const badges=node('div',undefined,'learner-badges learner-sub');
  const platforms=Array.isArray(entry.platforms)?entry.platforms:[];
  if(platforms.length)for(const p of platforms)badges.append(node('span',platformLabel(p),'learner-badge'));
  else badges.append(node('span',d.noPlatform,'muted'));
  rpTd.append(badges);
  tr.append(rpTd);

  const statusTd=node('td');
  const statusBadges=node('div',undefined,'learner-badges');
  statusBadges.append(node('span',entry.status==='active'?t.active:t.inactive,'learner-badge '+(entry.status==='active'?'learner-badge-ok':'learner-badge-warn')));
  statusTd.append(statusBadges);
  const privText=entry.privacyStatus==='accepted'?d.privacyAccepted:entry.privacyStatus==='revoked'?d.privacyRevoked:entry.privacyStatus==='not_required'?d.privacyNotRequired:entry.privacyStatus==='pending'?d.privacyPending:'';
  if(privText)statusTd.append(node('div',privText,'learner-sub '+(entry.privacyStatus==='pending'||entry.privacyStatus==='revoked'?'':'muted')));
  if(entry.privacyStatus==='accepted'&&entry.reflectionConsent===false)statusTd.append(node('div',d.reflectionDeclinedShort,'learner-sub muted'));
  tr.append(statusTd);

  const checkinTd=node('td');
  const totalCheckins=Number(entry.totalCheckins||0);
  if(totalCheckins>0){
    checkinTd.append(node('div',entry.lastCheckinDate||'—'));
    checkinTd.append(node('div',d.totalDays.replace('{count}',String(totalCheckins)),'learner-sub muted'));
  }else{
    checkinTd.append(node('span',d.neverCheckedInShort,'muted'));
  }
  tr.append(checkinTd);

  const noticeTd=node('td');
  const notices=Array.isArray(entry.notices)?entry.notices:[];
  if(notices.length){
    const list=node('div',undefined,'learner-notices');
    for(const code of notices)list.append(node('span',formatNotice(code,entry),noticeClass(code)));
    noticeTd.append(list);
  }else{
    noticeTd.append(node('span','—','muted'));
  }
  tr.append(noticeTd);

  const actionTd=node('td');
  if(entry.status==='active'){
    const open=node('button',t.suspend,'secondary');
    open.type='button';
    open.onclick=()=>{
      if(!mayDiscard())return;
      closePanel();
      const actionRow=node('tr',undefined,'learner-action-row');
      const actionCell=node('td');actionCell.setAttribute('colspan','7');
      const fields=node('fieldset',undefined,'eligibility-panel');
      const label=node('label',t.reason),input=node('textarea');input.maxLength=1000;
      label.append(input);
      fields.append(node('legend',t.suspend+' — '+(entry.name||entry.id)),label);
      panel=fields;panelRow=actionRow;reason=input;
      const btns=node('div',undefined,'actions');
      const submit=node('button',t.suspend),cancel=node('button',t.cancel,'secondary');
      submit.type=cancel.type='button';
      cancel.onclick=()=>{if(!mayDiscard())return;closePanel();open.focus();};
      submit.onclick=async()=>{
        if(busy)return;
        const value=input.value.trim();
        if(!value||[...value].length>500||value.includes('\0')){status(t.invalid,true);input.focus();return;}
        if(!confirm(t.confirmSuspend))return;
        lock(true);
        try{
          const saved=await api('/admin/api/learners/'+entry.id+'/suspend',{version:entry.version,reason:value});
          entry.version=saved.version;
          entry.status=saved.status;
          entry.suspensionReason=value;
          entry.hasActiveChannel=false;
          if(entry.privacyStatus==='accepted')entry.privacyStatus='revoked';
          entry.notices=['suspended',...(Array.isArray(entry.notices)?entry.notices.filter(n=>['pending_transfer','open_privacy_case','missing_email'].includes(n)):[])];
          if(currentData?.summary){
            currentData.summary.activeCount=Math.max(0,(currentData.summary.activeCount||0)-1);
            currentData.summary.suspendedCount=(currentData.summary.suspendedCount||0)+1;
            updateSummary(currentData.summary);
          }
          closePanel();
          populateLearnerRow(tr,entry,tbody);
          status(t.saved);
        }catch(e){failure(e);}finally{lock(false);}
      };
      btns.append(submit,cancel);fields.append(btns);actionCell.append(fields);actionRow.append(actionCell);
      if(typeof tr.after==='function'){tr.after(actionRow);}
      else{
        const idx=tbody.children.indexOf(tr);
        if(idx>=0&&idx<tbody.children.length-1)tbody.children.splice(idx+1,0,actionRow);
        else tbody.append(actionRow);
      }
      input.focus();
    };
    actionTd.append(open);
  }else{
    actionTd.append(node('span',t.inactive,'muted'));
  }
  tr.append(actionTd);
};
const render=data=>{
  currentData=data;
  total=data.total||0;
  $('learner-entries').replaceChildren();
  closePanel();
  if(c.kind==='shared'){
    if(!data.entries.length)$('learner-entries').append(node('p',t.empty));
    for(const entry of data.entries){
      const card=node('article');
      card.append(node('h2',entry.alias+' · '+entry.date),node('p',entry.methods.join('、')),node('p',entry.practiceNote),node('p',entry.feelingTags.join('、')));
      $('learner-entries').append(card);
    }
    pager();
    return;
  }
  updateSummary(data.summary);
  syncRegions(data.regions);
  const wrap=node('div',undefined,'table-wrap'),tbl=node('table',undefined,'learner-table'),thead=node('thead'),headTr=node('tr'),tbody=node('tbody');
  for(const col of [d.colName,d.colEmail,d.colRegionPlatform,d.colStatusConsent,d.colCheckin,d.colNotices,d.colActions]){
    const th=node('th',col);th.setAttribute('scope','col');headTr.append(th);
  }
  thead.append(headTr);
  if(!data.entries.length){
    const emptyTr=node('tr'),emptyTd=node('td',t.empty,'muted');
    emptyTd.setAttribute('colspan','7');
    emptyTr.append(emptyTd);
    tbody.append(emptyTr);
  }else{
    for(const entry of data.entries){
      const tr=node('tr');
      populateLearnerRow(tr,entry,tbody);
      tbody.append(tr);
    }
  }
  tbl.append(thead,tbody);
  wrap.append(tbl);
  $('learner-entries').append(wrap);
  pager();
};
const learnerQueryParams=()=>new URLSearchParams({
  page:String(page),
  limit:String(limit),
  q,
  status:statusFilter,
  attention:attentionFilter,
  platform:platformFilter,
  region:regionFilter,
  sort:sortBy,
  lang:c.locale
});
const appendInlineMarkdown=(parent,text)=>{
  const appendBold=(target,seg)=>{
    const parts=seg.split(/(\*\*[^*\n]+\*\*)/g);
    for(const part of parts){
      if(part.startsWith('**')&&part.endsWith('**')&&part.length>4)target.append(node('strong',part.slice(2,-2)));
      else if(part)target.append(part);
    }
  };
  let last=0;
  for(const match of text.matchAll(/\[([^\]\n]+)\]\(([^)\s]+)\)/g)){
    const idx=match.index??0;
    if(idx>last)appendBold(parent,text.slice(last,idx));
    const href=match[2];
    if(/^(https:\/\/[^\s<>]+|mailto:[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+|#[a-z0-9-]+)$/i.test(href)){
      const a=node('a');a.setAttribute('href',href);appendBold(a,match[1]);parent.append(a);
    }else{
      appendBold(parent,match[0]);
    }
    last=idx+match[0].length;
  }
  if(last<text.length)appendBold(parent,text.slice(last));
};
const renderPolicyPreview=()=>{
  const box=$('policy-preview');
  if(!box)return;
  const md=previewLang==='en'?($('policy-content-en')?.value??savedEn):($('policy-content-zh')?.value??savedZh);
  if(!md)return;
  box.replaceChildren();
  for(const rawBlock of md.trim().split(/\n\s*\n/)){
    const block=rawBlock.trim();
    const h=/^(#{1,3}) (.+?)(?:\s+\{#([a-z0-9-]+)\})?$/.exec(block);
    if(h){
      const el=node('h'+h[1].length);
      if(h[3])el.setAttribute('id',h[3]);
      appendInlineMarkdown(el,h[2]);
      box.append(el);
      continue;
    }
    const lines=block.split('\n');
    if(lines.every(l=>l.startsWith('- '))){
      const ul=node('ul');
      for(const l of lines){const li=node('li');appendInlineMarkdown(li,l.slice(2));ul.append(li);}
      box.append(ul);
      continue;
    }
    if(lines.every(l=>/^\d+\.\s+/.test(l))){
      const ol=node('ol');
      for(const l of lines){const li=node('li');appendInlineMarkdown(li,l.replace(/^\d+\.\s+/,''));ol.append(li);}
      box.append(ol);
      continue;
    }
    const pEl=node('p');
    lines.forEach((l,i)=>{if(i>0)pEl.append(node('br'));appendInlineMarkdown(pEl,l);});
    box.append(pEl);
  }
  if($('policy-preview-zh'))$('policy-preview-zh').setAttribute('aria-pressed',String(previewLang!=='en'));
  if($('policy-preview-en'))$('policy-preview-en').setAttribute('aria-pressed',String(previewLang==='en'));
};
const applyPolicyData=data=>{
  policyVersion=data.version||c.version;
  policyHash=data.hash||c.hash;
  policyActive=!!data.active;
  savedZh=data.contentZhTw??'';
  savedEn=data.contentEn??'';
  if($('policy-version'))$('policy-version').textContent=policyVersion;
  if($('policy-state-badge')){
    $('policy-state-badge').textContent=policyActive?t.published:t.draft;
    $('policy-state-badge').className='learner-badge '+(policyActive?'learner-badge-ok':'learner-badge-warn');
  }
  if($('policy-updated'))$('policy-updated').textContent=data.updatedAt?String(data.updatedAt).replace('T',' ').slice(0,19):'—';
  if($('policy-content-zh'))$('policy-content-zh').value=savedZh;
  if($('policy-content-en'))$('policy-content-en').value=savedEn;
  $('policy-publish').disabled=policyActive;
  renderPolicyPreview();
  status(policyActive?t.published:t.draft);
};
const load=async()=>{
  const own=++generation;lock(true);status(t.loading);
  try{
    const data=await api(
      c.kind==='privacy'?'/admin/api/privacy-policy':c.kind==='shared'?'/admin/api/shared-journal?lang='+c.locale+'&page='+page:'/admin/api/learners?'+learnerQueryParams()
    );
    if(own!==generation)return;
    if(c.kind==='privacy'){applyPolicyData(data);}
    else{render(data);status('');}
  }catch(e){if(own===generation)failure(e);}
  finally{if(own===generation)lock(false);}
};
$('learner-reload').onclick=()=>{if(mayDiscard())load();};
if(c.kind==='privacy'){
  if($('policy-preview-zh'))$('policy-preview-zh').onclick=()=>{previewLang='zh_TW';renderPolicyPreview();};
  if($('policy-preview-en'))$('policy-preview-en').onclick=()=>{previewLang='en';renderPolicyPreview();};
  if($('policy-content-zh'))$('policy-content-zh').oninput=()=>{if(previewLang!=='en')renderPolicyPreview();};
  if($('policy-content-en'))$('policy-content-en').oninput=()=>{if(previewLang==='en')renderPolicyPreview();};
  if($('policy-revert'))$('policy-revert').onclick=()=>{
    if(!dirty()||confirm(t.discard)){
      if($('policy-content-zh'))$('policy-content-zh').value=savedZh;
      if($('policy-content-en'))$('policy-content-en').value=savedEn;
      if($('policy-edit-reason'))$('policy-edit-reason').value='';
      renderPolicyPreview();
    }
  };
  if($('policy-save'))$('policy-save').onclick=async()=>{
    if(busy)return;
    const zh=$('policy-content-zh')?.value??'',en=$('policy-content-en')?.value??'',reasonInput=$('policy-edit-reason'),reasonVal=reasonInput?.value.trim()??'';
    if(!zh.trim()||zh.trim().length>50000||zh.includes('\0')||!en.trim()||en.trim().length>50000||en.includes('\0')||!reasonVal||[...reasonVal].length>500||reasonVal.includes('\0')){
      status(t.invalid,true);return;
    }
    if(policyActive&&!confirm(pe.confirmSaveActive))return;
    lock(true);
    try{
      const saved=await api('/admin/api/privacy-policy',{version:policyVersion,expectedHash:policyHash,contentZhTw:zh,contentEn:en,reason:reasonVal});
      if(reasonInput)reasonInput.value='';
      applyPolicyData(saved);
      status(t.saved);
    }catch(e){failure(e);}finally{lock(false);}
  };
  $('policy-publish').onclick=async()=>{
    if(busy)return;
    if(policyContentDirty()){status(pe.saveBeforePublish,true);return;}
    const input=$('policy-reason'),value=input.value.trim();
    if(!value||[...value].length>500||value.includes('\0')){status(t.invalid,true);return;}
    if(!confirm(t.confirmPublish))return;
    lock(true);
    try{await api('/admin/api/privacy-policy/publish',{version:policyVersion,hash:policyHash,reason:value});input.value='';policyActive=true;if($('policy-state-badge')){$('policy-state-badge').textContent=t.published;$('policy-state-badge').className='learner-badge learner-badge-ok';}$('policy-publish').disabled=true;status(t.published);}
    catch(e){failure(e);}finally{lock(false);}
  };
}else{
  $('learner-prev').onclick=()=>{if(page>1&&mayDiscard()){page--;load();}};
  $('learner-next').onclick=()=>{if(mayDiscard()){page++;load();}};
  if(c.kind==='learners'){
    const syncFilterControls=()=>{
      $('learner-query').value=q;
      $('learner-status').value=statusFilter;
      $('learner-attention').value=attentionFilter;
      $('learner-platform').value=platformFilter;
      if($('learner-region'))$('learner-region').value=regionFilter;
      $('learner-sort').value=sortBy;
      $('learner-limit').value=String(limit);
    };
    const applyFromControls=()=>{
      q=$('learner-query').value.trim();
      statusFilter=$('learner-status').value||'all';
      attentionFilter=$('learner-attention').value||'all';
      platformFilter=$('learner-platform').value||'';
      regionFilter=$('learner-region')?$('learner-region').value||'':'';
      sortBy=$('learner-sort').value||'attention';
      limit=Number($('learner-limit').value)||50;
      page=1;
      load();
    };
    $('learner-filter').onsubmit=e=>{e.preventDefault();if(!mayDiscard())return;applyFromControls();};
    for(const id of ['learner-status','learner-attention','learner-platform','learner-region','learner-sort','learner-limit']){
      if($(id))$(id).onchange=()=>{if(!mayDiscard()){syncFilterControls();return;}applyFromControls();};
    }
    $('learner-reset').onclick=()=>{
      if(!mayDiscard())return;
      $('learner-query').value='';
      $('learner-status').value='all';
      $('learner-attention').value='all';
      $('learner-platform').value='';
      if($('learner-region'))$('learner-region').value='';
      $('learner-sort').value='attention';
      $('learner-limit').value='50';
      applyFromControls();
    };
    $('kpi-attention-filter').onclick=()=>{
      if(!mayDiscard())return;
      const next=attentionFilter==='attention'?'all':'attention';
      $('learner-attention').value=next;
      applyFromControls();
    };
  }
}
load();})();
`;
