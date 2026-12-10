import { withRequestContext, type Pool } from '@qigong/database';
import type { FastifyInstance } from 'fastify';
import { renderPrivacyDocumentContent } from './learner-privacy-pages.js';
import { learnerPrivacyDocument, learnerPrivacyHashFor } from './learner-privacy-policy.js';
import { privacyDocumentSchema } from './learner-privacy-routes.js';

// Public informational policy page. Reads the latest admin-managed document from DB
// (falling back to the checked-in default document when running on an older schema).
export const registerPublicPrivacyPage = (app: FastifyInstance, pool?: Pool) => {
  app.get('/privacy-policy', async (request, reply) => {
    const english = (request.query as { lang?: unknown }).lang === 'en';
    const lang = english ? 'en' : 'zh-Hant';
    let markdown = learnerPrivacyDocument(english ? 'en' : 'zh_TW');
    if (pool) {
      try {
        const result = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) => client.query<{ data: unknown }>('SELECT platform.privacy_document() data')
        );
        const parsed = privacyDocumentSchema.safeParse(result.rows[0]?.data);
        if (!parsed.success) {
          return reply.code(503).send({ error: 'privacy_unavailable' });
        }
        const expectedHash = learnerPrivacyHashFor(
          parsed.data.version,
          parsed.data.contentZhTw,
          parsed.data.contentEn
        );
        if (parsed.data.hash !== expectedHash) {
          return reply.code(503).send({ error: 'privacy_document_mismatch' });
        }
        markdown = english ? parsed.data.contentEn : parsed.data.contentZhTw;
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code !== '42883') {
          return reply.code(503).send({ error: 'privacy_unavailable' });
        }
      }
    }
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
          `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${english ? 'Baiyin Qigong Check-in Helper Privacy Policy' : '白雁氣功打卡小幫手隱私政策'}</title><style>*{box-sizing:border-box}body{max-width:48rem;padding:1rem clamp(1rem,4vw,2rem) 4rem;margin:auto;color:#19342e;background:#fff;font:1rem/1.75 system-ui,sans-serif;overflow-wrap:anywhere}nav{display:flex;gap:1rem;justify-content:flex-end}nav a{padding:.5rem}a{color:#075c48}h1{font-size:clamp(1.55rem,5vw,2.1rem);line-height:1.3}h2{margin-top:2rem;font-size:1.25rem}li+li{margin-top:.5rem}a:focus-visible{outline:3px solid #075c48}</style></head><body><nav aria-label="${english ? 'Language' : '語言'}"><a lang="zh-Hant" hreflang="zh-Hant" href="/privacy-policy" ${english ? '' : 'aria-current="page"'}>繁體中文</a><a lang="en" hreflang="en" href="/privacy-policy?lang=en" ${english ? 'aria-current="page"' : ''}>English</a></nav><main><!--email_off-->${renderPrivacyDocumentContent(markdown)}<!--/email_off--></main></body></html>`
        )
    );
  });
};
