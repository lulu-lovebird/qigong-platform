import { renderAdminShell } from './admin-dashboard.js';
import { adminLocaleScript, adminTexts, type AdminLocale } from './admin-locale.js';

export const renderReviewPage = (locale: AdminLocale = 'zh_TW', canManageAdmins = false) => {
  const text = adminTexts(locale);
  return renderAdminShell(
    'review',
    `  <div class="review-tools">
  <div class="actions">
    <button type="button" id="show-pending" aria-pressed="true">${text.reviewPending}</button>
    <button type="button" id="show-rejected" aria-pressed="false">${text.reviewRejected}</button>
  </div>
  <form id="review-search" class="actions" autocomplete="off">
    <input id="review-query" type="search" maxlength="254" placeholder="${text.reviewQuery}" aria-label="${text.reviewQuery}">
    <button type="submit">${text.reviewSearch}</button>
  </form></div>
  <div class="review-summary">
  <p id="status" role="status" aria-live="polite">${text.loading}</p>
  <div id="review-batch"><div class="batch">
    <label><input id="select-all" type="checkbox"> ${text.selectAll}</label>
    <button id="approve-selected" type="button" disabled>${text.approveSelected.replace('{count}', '0')}</button>
  </div></div></div>
  <main id="applications"></main>
  <div class="actions"><button type="button" id="review-prev">${text.previous}</button>
  <span id="review-page"></span><button type="button" id="review-next">${text.next}</button></div>
`,
    `
    ${adminLocaleScript(locale)}
    const list = document.getElementById('applications');
    const status = document.getElementById('status');
    const selectAll = document.getElementById('select-all');
    const approveSelected = document.getElementById('approve-selected');
    const selections = new Map(), revisions = new Map();
    let rejected=false,page=1,query='',loading=false,writing=false;
    const el=id=>document.getElementById(id);
    function navigate(showRejected,number,search){
      if(loading||writing)return;
      rejected=showRejected;page=number;query=search;
      return load().catch(error=>{status.textContent=localizedFailure(error,t.applicationsFailed);});
    }
    el('show-pending').addEventListener('click',()=>navigate(false,1,query));
    el('show-rejected').addEventListener('click',()=>navigate(true,1,query));
    el('review-search').addEventListener('submit',event=>{event.preventDefault();return navigate(rejected,1,el('review-query').value.trim());});
    el('review-prev').addEventListener('click',()=>navigate(rejected,Math.max(1,page-1),query));
    el('review-next').addEventListener('click',()=>navigate(rejected,page+1,query));
    const csrf = () => document.cookie.split('; ').find(part => part.startsWith('__Host-qigong-admin-csrf='))?.split('=')[1];
    function updateSelection() {
      const checked = [...selections.values()].filter(box => box.checked).length;
      approveSelected.textContent = message('approveSelected',{count:checked});
      approveSelected.disabled = checked === 0;
      selectAll.checked = selections.size > 0 && checked === selections.size;
      selectAll.indeterminate = checked > 0 && checked < selections.size;
      selectAll.disabled = selections.size === 0;
    }
    selectAll.addEventListener('change', () => {
      for (const box of selections.values()) box.checked = selectAll.checked;
      updateSelection();
    });
    approveSelected.addEventListener('click', async () => {
      const ids = [...selections].filter(([, box]) => box.checked).map(([id]) => id);
      if (loading||writing||rejected||!ids.length || !confirm(message('batchConfirm',{count:ids.length}))) return;
      writing=true; approveSelected.disabled = true;
      status.textContent = t.batchProcessing;
      try {
        const response = await fetch('/admin/api/applications/batch-approve', {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() || '' },
          body: JSON.stringify({ ids, revisions:Object.fromEntries(ids.map(id=>[id,revisions.get(id)])) })
        }).catch(()=>{throw new Error(t.batchFailed);});
        if (response.status === 401) { if (!globalThis.__qigongLoginRedirect) { globalThis.__qigongLoginRedirect = true; location.assign('/admin/auth/login'); } return; }
        if (!response.ok) throw new Error(t.batchFailed);
        const { results } = await response.json().catch(()=>{throw new Error(t.batchFailed);});
        await load();
        const approved = results.filter(item => item.status === 'approved').length;
        const failed = results.filter(item => item.status !== 'approved');
        status.textContent = message('batchResult',{approved,failed:failed.length}) +
          (failed.length ? t.failedIds + failed.map(item => item.id + (locale === 'en' ? ' (' : '（') + (item.status === 'conflict' ? t.reviewConflict : t.unavailable) + (locale === 'en' ? ')' : '）')).join(t.listSeparator) : '');
      } catch (error) { status.textContent = localizedFailure(error,t.batchFailed); updateSelection(); } finally { writing=false; }
    });
    async function load() {
      loading=true;
      try {
      list.replaceChildren(); selections.clear(); revisions.clear();updateSelection();
      el('review-batch').hidden=rejected;
      for(const [id,active] of [['show-pending',!rejected],['show-rejected',rejected]]){
        el(id).setAttribute('aria-pressed',String(active));el(id).disabled=active;
      }
      el('review-prev').disabled=page===1;el('review-next').disabled=true;
      el('review-page').textContent=message('reviewPage',{page});status.textContent=t.loading;
      const path='/admin/api/applications?lang='+locale+'&status='+(rejected?'rejected':'pending')+'&page='+page;
      const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store',...(query?{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf()||''},body:JSON.stringify({query})}:{}) }).catch(()=>{throw new Error(t.applicationsFailed);});
      if (response.status === 401) { if (!globalThis.__qigongLoginRedirect) { globalThis.__qigongLoginRedirect = true; location.assign('/admin/auth/login'); } return; }
      if (!response.ok) throw new Error(t.applicationsFailed);
      const { applications,hasNext,regions=[] } = await response.json().catch(()=>{throw new Error(t.applicationsFailed);});
      el('review-next').disabled=!hasNext;
      status.textContent = applications.length ? message(rejected?'rejectedCount':'pendingCount',{count:applications.length}) : (rejected?t.noRejected:t.noApplications);
      for (const application of applications) {
        const card = document.createElement('article');
        const select = document.createElement('input');
        select.type = 'checkbox';
        select.className = 'select-application';
        select.setAttribute('aria-label', message('selectApplication',{name:application.learner_name || application.display_name || t.application}));
        select.addEventListener('change', updateSelection);
        if(!rejected){selections.set(application.id, select);revisions.set(application.id,application.revision);}
        const title = document.createElement('h2');
        const name = document.createElement(rejected?'span':'label');
        name.className = 'review-name';
        if(!rejected)name.append(select);
        const fullName = document.createElement('span');
        fullName.textContent = application.learner_name || application.display_name || t.noName;
        name.append(fullName);
        title.append(name);
        if(application.display_name && application.display_name !== fullName.textContent){
          const alias=document.createElement('small');
          alias.textContent='('+application.display_name+')';
          title.append(alias);
        }
        const meta = document.createElement('span');
        meta.className = 'meta';
        const platform = {line:'LINE',telegram:'Telegram',whatsapp:'WhatsApp'}[application.platform] || application.platform;
        const region=application.region_name || t.unassigned;
        meta.textContent=platform+' · '+region;
        title.append(meta);
        if(!rejected){
          const hints=new Map([['matched',t.rosterMatch],['ambiguous',t.rosterAmbiguous],['name_differs',t.rosterDifferent],['used',t.rosterUsed],['none',t.rosterNone]]);
          const hint=hints.get(application.roster_hint);
          if(hint){const label=document.createElement('small');label.textContent=hint;title.append(label);}
        }
        const applied=document.createElement('time');
        const date=new Date(application.created_at);
        applied.dateTime=application.created_at;
        applied.textContent=date.toLocaleString(locale.replace('_','-'),{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
        applied.title=message('applicationMeta',{platform,region,date:date.toLocaleString(locale.replace('_','-'))});
        const identity = document.createElement('div');
        identity.className='review-contact';
        for(const value of [application.website_email,application.phone_e164]){
          const contact=document.createElement('span');
          contact.textContent=value||t.notProvided;identity.append(contact);
        }
        card.append(title,identity,applied);
        const actions = document.createElement('div');
        actions.className = 'actions';
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.textContent = t.approve;
        const reason = document.createElement('input');
        reason.placeholder = t.rejectionPlaceholder;
        reason.setAttribute('aria-label', t.rejectionReason);
        reason.maxLength = 1000;
        const reject = document.createElement('button');
        reject.type = 'button';
        reject.className = 'reject';
        reject.textContent = t.reject;
        if(rejected){
          const details=document.createElement('p');
          details.textContent=message('rejectedDetails',{date:new Date(application.decided_at).toLocaleString(locale.replace('_','-')),reason:application.rejection_reason||t.notProvided});
          approve.textContent=t.approveNow;reject.textContent=t.reopen;reject.className='';
          reason.placeholder=t.changeReason;reason.setAttribute('aria-label',t.changeReason);
          card.className='review-rejected';
          card.append(details);
        }
        card.append(actions);
        async function decide(decision) {
          if(loading||writing||(rejected?application.status!=='rejected':!selections.has(application.id)))return;
          if(rejected){
            if(!reason.value.trim()){status.textContent=t.changeRequired;reason.focus();return;}
            if(!confirm(message(decision==='pending'?'confirmReopen':'confirmDirect',{name:application.learner_name||application.display_name||t.noName})))return;
          }
          if (decision === 'rejected' && !reason.value.trim()) { status.textContent = t.reasonRequired; reason.focus(); return; }
          writing=true;approve.disabled = reject.disabled = true;
          try {
            const response = await fetch('/admin/api/applications/' + encodeURIComponent(application.id) + (rejected?'/reconsider':'/decision'), {
              method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() || '' },
              body: JSON.stringify({ decision,revision:application.revision, ...(rejected||decision === 'rejected' ? { reason: reason.value.trim() } : {}) })
            }).catch(()=>{throw new Error(t.decisionFailed);});
            if (response.status === 401) { if (!globalThis.__qigongLoginRedirect) { globalThis.__qigongLoginRedirect = true; location.assign('/admin/auth/login'); } return; }
            if (!response.ok) throw new Error(response.status === 409 ? (rejected?t.reconsiderConflict:t.decisionConflict) : t.decisionFailed);
            await load();
            if(rejected)status.textContent=t.changed+' '+status.textContent;
          } catch (error) { status.textContent = localizedFailure(error,t.decisionFailed); approve.disabled = reject.disabled = false; } finally {writing=false;}
        }
        approve.addEventListener('click', () => decide('approved'));
        if(rejected){
          reject.addEventListener('click',()=>decide('pending'));
          actions.append(reason,reject,approve);
        }else{
          const cancel=document.createElement('button');
          cancel.type='button';cancel.className='secondary';cancel.textContent=t.cancelReject;
          const editBtn=document.createElement('button');
          editBtn.type='button';editBtn.className='secondary';editBtn.textContent=t.editApplication;
          editBtn.setAttribute('aria-expanded','false');
          const editForm=document.createElement('div');
          editForm.className='review-edit-form';
          editForm.hidden=true;
          const regionField=document.createElement('label');
          regionField.textContent=t.editRegionLabel+' ';
          const regionSelect=document.createElement('select');
          regionSelect.setAttribute('aria-label',t.editRegionLabel);
          for(const r of regions){
            const opt=document.createElement('option');
            opt.value=r.id;opt.textContent=r.name;
            if(r.id===application.requested_region_id)opt.selected=true;
            regionSelect.append(opt);
          }
          regionField.append(regionSelect);
          const emailField=document.createElement('label');
          emailField.textContent=t.editEmailLabel+' ';
          const emailInput=document.createElement('input');
          emailInput.type='email';emailInput.maxLength=254;
          emailInput.value=application.website_email||'';
          emailInput.setAttribute('aria-label',t.editEmailLabel);
          emailField.append(emailInput);
          const phoneField=document.createElement('label');
          phoneField.textContent=t.editPhoneLabel+' ';
          const phoneInput=document.createElement('input');
          phoneInput.type='tel';phoneInput.maxLength=20;
          phoneInput.value=application.phone_e164||'';
          phoneInput.setAttribute('aria-label',t.editPhoneLabel);
          phoneField.append(phoneInput);
          const editReasonInput=document.createElement('input');
          editReasonInput.type='text';editReasonInput.maxLength=500;
          editReasonInput.placeholder=t.editReasonPlaceholder;
          editReasonInput.setAttribute('aria-label',t.editReasonLabel);
          const saveEditBtn=document.createElement('button');
          saveEditBtn.type='button';saveEditBtn.textContent=t.saveEdit;
          const cancelEditBtn=document.createElement('button');
          cancelEditBtn.type='button';cancelEditBtn.className='secondary';cancelEditBtn.textContent=t.cancelEdit;
          const editActions=document.createElement('div');
          editActions.className='actions';
          editActions.append(editReasonInput,cancelEditBtn,saveEditBtn);
          editForm.append(regionField,emailField,phoneField,editActions);
          const toggleReason=open=>{
            reason.hidden=cancel.hidden=!open;
            approve.hidden=open;
            editBtn.hidden=open;
            if(open){editForm.hidden=true;editBtn.setAttribute('aria-expanded','false');}
            reject.textContent=open?t.confirmReject:t.reject;
            reject.setAttribute('aria-expanded',String(open));
          };
          const toggleEdit=open=>{
            editForm.hidden=!open;
            editBtn.setAttribute('aria-expanded',String(open));
            if(open){reason.hidden=cancel.hidden=true;approve.hidden=false;reject.textContent=t.reject;reject.setAttribute('aria-expanded','false');regionSelect.focus();}
          };
          toggleReason(false);
          editBtn.addEventListener('click',()=>{
            if(loading||writing)return;
            toggleEdit(editForm.hidden);
          });
          cancelEditBtn.addEventListener('click',()=>{
            if(writing)return;
            regionSelect.value=application.requested_region_id||'';
            emailInput.value=application.website_email||'';
            phoneInput.value=application.phone_e164||'';
            editReasonInput.value='';
            toggleEdit(false);
            editBtn.focus();
          });
          saveEditBtn.addEventListener('click',async()=>{
            if(loading||writing)return;
            const nextRegionId=regionSelect.value;
            const nextEmail=emailInput.value.trim();
            const nextPhone=phoneInput.value.trim();
            const nextReason=editReasonInput.value.trim();
            if(!nextEmail||!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(nextEmail)){status.textContent=t.editInvalidEmail;emailInput.focus();return;}
            if(!nextPhone||!/^\\+[1-9][0-9]{6,14}$/.test(nextPhone)){status.textContent=t.editInvalidPhone;phoneInput.focus();return;}
            if(!nextReason){status.textContent=t.editReasonRequired;editReasonInput.focus();return;}
            if(nextRegionId===application.requested_region_id && nextEmail.toLowerCase()===(application.website_email||'').toLowerCase() && nextPhone===(application.phone_e164||'')){
              status.textContent=t.editNoChange;return;
            }
            if(nextRegionId!==application.requested_region_id){
              const nextRegionName=(regions.find(r=>r.id===nextRegionId)||{}).name||nextRegionId;
              if(!confirm(message('editConfirmTransfer',{name:application.learner_name||application.display_name||t.noName,region:nextRegionName})))return;
            }
            writing=true;saveEditBtn.disabled=cancelEditBtn.disabled=approve.disabled=reject.disabled=editBtn.disabled=true;
            try{
              const response=await fetch('/admin/api/applications/'+encodeURIComponent(application.id)+'/update',{
                method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-csrf-token':csrf()||''},
                body:JSON.stringify({revision:application.revision,regionId:nextRegionId,email:nextEmail,phone:nextPhone,reason:nextReason})
              }).catch(()=>{throw new Error(t.editFailed);});
              if(response.status===401){if(!globalThis.__qigongLoginRedirect){globalThis.__qigongLoginRedirect=true;location.assign('/admin/auth/login');}return;}
              if(!response.ok){
                const err=await response.json().catch(()=>({}));
                if(response.status===403)throw new Error(t.editDenied);
                if(response.status===409)throw new Error(t.editConflict);
                if(err.error==='no_application_changes')throw new Error(t.editNoChange);
                throw new Error(t.editFailed);
              }
              await load();
              status.textContent=t.editSaved+' '+status.textContent;
            }catch(error){
              status.textContent=localizedFailure(error,t.editFailed);
              saveEditBtn.disabled=cancelEditBtn.disabled=approve.disabled=reject.disabled=editBtn.disabled=false;
            }finally{writing=false;}
          });
          reject.addEventListener('click',()=>{
            if(reason.hidden){toggleReason(true);reason.focus();return;}
            return decide('rejected');
          });
          cancel.addEventListener('click',()=>{
            if(writing)return;
            reason.value='';toggleReason(false);reject.focus();
          });
          actions.append(approve,editBtn,reason,cancel,reject);
          card.append(editForm);
        }
        list.append(card);
      }
      updateSelection();
      } finally {loading=false;}
    }
    load().catch(error => { status.textContent = localizedFailure(error,t.applicationsFailed); });
`,
    locale,
    canManageAdmins
  );
};

export const reviewPage = renderReviewPage();
