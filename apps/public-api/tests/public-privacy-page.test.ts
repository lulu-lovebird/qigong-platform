import type { Pool } from '@qigong/database';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  learnerPrivacyDocument,
  learnerPrivacyHashFor,
  learnerPrivacyVersion
} from '../src/learner-privacy-policy.js';

const createPolicyPool = (
  contentZhTw = learnerPrivacyDocument('zh_TW'),
  contentEn = learnerPrivacyDocument('en'),
  overrideData?: Record<string, unknown>
): Pool =>
  ({
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes('platform.privacy_document()')) {
          return {
            rows: [
              {
                data: overrideData ?? {
                  version: learnerPrivacyVersion,
                  hash: learnerPrivacyHashFor(learnerPrivacyVersion, contentZhTw, contentEn),
                  active: true,
                  contentZhTw,
                  contentEn,
                  updatedAt: '2026-12-10T00:00:00.000Z'
                }
              }
            ]
          };
        }
        return { rows: [] };
      },
      release: () => {}
    })
  }) as unknown as Pool;

it.each([
  ['/privacy-policy', 'zh-Hant', '帳戶刪除後 30 日內'],
  ['/privacy-policy?lang=en', 'en', 'within 30 days after account deletion']
])('serves %s anonymously from DB policy without consent actions', async (url, lang, deadline) => {
  const app = buildApp({ pool: createPolicyPool(), logger: false });
  try {
    const res = await app.inject(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-language']).toBe(lang);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['cache-control']).toContain('no-transform');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    for (const s of [
      deadline,
      'id="data-deletion"',
      'href="#data-deletion"',
      'mailto:eqibaiyin@gmail.com',
      'https://app.getterms.io/view/4ZncR/privacy/en-us',
      '白雁時尚氣功',
      'Baiyin Qigong',
      'LINE',
      'Telegram',
      'WhatsApp',
      'STOP',
      '/privacy-policy?lang=en'
    ])
      expect(res.body).toContain(s);
    expect(res.body).not.toMatch(
      /<script|<form|DigitalOcean|Cloudflare|\/learner\/privacy\/accept/i
    );
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});

it('reflects DB-edited policy content on /privacy-policy and escapes unsafe HTML', async () => {
  const app = buildApp({
    pool: createPolicyPool(
      '# 自訂隱私政策\n\n更新測試 <script>alert(1)</script> 與 [官網](https://app.getterms.io/view/4ZncR/privacy/en-us)',
      '# Custom Privacy Policy\n\nEdited text <img src=x onerror=alert(1)>'
    ),
    logger: false
  });
  try {
    const zh = await app.inject('/privacy-policy');
    expect(zh.statusCode).toBe(200);
    expect(zh.body).toContain('自訂隱私政策');
    expect(zh.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(zh.body).not.toContain('<script>alert(1)</script>');
    expect(zh.body).toContain('href="https://app.getterms.io/view/4ZncR/privacy/en-us"');

    const en = await app.inject('/privacy-policy?lang=en');
    expect(en.statusCode).toBe(200);
    expect(en.body).toContain('Custom Privacy Policy');
    expect(en.body).toContain('&lt;img src=x onerror=alert(1)&gt;');
  } finally {
    await app.close();
  }
});

it('fails closed on corrupted hash or malformed privacy document payload', async () => {
  const mismatchedApp = buildApp({
    pool: createPolicyPool(undefined, undefined, {
      version: learnerPrivacyVersion,
      hash: 'f'.repeat(64),
      active: true,
      contentZhTw: '# Tampered',
      contentEn: '# Tampered',
      updatedAt: '2026-12-10T00:00:00.000Z'
    }),
    logger: false
  });
  const malformedApp = buildApp({
    pool: createPolicyPool(undefined, undefined, { version: '' }),
    logger: false
  });
  try {
    const mismatchRes = await mismatchedApp.inject('/privacy-policy');
    expect(mismatchRes.statusCode).toBe(503);
    expect(mismatchRes.json()).toEqual({ error: 'privacy_document_mismatch' });

    const malformedRes = await malformedApp.inject('/privacy-policy');
    expect(malformedRes.statusCode).toBe(503);
    expect(malformedRes.json()).toEqual({ error: 'privacy_unavailable' });
  } finally {
    await mismatchedApp.close();
    await malformedApp.close();
  }
});
