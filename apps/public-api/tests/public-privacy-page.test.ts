import type { Pool } from '@qigong/database';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

it.each([
  ['/privacy-policy', 'zh-Hant', '帳戶刪除後 30 日內'],
  ['/privacy-policy?lang=en', 'en', 'within 30 days after account deletion']
])('serves %s anonymously without consent actions', async (url, lang, deadline) => {
  const pool = new Proxy({} as Pool, {
    get() {
      throw Error('Public policy must not access the database');
    }
  });
  const app = buildApp({ pool, logger: false });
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
