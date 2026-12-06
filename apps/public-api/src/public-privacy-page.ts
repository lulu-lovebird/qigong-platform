import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';

// Public informational documents only. Keep separate from the versioned learner consent flow.
const documents = {
  zh_TW: readFileSync(
    new URL('../../../docs/legal/public-privacy-policy.zh-TW.html', import.meta.url),
    'utf8'
  ),
  en: readFileSync(
    new URL('../../../docs/legal/public-privacy-policy.en.html', import.meta.url),
    'utf8'
  )
};
export const registerPublicPrivacyPage = (app: FastifyInstance) => {
  app.get('/privacy-policy', async (request, reply) => {
    const english = (request.query as { lang?: unknown }).lang === 'en';
    const lang = english ? 'en' : 'zh-Hant';
    return (
      reply
        // Keep the public deletion email readable without an edge-injected decoder script.
        .header('cache-control', 'no-cache, no-transform')
        .header('content-language', lang)
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-security-policy',
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        )
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${english ? 'Baiyin Qigong Check-in Helper Privacy Policy' : '白雁氣功打卡小幫手隱私政策'}</title><style>*{box-sizing:border-box}body{max-width:48rem;padding:1rem clamp(1rem,4vw,2rem) 4rem;margin:auto;color:#19342e;background:#fff;font:1rem/1.75 system-ui,sans-serif;overflow-wrap:anywhere}nav{display:flex;gap:1rem;justify-content:flex-end}nav a{padding:.5rem}a{color:#075c48}h1{font-size:clamp(1.55rem,5vw,2.1rem);line-height:1.3}h2{margin-top:2rem;font-size:1.25rem}li+li{margin-top:.5rem}a:focus-visible{outline:3px solid #075c48}</style></head><body><nav aria-label="${english ? 'Language' : '語言'}"><a lang="zh-Hant" hreflang="zh-Hant" href="/privacy-policy" ${english ? '' : 'aria-current="page"'}>繁體中文</a><a lang="en" hreflang="en" href="/privacy-policy?lang=en" ${english ? 'aria-current="page"' : ''}>English</a></nav><main><!--email_off-->${documents[english ? 'en' : 'zh_TW']}<!--/email_off--></main></body></html>`
        )
    );
  });
};
