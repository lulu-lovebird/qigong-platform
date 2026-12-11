/**
 * Web Admin approval UI for Phase 2 Admin MCP controlled write operations.
 * Renders all proposal payloads/diffs using textContent (never innerHTML) to prevent XSS.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { renderAdminShell } from './admin-dashboard.js';
import { type AdminLocale } from './admin-locale.js';

export const renderAdminMcpOperationsPage = (
  locale: AdminLocale = 'zh_TW',
  canManageAdmins = true
): string => {
  const isEn = locale === 'en';
  const isCn = locale === 'zh_CN';
  const t = {
    title: isEn ? 'MCP Operation Approvals' : isCn ? 'MCP 操作核准' : 'MCP 操作核准',
    desc: isEn
      ? 'Review write proposals prepared by your AI assistant. Approving here does NOT execute the change immediately; after approval, ask the same assistant to run operations_commit.'
      : isCn
        ? '审核由 AI 助理准备的写入提案。此处核准不会直接写入业务数据；核准后请回到原 AI 助理执行 operations_commit。'
        : '審核由 AI 助理準備的寫入提案。此處核准不會直接寫入業務資料；核准後請回到原 AI 助理執行 operations_commit。',
    filterAll: isEn ? 'All' : isCn ? '全部' : '全部',
    filterPending: isEn ? 'Pending approval' : isCn ? '待核准' : '待核准',
    filterApproved: isEn ? 'Approved (awaiting commit)' : isCn ? '已核准待执行' : '已核准待執行',
    filterSucceeded: isEn ? 'Succeeded' : isCn ? '已执行成功' : '已執行成功',
    refresh: isEn ? 'Refresh' : isCn ? '重新整理' : '重新整理',
    loading: isEn ? 'Loading proposals...' : isCn ? '载入提案中...' : '載入提案中...',
    empty: isEn
      ? 'No MCP operation proposals found.'
      : isCn
        ? '目前无 MCP 操作提案。'
        : '目前無 MCP 操作提案。',
    approve: isEn ? 'Approve' : isCn ? '核准' : '核准',
    reject: isEn ? 'Reject' : isCn ? '拒绝' : '拒絕',
    cancel: isEn ? 'Cancel' : isCn ? '取消' : '取消',
    notePlaceholder: isEn
      ? 'Optional review note (max 500 chars)'
      : isCn
        ? '审核备注（选填，最多 500 字）'
        : '審核備註（選填，最多 500 字）',
    reasonLabel: isEn ? 'Reason' : isCn ? '原因' : '原因',
    previewLabel: isEn
      ? 'Exact Change Preview (Untrusted Data)'
      : isCn
        ? '精确变更预览（不可信资料，已纯文字显示）'
        : '精確變更預覽（不可信資料，已純文字顯示）',
    resultLabel: isEn ? 'Execution Result' : isCn ? '执行结果' : '執行結果',
    expiresLabel: isEn ? 'Proposal Expires' : isCn ? '提案到期' : '提案到期',
    approvalExpiresLabel: isEn ? 'Commit Window Until' : isCn ? '核准执行期限' : '核准執行期限',
    revisionLabel: isEn ? 'Expected Revision' : isCn ? '预期版本' : '預期版本',
    decidedOk: isEn ? 'Decision saved.' : isCn ? '已保存审核决定。' : '已儲存審核決定。',
    decidedErr: isEn ? 'Action failed: ' : isCn ? '操作失败：' : '操作失敗：',
    revealBtn: isEn
      ? 'Reveal Invite Link (One-Time)'
      : isCn
        ? '领取邀请链接（一次性）'
        : '領取邀請連結（一次性）',
    revealConsumed: isEn
      ? 'Invite link was already revealed once and permanently wiped.'
      : isCn
        ? '此邀请链接已被一次性领取并永久清除。'
        : '此邀請連結已被一次性領取並永久清除。',
    revealExpired: isEn
      ? 'One-time invite reveal window expired (10 minutes) and ciphertext was wiped.'
      : isCn
        ? '一次性邀请链接领取窗口（10 分钟）已过期，密文已清除。'
        : '一次性邀請連結領取視窗（10 分鐘）已過期，密文已清除。',
    revealHeading: isEn
      ? 'One-Time Invite Link (shown once — copy now):'
      : isCn
        ? '一次性邀请链接（仅显示一次，请立即复制）：'
        : '一次性邀請連結（僅顯示一次，請立即複製）：',
    revealTransportLabel: isEn ? 'Direct Transport Link' : isCn ? '直连通道链接' : '直連通道連結',
    copyBtn: isEn ? 'Copy Link' : isCn ? '复制链接' : '複製連結',
    copied: isEn ? 'Copied!' : isCn ? '已复制！' : '已複製！'
  };

  const body = `
  <section class="card" aria-labelledby="mcp-ops-heading">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem;margin-bottom:1rem;">
      <div>
        <h1 id="mcp-ops-heading" style="margin:0;">${t.title}</h1>
        <p class="muted" style="margin:.5rem 0 0;">${t.desc}</p>
      </div>
      <div style="display:flex;gap:.5rem;align-items:center;">
        <select id="mcp-status-filter" style="min-height:38px;padding:.3rem .6rem;">
          <option value="all">${t.filterAll}</option>
          <option value="pending_approval" selected>${t.filterPending}</option>
          <option value="approved">${t.filterApproved}</option>
          <option value="succeeded">${t.filterSucceeded}</option>
        </select>
        <button type="button" id="mcp-refresh" class="button" style="min-height:38px;padding:0 1rem;">${t.refresh}</button>
      </div>
    </div>
    <p id="mcp-status" role="status" aria-live="polite" style="padding:.6rem;background:var(--surface-muted);border-radius:.4rem;">${t.loading}</p>
    <div id="mcp-ops-list" style="display:grid;gap:1rem;margin-top:1rem;"></div>
  </section>`;

  const script = `
  const T = ${JSON.stringify(t)};
  const listEl = document.getElementById('mcp-ops-list');
  const statusEl = document.getElementById('mcp-status');
  const filterEl = document.getElementById('mcp-status-filter');
  const refreshBtn = document.getElementById('mcp-refresh');
  const focusOp = new URLSearchParams(window.location.search).get('op');
  if (focusOp && filterEl) filterEl.value = 'all';

  const csrfToken = () => {
    const match = document.cookie.match(/(?:^|; )__Host-qigong-admin-csrf=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  };

  const formatTime = (iso) => {
    if (!iso) return '-';
    try { return new Date(iso).toLocaleString(); } catch { return String(iso); }
  };

  const makeRow = (label, value) => {
    const p = document.createElement('p');
    p.style.margin = '.25rem 0';
    const strong = document.createElement('strong');
    strong.textContent = label + ': ';
    const span = document.createElement('span');
    span.textContent = value;
    p.append(strong, span);
    return p;
  };

  const decide = async (opId, decision, note) => {
    statusEl.textContent = T.loading;
    try {
      const res = await fetch('/admin/api/mcp-operations/' + encodeURIComponent(opId) + '/decision', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfToken()
        },
        body: JSON.stringify(note ? { decision, note } : { decision })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        statusEl.textContent = T.decidedErr + (body.error || res.status);
        return;
      }
      statusEl.textContent = T.decidedOk;
      await load();
    } catch {
      statusEl.textContent = T.decidedErr + 'network_error';
    }
  };

  const revealInvite = async (opId, container, triggerBtn) => {
    triggerBtn.disabled = true;
    statusEl.textContent = T.loading;
    try {
      const res = await fetch('/admin/api/mcp-operations/' + encodeURIComponent(opId) + '/reveal-invite', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfToken()
        },
        body: '{}'
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        statusEl.textContent = T.decidedErr + (body.error || res.status);
        await load();
        return;
      }
      container.replaceChildren();
      const box = document.createElement('div');
      box.style.background = '#ecfdf5';
      box.style.border = '1px solid #10b981';
      box.style.borderRadius = '.4rem';
      box.style.padding = '.75rem';
      box.style.marginTop = '.5rem';

      const heading = document.createElement('div');
      heading.style.fontWeight = '600';
      heading.textContent = T.revealHeading;

      const urlPre = document.createElement('pre');
      urlPre.style.background = '#fff';
      urlPre.style.padding = '.5rem';
      urlPre.style.borderRadius = '.3rem';
      urlPre.style.overflowX = 'auto';
      urlPre.style.userSelect = 'all';
      urlPre.textContent = String(body.inviteUrl || '');

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'button';
      copyBtn.textContent = T.copyBtn;
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(String(body.inviteUrl || ''));
          copyBtn.textContent = T.copied;
        } catch {
          statusEl.textContent = T.decidedErr + 'clipboard_unavailable';
        }
      });
      box.append(heading, urlPre, copyBtn);

      if (body.transportUrl) {
        const tLabel = document.createElement('div');
        tLabel.style.fontWeight = '600';
        tLabel.style.marginTop = '.5rem';
        tLabel.textContent = T.revealTransportLabel;
        const tPre = document.createElement('pre');
        tPre.style.background = '#fff';
        tPre.style.padding = '.5rem';
        tPre.style.borderRadius = '.3rem';
        tPre.style.overflowX = 'auto';
        tPre.style.userSelect = 'all';
        tPre.textContent = String(body.transportUrl);
        box.append(tLabel, tPre);
      }
      container.append(box);
      statusEl.textContent = T.decidedOk;
    } catch {
      triggerBtn.disabled = false;
      statusEl.textContent = T.decidedErr + 'network_error';
    }
  };

  const renderCard = (op) => {
    const card = document.createElement('article');
    card.style.border = focusOp === op.operationId ? '2px solid var(--brand-primary)' : '1px solid var(--border)';
    card.style.borderRadius = '.6rem';
    card.style.padding = '1rem';
    card.style.background = '#fff';

    const header = document.createElement('div');
    header.style.display = 'flex';
    header.style.justifyContent = 'space-between';
    header.style.flexWrap = 'wrap';
    header.style.gap = '.5rem';

    const title = document.createElement('strong');
    title.textContent = op.operationType + ' (' + op.operationId + ')';
    const badge = document.createElement('span');
    badge.textContent = op.status;
    badge.style.padding = '.15rem .5rem';
    badge.style.borderRadius = '999px';
    badge.style.background = op.status === 'pending_approval' ? '#fef3c7' : op.status === 'approved' ? '#dbeafe' : op.status === 'succeeded' ? '#dcfce7' : '#f3f4f6';
    header.append(title, badge);
    card.append(header);

    card.append(makeRow(T.reasonLabel, String(op.reason || '')));
    if (op.expectedRevision !== null && op.expectedRevision !== undefined) {
      card.append(makeRow(T.revisionLabel, String(op.expectedRevision)));
    }
    card.append(makeRow(T.expiresLabel, formatTime(op.expiresAt)));
    if (op.approvalExpiresAt) {
      card.append(makeRow(T.approvalExpiresLabel, formatTime(op.approvalExpiresAt)));
    }

    const previewTitle = document.createElement('div');
    previewTitle.style.fontWeight = '600';
    previewTitle.style.marginTop = '.6rem';
    previewTitle.textContent = T.previewLabel;
    const pre = document.createElement('pre');
    pre.style.background = '#f8fafc';
    pre.style.padding = '.75rem';
    pre.style.borderRadius = '.4rem';
    pre.style.overflowX = 'auto';
    pre.style.whiteSpace = 'pre-wrap';
    pre.textContent = JSON.stringify(op.preview, null, 2);
    card.append(previewTitle, pre);

    if (op.result) {
      const resTitle = document.createElement('div');
      resTitle.style.fontWeight = '600';
      resTitle.textContent = T.resultLabel;
      const resPre = document.createElement('pre');
      resPre.style.background = '#f0fdf4';
      resPre.style.padding = '.6rem';
      resPre.style.borderRadius = '.4rem';
      resPre.style.overflowX = 'auto';
      resPre.textContent = JSON.stringify(op.result, null, 2);
      card.append(resTitle, resPre);
    }

    if (op.inviteReveal && typeof op.inviteReveal === 'object') {
      const revealWrap = document.createElement('div');
      revealWrap.style.marginTop = '.6rem';
      if (op.inviteReveal.status === 'available') {
        const revealBtn = document.createElement('button');
        revealBtn.type = 'button';
        revealBtn.className = 'button';
        revealBtn.style.background = '#047857';
        revealBtn.style.color = '#fff';
        revealBtn.textContent = T.revealBtn;
        revealBtn.addEventListener('click', () => revealInvite(op.operationId, revealWrap, revealBtn));
        revealWrap.append(revealBtn);
      } else if (op.inviteReveal.status === 'consumed') {
        const note = document.createElement('p');
        note.className = 'muted';
        note.textContent = T.revealConsumed;
        revealWrap.append(note);
      } else if (op.inviteReveal.status === 'expired') {
        const note = document.createElement('p');
        note.className = 'muted';
        note.textContent = T.revealExpired;
        revealWrap.append(note);
      }
      card.append(revealWrap);
    }

    if (op.status === 'pending_approval' || op.status === 'approved') {
      const controls = document.createElement('div');
      controls.style.display = 'flex';
      controls.style.flexWrap = 'wrap';
      controls.style.gap = '.5rem';
      controls.style.marginTop = '.75rem';
      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.maxLength = 500;
      noteInput.placeholder = T.notePlaceholder;
      noteInput.style.flex = '1';
      noteInput.style.minWidth = '200px';
      noteInput.style.padding = '.4rem';
      controls.append(noteInput);

      if (op.status === 'pending_approval') {
        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'button';
        approveBtn.style.background = 'var(--brand-primary)';
        approveBtn.style.color = '#fff';
        approveBtn.textContent = T.approve;
        approveBtn.addEventListener('click', () => decide(op.operationId, 'approve', noteInput.value.trim()));

        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'button';
        rejectBtn.textContent = T.reject;
        rejectBtn.addEventListener('click', () => decide(op.operationId, 'reject', noteInput.value.trim()));
        controls.append(approveBtn, rejectBtn);
      } else {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'button';
        cancelBtn.textContent = T.cancel;
        cancelBtn.addEventListener('click', () => decide(op.operationId, 'cancel', noteInput.value.trim()));
        controls.append(cancelBtn);
      }
      card.append(controls);
    }

    return card;
  };

  const load = async () => {
    statusEl.textContent = T.loading;
    try {
      const st = filterEl ? filterEl.value : 'pending_approval';
      const res = await fetch('/admin/api/mcp-operations?status=' + encodeURIComponent(st), {
        credentials: 'same-origin'
      });
      if (!res.ok) {
        statusEl.textContent = T.decidedErr + res.status;
        return;
      }
      const data = await res.json();
      const items = Array.isArray(data.items) ? data.items : [];
      listEl.replaceChildren();
      if (items.length === 0) {
        statusEl.textContent = T.empty;
        return;
      }
      statusEl.textContent = items.length + ' items';
      for (const op of items) listEl.append(renderCard(op));
    } catch {
      statusEl.textContent = T.decidedErr + 'network_error';
    }
  };

  if (filterEl) filterEl.addEventListener('change', load);
  if (refreshBtn) refreshBtn.addEventListener('click', load);
  load();
  `;

  return renderAdminShell('mcpOperations', body, script, locale, canManageAdmins);
};
