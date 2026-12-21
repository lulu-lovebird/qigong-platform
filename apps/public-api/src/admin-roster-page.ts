import { renderAdminShell } from './admin-dashboard.js';
import type { AdminLocale } from './admin-locale.js';
import { supportedCountryPhoneRules } from './phone-e164.js';

export interface AdminRosterText {
  readonly upload: string;
  readonly format: string;
  readonly list: string;
  readonly filter: string;
  readonly name: string;
  readonly phone: string;
  readonly action: string;
  readonly intro: string;
  readonly regionLabel: string;
  readonly allRegions: string;
  readonly countryCodeLabel: string;
  readonly csvFileLabel: string;
  readonly downloadTemplate: string;
  readonly importButton: string;
  readonly importing: string;
  readonly approvedOnImport: string;
  readonly importDone: string;
  readonly importPartial: string;
  readonly importFailed: string;
  readonly noFileSelected: string;
  readonly rowErrorsHeading: string;
  readonly queryPlaceholder: string;
  readonly searchButton: string;
  readonly reloadButton: string;
  readonly empty: string;
  readonly deleteButton: string;
  readonly confirmDelete: string;
  readonly deleted: string;
  readonly loading: string;
  readonly failed: string;
  readonly previous: string;
  readonly next: string;
  readonly classLabel: string;
  readonly globalScopeLabel: string;
  readonly errorReasons: Readonly<Record<string, string>>;
}

export const adminRosterTexts = (locale: AdminLocale): AdminRosterText => {
  if (locale === 'en') {
    return {
      upload: 'Import CSV',
      format: 'Format',
      list: 'Imported roster',
      filter: 'Filter by region',
      name: 'Name',
      phone: 'Phone',
      action: 'Action',
      countryCodeLabel: 'Default dial code',
      csvFileLabel: 'Roster file',
      downloadTemplate: 'Template',
      importButton: 'Import',
      intro:
        'Columns: name, phone, email, class. Supply a phone or email. The default dial code applies to local numbers. Import rechecks pending applications; only unique eligible matches are approved.',
      regionLabel: 'Target region',
      allRegions: 'All regions (Global)',
      importing: 'Importing…',
      approvedOnImport: 'Pending applications automatically approved: {count}.',
      importDone: 'Import completed: {imported} of {total} rows imported.',
      importPartial: 'Imported {imported} rows; {errors} rows skipped due to validation errors.',
      importFailed: 'Import failed. Please check the CSV format and try again.',
      noFileSelected: 'Please select a CSV file first.',
      rowErrorsHeading: 'Skipped rows',
      queryPlaceholder: 'Search name, phone, email, or class',
      searchButton: 'Search',
      reloadButton: 'Reload',
      empty: 'No roster entries found.',
      deleteButton: 'Delete',
      confirmDelete: 'Delete this roster entry?',
      deleted: 'Roster entry deleted.',
      loading: 'Loading…',
      failed: 'Operation failed. Please try again.',
      previous: 'Previous',
      next: 'Next',
      classLabel: 'Class',
      globalScopeLabel: 'All regions',
      errorReasons: {
        empty_csv: 'CSV file is empty',
        missing_required_headers: 'Missing required headers (name, phone, email, class)',
        invalid_name: 'Invalid name',
        invalid_phone: 'Invalid phone number',
        invalid_email: 'Invalid email address',
        missing_phone_and_email: 'Phone and email cannot both be empty',
        invalid_class: 'Invalid class name'
      }
    };
  }
  if (locale === 'zh_CN') {
    return {
      upload: '汇入 CSV',
      format: '格式说明',
      list: '已汇入名单',
      filter: '按地区筛选',
      name: '学员姓名',
      phone: '电话',
      action: '操作',
      countryCodeLabel: '预设国码',
      csvFileLabel: '名单档案',
      downloadTemplate: '下载范例',
      importButton: '汇入名单',
      intro:
        '栏位：姓名（name）、电话（phone）、Email（email）、班别（class）。电话和 Email 至少填一项。电话未含国码时套用预设国码。汇入后重新比对待审核申请，仅自动核准唯一符合资格者。',
      regionLabel: '适用地区',
      allRegions: '全部地区（全域）',
      importing: '汇入中…',
      approvedOnImport: '已自动核准 {count} 笔待审核申请。',
      importDone: '汇入完成：共处理 {total} 笔，成功汇入 {imported} 笔。',
      importPartial: '成功汇入 {imported} 笔，另有 {errors} 笔因格式错误略过。',
      importFailed: '汇入失败，请确认 CSV 格式后重试。',
      noFileSelected: '请先选择要上传的 CSV 档案。',
      rowErrorsHeading: '格式错误明细',
      queryPlaceholder: '搜寻姓名、电话、Email 或班别',
      searchButton: '搜寻',
      reloadButton: '重新载入',
      empty: '目前尚无已汇入的学员名单。',
      deleteButton: '删除',
      confirmDelete: '确定要删除这笔学员名单吗？',
      deleted: '已删除名单资料。',
      loading: '载入中…',
      failed: '操作失败，请稍后再试。',
      previous: '上一页',
      next: '下一页',
      classLabel: '班别',
      globalScopeLabel: '全部地区',
      errorReasons: {
        empty_csv: 'CSV 内容为空',
        missing_required_headers:
          '缺少必要栏位标题（name / phone / email / class 或 姓名 / 电话 / email / 班别）',
        invalid_name: '姓名格式错误',
        invalid_phone: '电话格式错误',
        invalid_email: 'Email 格式错误',
        missing_phone_and_email: '电话与 Email 不可同时为空白',
        invalid_class: '班别格式错误'
      }
    };
  }
  return {
    upload: '匯入 CSV',
    format: '格式說明',
    list: '已匯入名單',
    filter: '依地區篩選',
    name: '學員姓名',
    phone: '電話',
    action: '操作',
    countryCodeLabel: '預設國碼',
    csvFileLabel: '名單檔案',
    downloadTemplate: '下載範例',
    importButton: '匯入名單',
    intro:
      '欄位：姓名（name）、電話（phone）、Email（email）、班別（class）。電話和 Email 至少填一項。電話未含國碼時套用預設國碼。匯入後重新比對待審申請，僅自動核准唯一符合資格者。',
    regionLabel: '適用地區',
    allRegions: '全部地區（全域）',
    importing: '匯入中…',
    approvedOnImport: '已自動核准 {count} 筆待審核申請。',
    importDone: '匯入完成：共處理 {total} 筆，成功匯入 {imported} 筆。',
    importPartial: '成功匯入 {imported} 筆，另有 {errors} 筆因格式錯誤略過。',
    importFailed: '匯入失敗，請確認 CSV 格式後重試。',
    noFileSelected: '請先選擇要上傳的 CSV 檔案。',
    rowErrorsHeading: '格式錯誤明細',
    queryPlaceholder: '搜尋姓名、電話、Email 或班別',
    searchButton: '搜尋',
    reloadButton: '重新載入',
    empty: '目前尚無已匯入的學員名單。',
    deleteButton: '刪除',
    confirmDelete: '確定要刪除這筆學員名單嗎？',
    deleted: '已刪除名單資料。',
    loading: '載入中…',
    failed: '操作失敗，請稍後再試。',
    previous: '上一頁',
    next: '下一頁',
    classLabel: '班別',
    globalScopeLabel: '全部地區',
    errorReasons: {
      empty_csv: 'CSV 內容為空',
      missing_required_headers:
        '缺少必要欄位標題（name / phone / email / class 或 姓名 / 電話 / email / 班別）',
      invalid_name: '姓名格式錯誤',
      invalid_phone: '電話格式錯誤',
      invalid_email: 'Email 格式錯誤',
      missing_phone_and_email: '電話與 Email 不可同時為空白',
      invalid_class: '班別格式錯誤'
    }
  };
};

export const renderAdminRosterPage = (locale: AdminLocale, canManageAdmins: boolean) => {
  const t = adminRosterTexts(locale);
  const countryOptions = Object.values(supportedCountryPhoneRules)
    .map((rule) => {
      const label =
        locale === 'en' ? rule.labelEn : locale === 'zh_CN' ? rule.labelZhCn : rule.labelZhTw;
      return `<option value="${rule.countryCode}">${label}</option>`;
    })
    .join('');

  const content = `
    <div class="roster-ui">
    <section class="roster-box">
      <div class="roster-bar">
        <strong>${t.upload}</strong>
        <div class="roster-links">
          <button id="roster-template-btn" type="button">${t.downloadTemplate}</button>
          <button id="roster-help" aria-expanded="false" aria-controls="roster-format">${t.format}</button>
          <button id="roster-toggle" aria-expanded="true" aria-controls="roster-upload-form" aria-label="${t.upload}"></button>
        </div>
      </div>
      <form id="roster-upload-form">
        <div id="roster-region-wrap" hidden><label>${t.regionLabel}<select id="roster-region"></select></label></div>
        <label>${t.countryCodeLabel}<select id="roster-country-code">${countryOptions}</select></label>
        <label class="roster-file">${t.csvFileLabel}<input id="roster-file" type="file" accept=".csv,text/csv"></label>
        <button id="roster-import-btn" type="submit">${t.importButton}</button>
      </form>
      <p id="roster-format" hidden>${t.intro}</p>
      <p id="status" role="status" aria-live="polite"></p>
      <div id="roster-import-errors" hidden></div>
    </section>
    <section class="roster-box">
      <div class="roster-bar">
        <div><strong>${t.list}</strong> <output id="roster-count"></output></div>
        <form id="roster-filter">
          <select id="roster-scope" aria-label="${t.filter}" hidden><option value="">${t.globalScopeLabel}</option></select>
          <input id="roster-query" type="search" maxlength="100" aria-label="${t.queryPlaceholder}" placeholder="${t.queryPlaceholder}">
          <button id="roster-search-btn" type="submit" class="secondary">${t.searchButton}</button>
          <button id="roster-reload" type="button" class="secondary" title="${t.reloadButton}" aria-label="${t.reloadButton}">↻</button>
        </form>
      </div>
      <div class="roster-row roster-head"><span>${t.name}</span><span>${t.phone}</span><span>Email</span><span>${t.classLabel}</span><span>${t.regionLabel}</span><span>${t.action}</span></div>
      <div id="roster-entries"></div>
      <div class="roster-bar">
        <span id="roster-range"></span>
        <div class="roster-links">
          <button id="roster-prev" type="button" class="secondary">${t.previous}</button>
          <span id="roster-page"></span>
          <button id="roster-next" type="button" class="secondary">${t.next}</button>
        </div>
      </div>
    </section>
    </div>
    <style>
      .roster-ui{container-type:inline-size}
      .roster-ui [hidden]{display:none!important}
      .roster-box{background:white;border:1px solid #dce5ec;border-radius:9px;margin-bottom:14px}
      .roster-bar,.roster-links,#roster-filter{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
      .roster-bar{justify-content:space-between;padding:9px 14px}
      .roster-bar strong{font-size:1rem}
      .roster-ui button.secondary,.roster-ui input,.roster-ui select{border-color:#bbcdd9}
      .roster-ui button:not(.secondary):not(#roster-import-btn){border:0;background:transparent;color:#1c647e;font-size:.8125rem;padding-inline:5px}
      .roster-ui button:not(:disabled):hover{text-decoration:underline}
      #roster-toggle:before{content:'⌃';font-size:1rem}
      #roster-toggle[aria-expanded=false]:before{content:'⌄'}
      #roster-upload-form{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1.7fr) auto;align-items:end;gap:10px;padding:0 14px 14px}
      #roster-upload-form:has([hidden]){grid-template-columns:minmax(0,1fr) minmax(0,1.7fr) auto}
      #roster-upload-form :is(input,select){width:100%}
      #roster-import-btn{background:#075978;border-color:#075978;padding-inline:14px}
      #roster-file::file-selector-button{border:0;border-right:1px solid #cad8df;background:white;color:#185c77;padding-right:9px;cursor:pointer}
      #roster-format,#roster-import-errors,#status:not(:empty),#roster-entries>p{margin:0 14px 12px;overflow-wrap:anywhere}
      #roster-import-errors{color:#991b1b}
      .roster-ui #status:not(:empty)[data-error=false]{padding:7px 10px;background:#eaf7ef;color:#205d43;border-radius:5px}
      #roster-count:not(:empty),.roster-region-tag{font-size:.8125rem;border-radius:5px;padding:2px 7px;background:#edf4f9;color:#215772}
      #roster-filter{flex:0 1 490px}
      #roster-scope{max-width:30%}
      #roster-query{flex:1;min-width:80px}
      .roster-row{display:grid;grid-template-columns:1.1fr 1fr 1.75fr 1fr .85fr 56px;align-items:center;gap:10px;padding:3px 14px;border-top:1px solid #e7edf1;overflow-wrap:anywhere;font-size:.8125rem}
      .roster-row:hover{background:#f6fafc}
      .roster-row b{font-size:.875rem}
      .roster-region-tag{justify-self:start}
      .roster-ui .roster-row button:not(.secondary):not(#roster-import-btn){color:#a13939}
      .roster-head{background:#eef4f8;min-height:34px;color:#4a6576;font-weight:600}
      .roster-head span:last-child{text-align:center}
      #roster-entries+.roster-bar{border-top:1px solid #e7edf1;font-size:.8125rem}
      @container(max-width:800px){
        #roster-filter{flex:1 1 330px}
        #roster-upload-form{gap:6px}
        .roster-head{display:none}
        #roster-entries .roster-row{grid-template-columns:minmax(7rem,auto) minmax(0,1fr) minmax(0,auto) 52px;grid-template-areas:'name class region del' 'phone email email del';gap:2px 9px;padding:5px 12px}
        .roster-row b{grid-area:name}
        .roster-row span:nth-child(2){grid-area:phone}
        .roster-row span:nth-child(3){grid-area:email;color:#496278}
        .roster-row span:nth-child(4){grid-area:class}
        .roster-region-tag{grid-area:region}
        .roster-row button{grid-area:del}
      }
      @container(max-width:560px){
        .roster-bar{padding:6px 9px}
        #roster-upload-form,#roster-upload-form:has([hidden]){grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:7px;padding:0 10px 10px}
        #roster-region-wrap,#roster-upload-form .roster-file{grid-column:1/3}
        #roster-upload-form:has([hidden]) label:not(.roster-file){grid-column:1/-1}
        #roster-upload-form>label:not(.roster-file){max-width:8rem}
        #roster-import-btn{padding-inline:9px}
        #roster-entries .roster-row{grid-template-columns:minmax(0,1fr) minmax(0,auto) 48px;grid-template-areas:'name region del' 'phone class del' 'email email del';gap:2px 5px}
        .roster-ui button{min-height:44px}
        #roster-filter{flex-basis:100%}
      }
    </style>
  `;

  return renderAdminShell(
    'learnerRoster',
    content,
    'const rosterConfig=' +
      JSON.stringify({ locale }).replaceAll('<', '\\u003c') +
      ',rosterUI=' +
      JSON.stringify(t).replaceAll('<', '\\u003c') +
      ';' +
      adminRosterScript,
    locale,
    canManageAdmins
  );
};

export const adminRosterScript = String.raw`
(()=>{
  const $=id=>document.getElementById(id),c=rosterConfig,t=rosterUI;
  let page=1,total=0,q='',busy=false,readBusy=false,writeLocked=false,capReady=false,hasGlobalScope=false,generation=0,readController=null;
  const node=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
  const isAbortError=err=>Boolean(err&&typeof err==='object'&&err.name==='AbortError');
  const status=(text,error=false)=>{$('status').textContent=text;$('status').dataset.error=String(error);};
  const csrf=()=>document.cookie.split('; ').find(x=>x.startsWith('__Host-qigong-admin-csrf='))?.split('=')[1]||'';
  const regionToCode=code=>{
    if(code==='tw-general')return '+886';
    if(code==='hk-general')return '+852';
    if(code==='my-general')return '+60';
    if(code==='sg-general')return '+65';
    return null;
  };
  const scope=$('roster-scope');
  const toggle=(button,content)=>{
    $(button).onclick=()=>{
      const panel=$(content);
      panel.hidden=!panel.hidden;
      $(button).setAttribute('aria-expanded',String(!panel.hidden));
    };
  };
  toggle('roster-toggle','roster-upload-form');
  toggle('roster-help','roster-format');
  const pager=()=>{
    $('roster-count').textContent=capReady?String(total):'';
    $('roster-range').textContent=capReady&&total>(page-1)*20?((page-1)*20+1)+'–'+Math.min(page*20,total)+' / '+total:'';
    const disabled=writeLocked||!capReady;
    $('roster-prev').disabled=disabled||page<=1;
    $('roster-next').disabled=disabled||page*20>=total;
    $('roster-page').textContent=page+' / '+Math.max(1,Math.ceil(total/20));
  };
  const syncLock=()=>{
    const locked=writeLocked||!capReady;
    busy=readBusy||locked;
    for(const id of ['roster-import-btn','roster-template-btn','roster-region','roster-country-code','roster-file'])
      if($(id))$(id).disabled=busy;
    scope.disabled=locked;
    for(const id of ['roster-reload','roster-search-btn','roster-query'])
      if($(id))$(id).disabled=locked;
    pager();
  };
  const api=async(path,opts={})=>{
    if(opts.signal?.aborted) throw abortedError();
    const headers={...(opts.body?{'content-type':'application/json','x-csrf-token':csrf()}:opts.method==='DELETE'?{'x-csrf-token':csrf()}:{})};
    let timer=null,timedOut=false,onAbort=null;
    const ctrl=typeof AbortController==='function'?new AbortController():null;
    if(ctrl){
      timer=setTimeout(()=>{timedOut=true;ctrl.abort();},30000);
      if(opts.signal&&typeof opts.signal.addEventListener==='function'){
        onAbort=()=>{ctrl.abort();};
        opts.signal.addEventListener('abort',onAbort,{once:true});
      }
    }
    const signal=ctrl?.signal||opts.signal;
    try{
      const r=await fetch(path,{method:opts.method||'GET',credentials:'same-origin',cache:'no-store',...(signal?{signal}:{}),headers,body:opts.body?JSON.stringify(opts.body):undefined}).catch(err=>{
        if(timedOut) throw new Error('roster_timeout');
        if(opts.signal?.aborted) throw abortedError();
        throw err;
      });
      if(timedOut) throw new Error('roster_timeout');
      if(opts.signal?.aborted) throw abortedError();
      if(r.status===401||r.status===403){
        if(r.body&&typeof r.body.cancel==='function'){try{void r.body.cancel().catch(()=>{});}catch{}}
        const e=new Error(r.status===401?'unauthenticated':'roster_access_denied');
        e.status=r.status;
        throw e;
      }
      const data=await r.json().catch(err=>{
        if(timedOut) throw new Error('roster_timeout');
        if(opts.signal?.aborted) throw abortedError();
        if(isAbortError(err)) throw err;
        return {};
      });
      if(!r.ok){const e=new Error(data.error||'roster_error');e.status=r.status;e.data=data;throw e;}
      return data;
    }finally{
      if(timer!==null)clearTimeout(timer);
      if(opts.signal&&onAbort&&typeof opts.signal.removeEventListener==='function')opts.signal.removeEventListener('abort',onAbort);
    }
  };
  const abortedError=()=>{const e=new Error('Aborted');e.name='AbortError';return e;};
  const revokeAccess=msg=>{
    capReady=false;
    hasGlobalScope=false;
    ++generation;
    if(readController){try{readController.abort();}catch{} readController=null;}
    $('roster-region').replaceChildren();
    scope.replaceChildren();scope.hidden=true;total=0;page=1;
    $('roster-entries').replaceChildren();
    $('roster-import-errors').hidden=true;
    $('roster-import-errors').replaceChildren();
    status(msg,true);
    syncLock();
  };
  const loadCapabilities=async()=>{
    capReady=false;
    syncLock();
    try{
      const cap=await api('/admin/api/learner-roster/capabilities');
      if(!cap||cap.canImportRoster===false) throw new Error('roster_access_denied');
      hasGlobalScope=Boolean(cap.hasGlobalScope);
      const regions=Array.isArray(cap.regions)?cap.regions:[];
      if(!hasGlobalScope&&!regions.length) throw new Error('roster_access_denied');
      const select=$('roster-region');
      select.replaceChildren();
      if(hasGlobalScope){
        const allOpt=node('option',t.allRegions);
        allOpt.value='';
        select.append(allOpt);
      }
      scope.hidden=!cap.canFilterRegion||!regions.length;
      for(const reg of regions){
        const label=c.locale==='en'?reg.nameEn:reg.nameZhTw;
        const opt=node('option',label+' ('+reg.code+')');
        opt.value=reg.code;
        select.append(opt);
        if(!scope.hidden){const filter=node('option',label);filter.value=reg.code;scope.append(filter);}
      }
      $('roster-region-wrap').hidden=select.options.length<=1;
      const mapped=regionToCode(select.value);
      if(mapped)$('roster-country-code').value=mapped;
      select.onchange=()=>{
        const nextCode=regionToCode(select.value);
        if(nextCode)$('roster-country-code').value=nextCode;
      };
      capReady=true;
      syncLock();
      return true;
    }catch{
      capReady=false;
      hasGlobalScope=false;
      $('roster-region').replaceChildren();
      $('roster-entries').replaceChildren();
      syncLock();
      status(t.failed,true);
      return false;
    }
  };
  const render=data=>{
    total=data.total||0;
    const container=$('roster-entries');
    container.replaceChildren();
    if(!data.entries||!data.entries.length){
      container.append(node('p',t.empty));
      pager();
      return;
    }
    for(const entry of data.entries){
      const card=node('div');card.className='roster-row';
      card.append(node('b',entry.name));
      const regionLabel=entry.regionCode?(c.locale==='en'?entry.regionNameEn:entry.regionNameZhTw):t.globalScopeLabel;
      const tag=node('span',regionLabel);tag.className='roster-region-tag';
      card.append(node('span',entry.phone||'—'),node('span',entry.email||'—'),node('span',entry.className),tag);
      const del=node('button',t.deleteButton);
      del.type='button';
      del.title=t.deleteButton+' · '+entry.name;
      del.onclick=async()=>{
        if(busy||writeLocked||!capReady||!confirm(t.confirmDelete+' '+entry.name))return;
        writeLocked=true;
        syncLock();
        try{
          await api('/admin/api/learner-roster/'+encodeURIComponent(entry.id),{method:'DELETE'});
          if(page>1&&total===(page-1)*20+1)page--;
          await load(t.deleted);
        }catch(err){
          if(err?.status===401||err?.status===403){revokeAccess(t.failed);return;}
          status(t.failed,true);
        }finally{
          writeLocked=false;
          syncLock();
        }
      };
      card.append(del);
      container.append(card);
    }
    pager();
  };
  const load=async(successMessage='')=>{
    if(!capReady)return;
    const own=++generation;
    if(readController){try{readController.abort();}catch{}}
    readController=typeof AbortController==='function'?new AbortController():null;
    readBusy=true;
    syncLock();
    status(t.loading);
    try{
      const params=new URLSearchParams({page:String(page),q});
      if(!scope.hidden&&scope.value)params.set('region',scope.value);
      const data=await api('/admin/api/learner-roster?'+params,{signal:readController?.signal});
      if(own!==generation||!capReady)return;
      render(data);
      status(successMessage);
    }catch(err){
      if(isAbortError(err)||own!==generation)return;
      if(err?.status===401||err?.status===403){revokeAccess(t.failed);return;}
      $('roster-entries').replaceChildren();total=0;page=1;
      status(t.failed,true);
    }finally{
      if(own===generation){readBusy=false;syncLock();}
    }
  };
  $('roster-template-btn').onclick=()=>{
    const sample='\uFEFFname,phone,email,class\r\n王小明,0912345678,ming@example.com,大雁初級班\r\n';
    const blob=new Blob([sample],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;a.download='learner-roster-template.csv';a.click();
    URL.revokeObjectURL(url);
  };
  $('roster-upload-form').onsubmit=async e=>{
    e.preventDefault();
    if(busy||writeLocked||!capReady)return;
    const fileInput=$('roster-file');
    const file=fileInput.files&&fileInput.files[0];
    if(!file){status(t.noFileSelected,true);return;}
    const regionCode=$('roster-region').value||null;
    if(!hasGlobalScope&&!regionCode){status(t.importFailed,true);return;}
    writeLocked=true;
    syncLock();
    status(t.importing);
    $('roster-import-errors').hidden=true;
    $('roster-import-errors').replaceChildren();
    try{
      const csvText=await file.text();
      const defaultCountryCode=$('roster-country-code').value||'+886';
      const res=await api('/admin/api/learner-roster/import',{method:'POST',body:{csvText,regionCode,defaultCountryCode}});
      const errList=res.errors||[];
      const summary=(errList.length?t.importPartial:t.importDone).replace('{imported}',String(res.importedCount)).replace('{total}',String(res.totalRows)).replace('{errors}',String(errList.length))
        +(Number.isInteger(res.autoApprovedCount)?' '+t.approvedOnImport.replace('{count}',String(res.autoApprovedCount)):'');
      if(errList.length){
        const heading=node('strong',t.rowErrorsHeading);
        const ul=node('ul');
        for(const item of errList.slice(0,50)){
          const reasonText=t.errorReasons[item.reason]||item.reason;
          ul.append(node('li','Row '+item.row+': '+reasonText));
        }
        $('roster-import-errors').append(heading,ul);
        $('roster-import-errors').hidden=false;
      }
      fileInput.value='';
      page=1;
      await load(summary);
    }catch(err){
      if(err?.status===401||err?.status===403){revokeAccess(t.importFailed);return;}
      const errList=err?.data?.errors;
      if(Array.isArray(errList)&&errList.length){
        const heading=node('strong',t.rowErrorsHeading);
        const ul=node('ul');
        for(const item of errList.slice(0,50)){
          const reasonText=t.errorReasons[item.reason]||item.reason;
          ul.append(node('li','Row '+item.row+': '+reasonText));
        }
        $('roster-import-errors').append(heading,ul);
        $('roster-import-errors').hidden=false;
      }
      status(t.importFailed,true);
    }finally{
      writeLocked=false;
      syncLock();
    }
  };
  $('roster-reload').onclick=()=>{if(!writeLocked&&capReady)void load();};
  $('roster-prev').onclick=()=>{if(!writeLocked&&capReady&&page>1){page--;void load();}};
  $('roster-next').onclick=()=>{if(!writeLocked&&capReady){page++;void load();}};
  scope.onchange=()=>{if(!writeLocked&&capReady){q=$('roster-query').value.trim();page=1;void load();}};
  $('roster-filter').onsubmit=e=>{e.preventDefault();if(writeLocked||!capReady)return;q=$('roster-query').value.trim();page=1;void load();};
  void loadCapabilities().then(ok=>{if(ok)void load();});
})();
`;
