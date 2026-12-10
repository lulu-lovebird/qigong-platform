import {
  uiTemplate,
  uiText,
  htmlLocale,
  languageOptions,
  privacyDocumentLocale
} from './ui-localization.js';
import type { LearnerLocale } from './learner-locale.js';
import {
  learnerPrivacyDocument,
  learnerPrivacyHash,
  learnerPrivacyVersion,
  learnerPrivacyContact,
  officialPrivacyUrl
} from './learner-privacy-policy.js';
import { learnerPrivacyTexts } from './learner-privacy-locale.js';

export const escapePrivacyHtml = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const isSafePrivacyHref = (href: string): boolean =>
  /^https:\/\/[^\s<>]+$/i.test(href) ||
  /^mailto:[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/i.test(href) ||
  /^#[a-z0-9-]+$/i.test(href);

const renderInlineBold = (text: string): string => {
  const parts = text.split(/(\*\*[^*\n]+\*\*)/g);
  return parts
    .map((part) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4
        ? '<strong>' + escapePrivacyHtml(part.slice(2, -2)) + '</strong>'
        : escapePrivacyHtml(part)
    )
    .join('');
};

const renderInlinePrivacyText = (text: string): string => {
  let out = '';
  let last = 0;
  const linkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  for (const match of text.matchAll(linkPattern)) {
    const idx = match.index ?? 0;
    if (idx > last) out += renderInlineBold(text.slice(last, idx));
    const label = match[1]!;
    const href = match[2]!;
    out += isSafePrivacyHref(href)
      ? '<a href="' + escapePrivacyHtml(href) + '">' + renderInlineBold(label) + '</a>'
      : renderInlineBold(match[0]);
    last = idx + match[0].length;
  }
  if (last < text.length) out += renderInlineBold(text.slice(last));
  return out;
};

export const renderPrivacyDocumentContent = (markdown: string): string =>
  markdown
    .trim()
    .split(/\n\s*\n/)
    .map((rawBlock) => {
      const block = rawBlock.trim();
      const h = /^(#{1,3}) (.+?)(?:\s+\{#([a-z0-9-]+)\})?$/.exec(block);
      if (h) {
        const level = h[1]!.length;
        const idAttr = h[3] ? ' id="' + escapePrivacyHtml(h[3]) + '"' : '';
        return '<h' + level + idAttr + '>' + renderInlinePrivacyText(h[2]!) + '</h' + level + '>';
      }
      const lines = block.split('\n');
      if (lines.every((line) => line.startsWith('- '))) {
        return (
          '<ul>' +
          lines.map((line) => '<li>' + renderInlinePrivacyText(line.slice(2)) + '</li>').join('') +
          '</ul>'
        );
      }
      if (lines.every((line) => /^\d+\.\s+/.test(line))) {
        return (
          '<ol>' +
          lines
            .map(
              (line) => '<li>' + renderInlinePrivacyText(line.replace(/^\d+\.\s+/, '')) + '</li>'
            )
            .join('') +
          '</ol>'
        );
      }
      return '<p>' + lines.map((line) => renderInlinePrivacyText(line)).join('<br>') + '</p>';
    })
    .join('');

export const renderPrivacyDocument = (locale: LearnerLocale, customMarkdown?: string): string =>
  renderPrivacyDocumentContent(customMarkdown ?? learnerPrivacyDocument(locale));

export const renderLearnerPrivacyPage = (
  locale: LearnerLocale,
  platform: 'telegram' | 'line' | 'whatsapp',
  active: boolean,
  customDocument?: { version: string; hash: string; contentZhTw: string; contentEn: string }
) => {
  const t = learnerPrivacyTexts(locale),
    version = customDocument?.version ?? learnerPrivacyVersion,
    hash = customDocument?.hash ?? learnerPrivacyHash,
    docText = customDocument
      ? locale === 'en'
        ? customDocument.contentEn
        : customDocument.contentZhTw
      : learnerPrivacyDocument(locale),
    config = {
      locale,
      documentLocale: privacyDocumentLocale(locale),
      platform,
      active,
      version,
      hash
    };
  return uiTemplate(
    locale
  )`<!doctype html><html lang="${htmlLocale(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${t.title}</title><style>*{box-sizing:border-box}body{font:16px/1.7 system-ui,sans-serif;margin:0;color:#203027;background:#f3f6f4}main{max-width:860px;margin:auto;padding:18px}article{background:white;border:1px solid #dce6df;border-radius:12px;padding:20px}h1{font-size:24px}h2{font-size:20px}p{overflow-wrap:anywhere}label{display:block;margin:18px 0}label input{margin-right:10px;width:20px;height:20px;vertical-align:middle}button,select{font:inherit;padding:10px;max-width:100%}button{background:#285c3b;color:white;border:0;border-radius:8px;margin:8px 8px 8px 0}button:disabled{opacity:.5}fieldset{border:0;padding:0;min-width:0}#privacy-status[data-error=true]{color:#a12c24}footer{margin:24px 0;font-size:13px}a{color:#285c3b}[hidden]{display:none!important}</style></head><body><main><label>${t.language}<select id="privacy-language">${languageOptions(locale)}</select></label><p><a href="${officialPrivacyUrl}" target="_blank" rel="noopener noreferrer">${t.official}</a></p><p id="privacy-draft">${active ? t.published : t.draft}</p>${locale === 'zh_CN' ? '<p id="privacy-language-note">正式条款保留繁体中文原文；简体界面不代表新的条款译本，版本与同意内容不变。</p>' : ''}<article lang="${htmlLocale(privacyDocumentLocale(locale))}">${renderPrivacyDocument(locale, docText)}</article><p id="privacy-status" role="status" aria-live="polite"></p><form id="privacy-form"><fieldset id="privacy-fields"${active ? '' : ' disabled'}><label><input id="privacy-accepted" type="checkbox" required>${t.accept}</label><label><input id="privacy-reflections" type="checkbox">${t.reflections}</label><button id="privacy-submit" type="submit" disabled>${t.submit}</button><button id="privacy-decline" type="button">${t.decline}</button></fieldset></form><footer>${t.brand}｜${t.contact}：${learnerPrivacyContact.name} <a href="mailto:${learnerPrivacyContact.email}">${learnerPrivacyContact.email}</a></footer></main><script>const privacyConfig=${JSON.stringify(config)},privacyUI=${JSON.stringify(t)};${uiText(locale, learnerPrivacyScript)}</script></body></html>`;
};

export const learnerPrivacyScript = String.raw`
(()=>{const $=id=>document.getElementById(id),t=privacyUI,c=privacyConfig,fragment=location.hash.slice(1).split('?')[0]||'',token=/^[A-Za-z0-9_-]{43}$/.test(fragment)?fragment:'';history.replaceState(null,'',location.pathname+location.search);let busy=false,saved=false,leaving=false;
 const dirty=()=>!saved&&($('privacy-accepted').checked||$('privacy-reflections').checked);
 const status=(text,error=false)=>{$('privacy-status').textContent=text;$('privacy-status').dataset.error=String(error);};
 const update=()=>{$('privacy-submit').disabled=busy||saved||!c.active||!$('privacy-accepted').checked;};
 $('privacy-accepted').onchange=update;$('privacy-reflections').onchange=update;
 $('privacy-form').onsubmit=async e=>{e.preventDefault();if(busy||saved||!c.active||!$('privacy-accepted').checked)return;busy=true;$('privacy-fields').disabled=true;update();try{const r=await fetch('/learner/privacy/accept',{method:'POST',headers:{'content-type':'application/json'},cache:'no-store',signal:AbortSignal.timeout(15000),body:JSON.stringify({platform:c.platform,token,version:c.version,hash:c.hash,locale:c.documentLocale||c.locale,accepted:true,reflectionConsent:$('privacy-reflections').checked})});if(!r.ok){status(r.status===409?t.conflict:r.status===403?t.unavailable:t.failed,true);return;}saved=true;status(t.accepted);}catch{status(t.failed,true);}finally{busy=false;$('privacy-fields').disabled=saved;update();}};
 $('privacy-decline').onclick=()=>{if(busy)return;$('privacy-accepted').checked=false;$('privacy-reflections').checked=false;update();status(t.unavailable);};
 $('privacy-language').onchange=()=>{if(busy||(dirty()&&!confirm(t.discard))){$('privacy-language').value=c.locale;return;}const next=$('privacy-language').value;if(!['zh_TW','zh_CN','en'].includes(next))return;leaving=true;location.href='/privacy?lang='+next+'&platform='+c.platform+(token?'#'+token:'');};
 window.addEventListener('beforeunload',e=>{if(!leaving&&(busy||dirty())){e.preventDefault();e.returnValue='';}});
 if(!c.active)return;if(!/^[A-Za-z0-9_-]{43}$/.test(token)){$('privacy-fields').disabled=true;status(t.unavailable,true);}update();})();
`;
