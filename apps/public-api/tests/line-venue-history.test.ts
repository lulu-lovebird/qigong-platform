import { setImmediate } from 'node:timers/promises';
import { Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { renderVenuePreview } from '../src/line-venue-checkin-page.js';
import {
  renderLineVenueHistoryPage,
  venueHistoryRequest,
  venueHistoryUrl
} from '../src/line-venue-history-page.js';

const base = '/line/venue-history';
const primary = (suffix = '/venue-history') => '/line/?liff.state=' + encodeURIComponent(suffix);
const htmlFor = (url = base, liffId = 'existing-liff', cookie?: string) => {
  const request = venueHistoryRequest(url, cookie);
  return renderLineVenueHistoryPage({
    liffId,
    entry: request.kind === 'history' ? request.entry : null
  });
};
const row = {
  id: 'synthetic-attendance-1',
  venueCode: 'tw-test-one',
  venueName: 'Synthetic venue',
  checkedInAt: '2026-10-25T23:30:00.000Z',
  venueLocalDate: '2026-10-26',
  venueTimezone: 'Asia/Taipei'
};
const success = (overrides: Record<string, unknown> = {}) => ({
  ok: true,
  timezone: 'Asia/Taipei',
  totals: { attendanceCount: 31, attendanceDays: 25, monthCount: 7 },
  page: 1,
  pageSize: 20,
  hasMore: false,
  entries: [row],
  ...overrides
});
const response = (data: unknown = success(), status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: vi.fn(async (): Promise<unknown> => data)
});
type MockResponse = ReturnType<typeof response>;
type HistoryRequestInit = Omit<RequestInit, 'body'> & { body: string };
interface NodeStub {
  readonly tagName: string;
  textContent: string;
  disabled: boolean;
  hidden: boolean;
  value: string;
  children: NodeStub[];
  attributes: Record<string, string>;
  onclick?: () => void;
  onchange?: () => void;
  onsubmit?: (event: { preventDefault: () => void }) => void;
  appendChild: (child: NodeStub) => NodeStub;
  replaceChildren: (...children: NodeStub[]) => void;
  setAttribute: (key: string, value: string) => void;
}
const settle = () => setImmediate();
const browser = (
  url = base,
  options: {
    html?: string;
    cookie?: string;
    preferences?: (url: string, init: HistoryRequestInit) => Promise<MockResponse>;
    loggedIn?: boolean;
    inClient?: boolean;
    idToken?: string;
    init?: () => Promise<void>;
    fetch?: (url: string, init: HistoryRequestInit) => Promise<MockResponse>;
  } = {}
) => {
  const html = options.html ?? htmlFor(url, 'existing-liff', options.cookie);
  const nodes = new Map<string, NodeStub>();
  const forbidden = vi.fn(() => {
    throw new Error('Forbidden storage / logging / GPS / HTML sink');
  });
  const createNode = (tagName = 'div'): NodeStub => {
    let ownText = '';
    const node: NodeStub = {
      tagName: tagName.toUpperCase(),
      get textContent() {
        return ownText + node.children.map((child) => child.textContent).join('');
      },
      set textContent(value: string) {
        ownText = value;
        node.children = [];
      },
      disabled: false,
      hidden: false,
      value: '',
      children: [],
      attributes: {},
      appendChild: (child) => {
        node.children.push(child);
        return child;
      },
      replaceChildren: (...children) => {
        ownText = '';
        node.children = children;
      },
      setAttribute: (key, value) => {
        node.attributes[key] = value;
      }
    };
    Object.defineProperty(node, 'innerHTML', { set: forbidden });
    return node;
  };
  const get = (id: string): NodeStub => {
    const key = 'history-' + id;
    const existing = nodes.get(key);
    if (existing) return existing;
    const tag = new RegExp('<[a-z]+\\b[^>]*\\bid="' + key + '"[^>]*>').exec(html)?.[0] ?? '';
    if (!tag) throw new Error('Missing real DOM element: ' + key);
    const node = createNode(/^<([a-z]+)/.exec(tag)?.[1]);
    for (const attribute of tag.matchAll(/\s([a-z][\w-]*)="([^"]*)"/g)) {
      node.setAttribute(attribute[1]!, attribute[2]!);
    }
    node.disabled = /\sdisabled(?:\s|>)/.test(tag);
    node.hidden = /\shidden(?:\s|>)/.test(tag);
    node.value = /\bvalue="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (node.tagName === 'SELECT') {
      const options = html.slice(html.indexOf(tag) + tag.length).split('</select>')[0] ?? '';
      node.value =
        /value="([^"]*)"[^>]* selected/.exec(options)?.[1] ??
        /value="([^"]*)"/.exec(options)?.[1] ??
        '';
    }
    if (id === 'status')
      node.textContent = /id="history-status"[^>]*>([^<]*)/.exec(html)?.[1] ?? '';
    nodes.set(key, node);
    return node;
  };
  const entry = new URL(url, 'https://app.test');
  const location = {
    href: entry.href,
    pathname: entry.pathname,
    search: entry.search,
    hash: entry.hash,
    replace: vi.fn()
  };
  const history = { replaceState: vi.fn() };
  const liff = {
    init: vi.fn(options.init ?? (async () => {})),
    isLoggedIn: vi.fn(() => options.loggedIn ?? true),
    isInClient: vi.fn(() => options.inClient ?? false),
    getIDToken: vi.fn(() => options.idToken ?? 'mock-token-memory-only'),
    login: vi.fn()
  };
  const fetch = vi.fn<(url: string, init: HistoryRequestInit) => Promise<MockResponse>>(
    options.fetch ?? (async () => response())
  );
  const preferences = vi.fn(options.preferences ?? (async () => response({ locale: 'zh_TW' })));
  let cookie = options.cookie ?? '';
  const cookieWrites = vi.fn<(value: string) => void>();
  const document = {
    get cookie() {
      return cookie;
    },
    set cookie(value: string) {
      cookie = value;
      cookieWrites(value);
    },
    getElementById: (id: string) => get(id.replace(/^history-/, '')),
    createElement: createNode
  };
  const timeout = vi.fn(() => ({}));
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error('Missing controller');
  new Script(script).runInNewContext({
    URL,
    URLSearchParams,
    Intl,
    document,
    location,
    history,
    liff,
    fetch: (url: string, init: HistoryRequestInit) =>
      url === '/line/preferences/language' ? preferences(url, init) : fetch(url, init),
    AbortSignal: { timeout },
    localStorage: { getItem: forbidden, setItem: forbidden },
    sessionStorage: { getItem: forbidden, setItem: forbidden },
    console: { log: forbidden, warn: forbidden, error: forbidden },
    navigator: { geolocation: { getCurrentPosition: forbidden }, vibrate: forbidden }
  });
  return {
    get,
    liff,
    fetch,
    preferences,
    cookieWrites,
    history,
    location,
    forbidden,
    timeout
  };
};

describe('history language preference contract (real bootstrap, mocked SDK and network)', () => {
  it('keeps resolved fallback and cookie locales distinct from explicit direct and primary queries', () => {
    for (const route of [base, primary()]) {
      const parsed = venueHistoryRequest(route);
      expect(parsed).toEqual({ kind: 'history', entry: { lang: 'zh_TW', explicitLang: false } });
      if (parsed.kind === 'history') expect(venueHistoryUrl(parsed.entry)).toBe(base);
      expect(venueHistoryRequest(route, '__Host-qigong-learner-locale=en')).toEqual({
        kind: 'history',
        entry: { lang: 'en', explicitLang: false }
      });
    }
    for (const route of [base + '?lang=zh_TW', primary('/venue-history?lang=zh_TW')]) {
      expect(venueHistoryRequest(route, '__Host-qigong-learner-locale=en')).toEqual({
        kind: 'history',
        entry: { lang: 'zh_TW', explicitLang: true }
      });
    }
  });
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'reads the authenticated stored %s without a cookie and never writes on open',
    async (locale) => {
      let complete: (() => void) | undefined;
      const init = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const vm = browser(base, {
        init: () => init,
        preferences: async () => response({ locale })
      });
      expect(vm.preferences).not.toHaveBeenCalled();
      expect(vm.fetch).not.toHaveBeenCalled();
      expect(vm.history.replaceState).not.toHaveBeenCalled();
      complete?.();
      await settle();
      expect(vm.preferences).toHaveBeenCalledOnce();
      expect(vm.preferences.mock.calls[0]).toEqual([
        '/line/preferences/language',
        {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ idToken: 'mock-token-memory-only' })
        }
      ]);
      expect(vm.cookieWrites).not.toHaveBeenCalled();
      if (locale === 'zh_TW') {
        expect(vm.location.replace).not.toHaveBeenCalled();
        expect(vm.fetch).toHaveBeenCalledOnce();
        expect(vm.history.replaceState.mock.calls.every((call) => call[2] === base)).toBe(true);
      } else {
        expect(vm.location.replace).toHaveBeenCalledWith(base + '?lang=' + locale);
        expect(vm.get('status').textContent).toBe('正在切換介面語言，請稍候。');
        expect(vm.get('retry').hidden).toBe(true);
        expect(vm.fetch).not.toHaveBeenCalled();
        const next = browser(base + '?lang=' + locale);
        await settle();
        expect(next.preferences).not.toHaveBeenCalled();
        expect(next.location.replace).not.toHaveBeenCalled();
        expect(next.cookieWrites).not.toHaveBeenCalled();
        expect(next.fetch).toHaveBeenCalledOnce();
      }
      expect(vm.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each([
    { query: '', cookie: 'en', expected: 'en' },
    { query: '', cookie: 'zh_CN', expected: 'zh_CN' },
    { query: '?lang=zh_TW', cookie: 'en', expected: 'zh_TW' },
    { query: '?lang=zh_CN', cookie: 'en', expected: 'zh_CN' },
    { query: '?lang=en', cookie: 'zh_CN', expected: 'en' }
  ])(
    'retains the existing explicit > cookie > stored contract, including stale cookies: %j',
    async ({ query, cookie, expected }) => {
      const vm = browser(base + query, {
        cookie: '__Host-qigong-learner-locale=' + cookie,
        preferences: async () => response({ locale: 'zh_TW' })
      });
      await settle();
      expect(
        htmlFor(base + query, 'existing-liff', '__Host-qigong-learner-locale=' + cookie)
      ).toContain(
        'lang="' +
          (expected === 'zh_CN' ? 'zh-Hans' : expected === 'zh_TW' ? 'zh-Hant' : 'en') +
          '"'
      );
      expect(vm.preferences).not.toHaveBeenCalled();
      expect(vm.cookieWrites).not.toHaveBeenCalled();
      expect(vm.location.replace).not.toHaveBeenCalled();
      expect(vm.fetch).toHaveBeenCalledOnce();
    }
  );
  it('ignores an invalid cookie and picks up a cross-device stored preference', async () => {
    const vm = browser(base, {
      cookie: '__Host-qigong-learner-locale=fr',
      preferences: async () => response({ locale: 'en' })
    });
    await settle();
    expect(vm.preferences).toHaveBeenCalledOnce();
    expect(vm.location.replace).toHaveBeenCalledWith(base + '?lang=en');
    expect(vm.cookieWrites).not.toHaveBeenCalled();
  });
  it('keeps implicit language absent through external login, strips callback secrets and preserves every public filter on preference redirect', async () => {
    const route = base + '?month=2026-10&venue=tw-test-one&page=2';
    const first = browser(route, { loggedIn: false });
    await settle();
    expect(first.liff.login).toHaveBeenCalledWith({
      redirectUri: 'https://app.test' + route + '&_line_login_attempt=1'
    });
    expect(first.preferences).not.toHaveBeenCalled();
    expect(first.fetch).not.toHaveBeenCalled();
    const second = browser(
      route +
        '&_line_login_attempt=1&code=callback-secret&state=callback-state&liffRedirectUri=https%3A%2F%2Fevil.test',
      {
        preferences: async () => response({ locale: 'en' })
      }
    );
    await settle();
    expect(second.history.replaceState).toHaveBeenCalledWith(null, '', route);
    expect(second.location.replace).toHaveBeenCalledWith(route + '&lang=en');
    expect(second.preferences.mock.calls[0]?.[1].body).not.toMatch(/callback|evil/);
    expect(second.fetch).not.toHaveBeenCalled();
    expect(second.cookieWrites).not.toHaveBeenCalled();
  });
  it('lets primary liff.state navigation remain exclusively SDK-owned even without lang', async () => {
    const vm = browser(primary('/venue-history?month=2026-10&venue=tw-test-one&page=2'));
    await settle();
    expect(vm.liff.init).toHaveBeenCalledOnce();
    expect(vm.liff.isLoggedIn).not.toHaveBeenCalled();
    expect(vm.preferences).not.toHaveBeenCalled();
    expect(vm.fetch).not.toHaveBeenCalled();
    expect(vm.cookieWrites).not.toHaveBeenCalled();
    expect(vm.history.replaceState).not.toHaveBeenCalled();
    expect(vm.location.replace).not.toHaveBeenCalled();
  });
  it.each(['http', 'network', 'unknown', 'xss'] as const)(
    'uses fallback after preference %s failure but still requires authenticated history and supports retry',
    async (failure) => {
      const vm = browser(base, {
        preferences: async () => {
          if (failure === 'network') throw new Error('private-preference-error');
          return response(
            { locale: failure === 'xss' ? '</script><img src=x>' : 'fr' },
            failure === 'http' ? 503 : 200
          );
        },
        fetch: async () => response({ error: 'private-identity-error' }, 401)
      });
      await settle();
      expect(vm.preferences).toHaveBeenCalledOnce();
      expect(vm.fetch).toHaveBeenCalledOnce();
      expect(JSON.parse(vm.fetch.mock.calls[0]![1].body)).toEqual({
        idToken: 'mock-token-memory-only',
        page: 1
      });
      expect(vm.get('totals').hidden).toBe(true);
      expect(vm.get('status').textContent).not.toMatch(/private|script/);
      expect(vm.location.replace).not.toHaveBeenCalled();
      expect(vm.cookieWrites).not.toHaveBeenCalled();
      vm.get('retry').onclick?.();
      expect(vm.location.replace).toHaveBeenCalledWith(
        'https://liff.line.me/existing-liff/venue-history'
      );
      expect(vm.forbidden).not.toHaveBeenCalled();
    }
  );
  it('rechecks identity after preference lookup rather than using a stale bootstrap token', async () => {
    let complete: ((value: MockResponse) => void) | undefined;
    const pending = new Promise<MockResponse>((resolve) => {
      complete = resolve;
    });
    const vm = browser(base, { preferences: async () => pending });
    await settle();
    vm.liff.getIDToken.mockReturnValue('');
    complete?.(response({ locale: 'zh_TW' }));
    await settle();
    expect(vm.fetch).not.toHaveBeenCalled();
    expect(vm.cookieWrites).not.toHaveBeenCalled();
  });
});

describe('check-in success history link', () => {
  it.each([200, 503])(
    'reveals the link only on validated check-in success: HTTP %s',
    async (status) => {
      const html = renderVenuePreview(
        'existing-liff',
        { venue: 'tw-test-one', lang: 'zh_TW' },
        'checkin',
        true
      );
      expect(html).toContain('href="https://liff.line.me/existing-liff/venue-history?lang=zh_TW"');
      expect(html).toContain('href="/line/checkin?lang=zh_TW"');
      expect(html).toContain('referrerpolicy="no-referrer" hidden>查看我的團練紀錄');
      expect(html).not.toMatch(/venue-history\?[^"\s]*(?:idToken|personId|token|venue)=/);
      const nodes = new Map<
        string,
        Pick<NodeStub, 'textContent' | 'disabled' | 'hidden' | 'value' | 'onclick' | 'onchange'>
      >();
      const get = (id: string) => {
        const existing = nodes.get(id);
        if (existing) return existing;
        const node: Pick<
          NodeStub,
          'textContent' | 'disabled' | 'hidden' | 'value' | 'onclick' | 'onchange'
        > = {
          textContent: '',
          disabled: true,
          hidden: id === 'preview-history',
          value: 'zh_TW'
        };
        nodes.set(id, node);
        return node;
      };
      const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
      if (!script) throw new Error('Missing check-in controller');
      const fetch = vi.fn(async () =>
        response(
          {
            ok: true,
            venue: { name: 'Synthetic venue', timezone: 'Asia/Taipei' },
            checkedInAt: row.checkedInAt
          },
          status
        )
      );
      new Script(script).runInNewContext({
        URL,
        URLSearchParams,
        document: { cookie: '', getElementById: get },
        location: {
          href: 'https://app.test/line/venue-checkin?venue=tw-test-one',
          search: '',
          hash: ''
        },
        history: { replaceState: vi.fn() },
        liff: { init: async () => {}, isLoggedIn: () => true, getIDToken: () => 'mock-token' },
        navigator: {
          geolocation: {
            getCurrentPosition: (callback: (position: unknown) => void) =>
              callback({ coords: { latitude: 0, longitude: 0 } })
          }
        },
        fetch
      });
      await settle();
      expect(get('preview-history').hidden).toBe(true);
      get('preview-test').onclick?.();
      await settle();
      expect(get('preview-history').hidden).toBe(status !== 200);
      expect(fetch).toHaveBeenCalledOnce();
    }
  );
  it('leaves preview mode unchanged and uses a same-origin fallback for invalid configuration', () => {
    const entry = { venue: 'tw-test-one', lang: 'en' } as const;
    expect(renderVenuePreview('existing-liff', entry)).not.toContain('id="preview-history"');
    expect(renderVenuePreview('existing-liff', entry, 'checkin')).not.toContain(
      'id="preview-history"'
    );
    expect(renderVenuePreview('</script>unsafe', entry, 'checkin', true)).toContain(
      'href="/line/venue-history?lang=en"'
    );
  });
});

// No app, DB, real SDK, real fetch or credentials are used by this suite.
describe('history request discriminator and safe renderer', () => {
  it.each([base, primary(), base + '?month=2026-10', base + '?venue=tw-test-one'])(
    'does not require a venue: %s',
    (url) => expect(venueHistoryRequest(url).kind).toBe('history')
  );
  it.each(['/line/', '/line/checkin', '/line/?liff.state=%2Fvenue-checkin%3Fvenue%3Dtw-test'])(
    'leaves other routes alone: %s',
    (url) => expect(venueHistoryRequest(url).kind).toBe('none')
  );
  const invalidQueries = [
    '?month=',
    '?month=0000-01',
    '?month=2026-00',
    '?month=2026-13',
    '?month=26-10',
    '?month=2026-10&month=2026-09',
    '?venue=',
    '?venue=TW-test',
    '?venue=tw--test',
    '?venue=' + 'a'.repeat(65) + '-test',
    '?venue=tw-test&venue=sg-test',
    '?page=0',
    '?page=-1',
    '?page=1.5',
    '?page=01',
    '?page=1e2',
    '?page=9007199254740992',
    '?page=1&page=2',
    '?lang=fr',
    '?lang=en&lang=zh_TW',
    '?month=%FF',
    '?venue=%3Cscript%3Eattack-marker%3C%2Fscript%3E',
    ...[
      'personId',
      'person',
      'idToken',
      'token',
      'latitude',
      'longitude',
      'redirect',
      'source',
      'unknown'
    ].map((key) => '?' + key + '=attack-marker')
  ];
  it.each(invalidQueries)('rejects unknown, identity and malformed queries: %s', (query) => {
    for (const url of [base + query, primary('/venue-history' + query)]) {
      expect(venueHistoryRequest(url).kind).toBe('invalid');
      const html = htmlFor(url);
      expect(html).not.toContain('<script');
      expect(html).not.toContain('attack-marker');
      expect(html).toContain('查詢參數無效');
    }
  });
  it.each([
    primary() + '&personId=attack-marker',
    primary() + '&liff.state=%2Fvenue-history',
    primary('/venue-history/../checkin'),
    primary('/venue-history#attack-marker'),
    primary('/venue-history?month=%FF'),
    primary('/venue-history?venue=' + 'a'.repeat(513)),
    base + '#attack-marker',
    base + '?liff.state=%2Fvenue-history',
    base + '?error=' + 'a'.repeat(8192)
  ])('rejects unsafe primary state / callback combinations: %s', (url) => {
    expect(venueHistoryRequest(url).kind).toBe('invalid');
  });
  it('uses enumerated locale or the existing presentation cookie', () => {
    expect(venueHistoryRequest(base, '__Host-qigong-learner-locale=en')).toEqual({
      kind: 'history',
      entry: { lang: 'en', explicitLang: false }
    });
    expect(venueHistoryUrl({ lang: 'zh_CN', month: '2026-10', venue: 'tw-test', page: 2 })).toBe(
      base + '?month=2026-10&venue=tw-test&page=2&lang=zh_CN'
    );
  });
  it.each(['zh_TW', 'zh_CN', 'en'])('renders accessible, zoomable %s UI', (lang) => {
    const html = htmlFor(base + '?lang=' + lang);
    expect(html).toContain('font:20px/');
    expect(html).toContain('min-height:48px');
    expect(html).toContain('font-size:18px');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('role="status"');
    expect(html).toContain('href="/line/checkin?lang=' + lang + '"');
    expect(html).toContain('Developed with ❤️ by Bean, Bird &amp; Badminton Tech Consulting');
    expect(html).not.toMatch(
      /user-scalable=no|maximum-scale|localStorage|sessionStorage|geolocation|sendBeacon/
    );
  });
  it('escapes configured inline script data without executing it', async () => {
    const evil = '</script><script>attack-marker()</script>\u2028\u2029&';
    const vm = browser(base, { html: htmlFor(base, evil) });
    await settle();
    expect(vm.liff.init).toHaveBeenCalledWith({ liffId: evil });
    expect(htmlFor(base, evil)).not.toContain('</script><script>attack-marker');
    expect(vm.forbidden).not.toHaveBeenCalled();
  });
});

describe('stamp card truthful display (real renderer and controller)', () => {
  const manyRows = (n: number) =>
    Array.from({ length: n }, (_, index) => ({
      ...row,
      id: 'synthetic-' + index,
      checkedInAt: new Date(Date.UTC(2026, 9, 26, 0, index)).toISOString()
    }));
  const descendants = (node: NodeStub): NodeStub[] =>
    node.children.flatMap((child) => [child, ...descendants(child)]);
  const assertStatus = (ui: ReturnType<typeof browser>, loaded: boolean) => {
    expect(ui.get('status').hidden).toBe(false);
    expect(ui.get('status').attributes).toMatchObject({
      'data-state': loaded ? 'loaded' : 'visible',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'true'
    });
    expect(ui.get('status').attributes['aria-hidden']).toBeUndefined();
  };
  const assertCleared = (ui: ReturnType<typeof browser>) => {
    expect(ui.get('card').hidden).toBe(true);
    expect(ui.get('totals').hidden).toBe(true);
    expect(ui.get('count').textContent).toBe('');
    expect(ui.get('days').textContent).toBe('');
    expect(ui.get('month-count').textContent).toBe('');
    expect(ui.get('scope').textContent).toBe('');
    expect(ui.get('sheet').textContent).toBe('');
    expect(ui.get('entries').children).toEqual([]);
    expect(ui.get('blank-slots').hidden).toBe(true);
    expect(ui.get('blank-slots').children).toEqual([]);
    assertStatus(ui, false);
  };
  it.each([0, 1, 12, 13, 20, 21, 31, 123456789, Number.MAX_SAFE_INTEGER])(
    'keeps lifetime %s independent of at most 20 actual stickers',
    async (n) => {
      const count = Math.min(20, n);
      const ui = browser(base, {
        fetch: async () =>
          response(
            success({
              totals: { attendanceCount: n, attendanceDays: n ? 1 : 0, monthCount: count },
              entries: manyRows(count),
              hasMore: n > 20
            })
          )
      });
      assertCleared(ui);
      await settle();
      expect(ui.get('card').hidden).toBe(false);
      assertStatus(ui, true);
      expect(ui.get('blank-slots').hidden).toBe(n !== 0);
      expect(ui.get('blank-slots').children).toHaveLength(n === 0 ? 20 : 0);
      expect(ui.get('count').textContent).toBe(String(n));
      expect(ui.get('days').textContent).toBe(n ? '1' : '0');
      expect(ui.get('entries').children).toHaveLength(count ? 20 : 0);
      const stamped = ui.get('entries').children.filter((c) => c.attributes['data-entry-id']);
      const emptySlots = ui
        .get('entries')
        .children.filter((c) => c.attributes.class === 'empty-slot');
      expect(stamped).toHaveLength(count);
      expect(emptySlots).toHaveLength(count ? 20 - count : 0);
      expect(ui.get('sheet').textContent).toBe('最近 ' + count + ' 筆 / 貼紙第 1 頁');
      expect(ui.get('next').disabled).toBe(n <= 20);
      expect(ui.get('empty').hidden).toBe(count !== 0);
      for (const item of stamped) {
        expect(item.tagName).toBe('LI');
        expect(item.attributes['data-entry-id']).toMatch(/^synthetic-/);
        expect(item.children[0]?.tagName).toBe('DETAILS');
        expect(item.children[0]?.children[0]?.tagName).toBe('SUMMARY');
        expect(item.children[0]?.children[0]?.attributes['aria-label']).toContain('2026-10-26');
        expect(item.children[0]?.children[0]?.attributes['aria-label']).toContain(
          'Synthetic venue [tw-test-one]'
        );
        expect(item.children[0]?.children[0]?.children[0]?.attributes['aria-hidden']).toBe('true');
        expect(descendants(item).some((node) => node.tagName === 'IMG')).toBe(false);
      }
      for (const slot of emptySlots) {
        expect(slot.tagName).toBe('LI');
        expect(slot.attributes['aria-hidden']).toBe('true');
      }
      expect(ui.fetch).toHaveBeenCalledOnce();
      expect(ui.forbidden).not.toHaveBeenCalled();
    }
  );
  it('counts two same-date venues as two stickers, but only one attendance day', async () => {
    const ui = browser(base, {
      fetch: async () =>
        response(
          success({
            totals: { attendanceCount: 2, attendanceDays: 1, monthCount: 2 },
            entries: [
              row,
              {
                ...row,
                id: 'other-venue',
                venueCode: 'tw-test-two',
                venueName: 'Other synthetic venue',
                checkedInAt: '2026-10-26T02:00:00Z'
              }
            ]
          })
        )
    });
    await settle();
    expect(ui.get('count').textContent).toBe('2');
    expect(ui.get('days').textContent).toBe('1');
    expect(ui.get('entries').children).toHaveLength(20);
    expect(ui.get('entries').children.filter((c) => c.attributes['data-entry-id'])).toHaveLength(2);
    expect(ui.get('entries').children[0]?.attributes['data-entry-id']).toBe('other-venue');
    expect(ui.get('entries').children[0]?.textContent).toContain(
      'Other synthetic venue [tw-test-two]'
    );
  });
  it.each([0, 7])(
    'keeps global 31 for filtered %s without inferring remaining records',
    async (count) => {
      const ui = browser(base + '?month=2026-10&venue=tw-test-one', {
        fetch: async () => response(success({ entries: manyRows(count), hasMore: true }))
      });
      await settle();
      expect(ui.get('count').textContent).toBe('31');
      expect(ui.get('sheet').textContent).toBe('此篩選已載入 ' + count + ' 筆 / 貼紙第 1 頁');
      expect(ui.get('scope').textContent).toBe('正式出席 · 2026-10 · tw-test-one');
      expect(ui.get('month-period').textContent).toBe('2026-10');
      expect(ui.get('entries').children).toHaveLength(count ? 20 : 0);
      expect(ui.get('entries').children.filter((c) => c.attributes['data-entry-id'])).toHaveLength(
        count
      );
      expect(ui.get('next').disabled).toBe(false);
      expect(ui.get('empty').hidden).toBe(count !== 0);
      assertStatus(ui, true);
      expect(ui.get('blank-slots').hidden).toBe(true);
      expect(ui.get('blank-slots').children).toEqual([]);
      if (!count) {
        expect(ui.get('empty').textContent).toContain('此篩選與頁次沒有');
        expect(ui.get('empty').textContent).not.toContain('歡迎');
        expect(ui.get('status').textContent).toContain('此篩選與頁次沒有');
      }
      expect(ui.get('scope').textContent).toBe('正式出席 · 2026-10 · tw-test-one');
      expect(ui.get('sheet').textContent).not.toMatch(/24|13|剩|獎勵|缺席/);
    }
  );
  it.each([1, 11])(
    'paginates 20 to a partial page of %s without synthesizing stamps',
    async (n) => {
      const ui = browser(base, {
        fetch: async (_url, init) => {
          const page = (JSON.parse(init.body) as { page: number }).page;
          return response(
            success({ page, entries: manyRows(page === 1 ? 20 : n), hasMore: page === 1 })
          );
        }
      });
      await settle();
      ui.get('next').onclick?.();
      assertCleared(ui);
      await settle();
      expect(ui.get('entries').children).toHaveLength(20);
      expect(ui.get('entries').children.filter((c) => c.attributes['data-entry-id'])).toHaveLength(
        n
      );
      expect(ui.get('count').textContent).toBe('31');
      expect(ui.get('sheet').textContent).toBe('本頁 ' + n + ' 筆 / 貼紙第 2 頁');
      expect(ui.get('next').disabled).toBe(true);
      expect(ui.get('previous').disabled).toBe(false);
      ui.get('previous').onclick?.();
      await settle();
      expect(ui.get('entries').children).toHaveLength(20);
      expect(ui.fetch).toHaveBeenCalledTimes(3);
    }
  );
  it.each(['next', 'previous'] as const)(
    'immediately clears old indicators while %s request is pending',
    async (action) => {
      const ui = browser(action === 'previous' ? base + '?page=2' : base, {
        fetch: async (_url, init) =>
          response(
            success({ page: (JSON.parse(init.body) as { page: number }).page, hasMore: true })
          )
      });
      await settle();
      let complete: ((value: MockResponse) => void) | undefined;
      ui.fetch.mockImplementationOnce(
        async () =>
          new Promise<MockResponse>((resolve) => {
            complete = resolve;
          })
      );
      ui.get(action).onclick?.();
      assertCleared(ui);
      expect(ui.get('main').attributes['aria-busy']).toBe('true');
      for (const id of ['next', 'previous']) expect(ui.get(id).disabled).toBe(true);
      await settle();
      complete?.(response({}, 503));
      await settle();
      assertCleared(ui);
      expect(ui.get('retry').hidden).toBe(false);
    }
  );
  it.each([401, 403, 503, 'network', 'malformed'])(
    'clears a previously successful card after %s failure, never displaying fake zero',
    async (failure) => {
      const ui = browser();
      await settle();
      if (failure === 'network')
        ui.fetch.mockRejectedValueOnce(new Error('synthetic-network-error'));
      else
        ui.fetch.mockResolvedValueOnce(
          response(
            failure === 'malformed' ? {} : { error: 'synthetic-denial' },
            typeof failure === 'number' ? failure : 200
          )
        );
      ui.get('retry').onclick?.();
      await settle();
      assertCleared(ui);
      expect(ui.get('retry').hidden).toBe(false);
      expect(ui.get('status').textContent).not.toContain('synthetic-');
    }
  );
  it.each([
    { hasMore: 1 },
    { hasMore: 'false' },
    { entries: [row, row] },
    { totals: { attendanceCount: 0, attendanceDays: 0, monthCount: 0 } },
    { totals: { attendanceCount: 1, attendanceDays: 2, monthCount: 1 } },
    { totals: { attendanceCount: 1, attendanceDays: 1, monthCount: 2 } },
    { totals: { attendanceCount: Number.MAX_SAFE_INTEGER + 1, attendanceDays: 1, monthCount: 1 } },
    { entries: [{ ...row, isTest: true, verificationMode: 'distance_debug' }] }
  ])('rejects forged formal data %#', async (overrides) => {
    const ui = browser(base, { fetch: async () => response(success(overrides)) });
    await settle();
    assertCleared(ui);
  });
  it.each([base, base + '?month=2026-10', base + '?venue=tw-test-one', base + '?page=2'])(
    'only welcomes successful zero lifetime with unfiltered first page: %s',
    async (route) => {
      const ui = browser(route, {
        fetch: async (_url, init) =>
          response(
            success({
              page: (JSON.parse(init.body) as { page: number }).page,
              totals: { attendanceCount: 0, attendanceDays: 0, monthCount: 0 },
              entries: []
            })
          )
      });
      await settle();
      expect(ui.get('card').hidden).toBe(false);
      expect(ui.get('count').textContent).toBe('0');
      assertStatus(ui, true);
      const slots = ui.get('blank-slots');
      expect(slots.hidden).toBe(route !== base);
      expect(slots.tagName).toBe('DIV');
      expect(slots.attributes['aria-hidden']).toBe('true');
      expect(slots.children).toHaveLength(route === base ? 20 : 0);
      for (const slot of slots.children) {
        expect(slot.tagName).toBe('SPAN');
        expect(slot.textContent).toBe('');
        expect(slot.attributes).toEqual({});
        expect(slot.children).toEqual([]);
      }
      expect(ui.get('entries').children).toEqual([]);
      expect(ui.get('empty').hidden).toBe(false);
      expect(ui.get('empty').textContent).toContain(
        route === base ? '歡迎到場團練' : '此篩選與頁次沒有'
      );
    }
  );
  it('keeps remaining DOM IDs unique without settings controls', () => {
    const html = htmlFor();
    for (const id of [
      'count',
      'days',
      'month-count',
      'month-period',
      'totals',
      'entries',
      'blank-slots',
      'previous',
      'next',
      'status',
      'page',
      'retry'
    ]) {
      expect(html.split('id="history-' + id + '"')).toHaveLength(2);
    }
    expect(html).not.toMatch(/id="history-(?:settings|language|view|month|venue|filters|apply)"/);
    expect(html).toContain('累計正式出席（所有場地）');
    expect(htmlFor(base + '?lang=en')).toContain('Lifetime formal attendance (all venues)');
    expect(htmlFor(base + '?lang=zh_CN')).toContain('累计正式出席（所有场地）');
  });
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'keeps %s success in the live region with only scoped sr-only CSS',
    async (lang) => {
      const html = htmlFor(base + '?lang=' + lang);
      const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
      const loadedCss = /#history-status\[data-state=loaded\]\{([^}]+)\}/.exec(css)?.[1] ?? '';
      expect(loadedCss).toContain('position:absolute');
      expect(loadedCss).toContain('inline-size:1px;block-size:1px');
      expect(loadedCss).toContain('clip-path:inset(50%)');
      expect(loadedCss).not.toMatch(/display:|visibility:|content-visibility:/);
      expect(css).not.toMatch(/#history-status(?::empty)?\{[^}]*display:none/);
      expect(css).not.toMatch(/\.count\{[^}]*display:block/);
      expect(html).toContain('class="count"></span> <span class="count-unit">');
      const ui = browser(base + '?lang=' + lang);
      assertStatus(ui, false);
      await settle();
      assertStatus(ui, true);
      expect(ui.get('status').textContent.length).toBeGreaterThan(0);
    }
  );
  it('removes zero-card decoration while retrying and after failure', async () => {
    const ui = browser(base, {
      fetch: async () =>
        response(
          success({ totals: { attendanceCount: 0, attendanceDays: 0, monthCount: 0 }, entries: [] })
        )
    });
    await settle();
    expect(ui.get('blank-slots').children).toHaveLength(20);
    assertStatus(ui, true);
    let complete: ((value: MockResponse) => void) | undefined;
    ui.fetch.mockImplementationOnce(
      async () =>
        new Promise<MockResponse>((resolve) => {
          complete = resolve;
        })
    );
    ui.get('retry').onclick?.();
    assertCleared(ui);
    expect(ui.get('status').textContent).toContain('正在載入');
    complete?.(response({}, 503));
    await settle();
    assertCleared(ui);
  });
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'localizes %s card without settings or extra assets',
    async (lang) => {
      const html = htmlFor(base + '?lang=' + lang);
      const ui = browser(base + '?lang=' + lang);
      await settle();
      expect(html).not.toMatch(
        /id="history-settings"|篩選與設定|筛选与设置|Filters & settings|<img|<svg|@import|url\(/
      );
      expect(html).toContain('grid-template-columns:repeat(4,minmax(0,1fr))');
      // Keep the same sticker width on sparse pages, but reduce columns as fonts grow.
      expect(html).toContain(
        'repeat(auto-fill,minmax(min(100%,max(3.25em,calc(25% - .3rem))),1fr))'
      );
      const summary = ui.get('entries').children[0]?.children[0]?.children[0];
      expect(summary?.attributes['aria-label']).toContain(
        lang === 'en' ? 'Attendance sticker' : lang === 'zh_CN' ? '出席贴纸' : '出席貼紙'
      );
      expect(ui.get('scope').textContent).toContain(
        lang === 'en' ? 'All months' : lang === 'zh_CN' ? '所有月份' : '所有月份'
      );
    }
  );
});

describe('issue #45 settings removal regression', () => {
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'removes the entire %s settings section while preserving formal defaults and entry links',
    async (lang) => {
      const route = base + '?lang=' + lang;
      const html = htmlFor(route);
      expect(html).not.toMatch(
        /history-(?:settings|filters|filter-help|language|view|month|venue|apply)["']/
      );
      expect(html).not.toMatch(/篩選與設定|筛选与设置|Filters & settings|<form|<input|<select/);
      expect(html).toContain('<details><summary>');
      expect(html).toContain('href="/line/checkin?lang=' + lang + '"');
      const ui = browser(route);
      await settle();
      expect(JSON.parse(ui.fetch.mock.calls[0]![1].body)).toEqual({
        idToken: 'mock-token-memory-only',
        page: 1
      });
      expect(ui.get('totals').hidden).toBe(false);
      expect(ui.get('count').textContent).toBe('31');
      expect(ui.preferences).not.toHaveBeenCalled();
      expect(ui.cookieWrites).not.toHaveBeenCalled();
      expect(ui.forbidden).not.toHaveBeenCalled();
    }
  );
  it.each(['0001-01', '9999-12'])(
    'preserves explicit URL filters, locale and pagination for month %s without settings nodes',
    async (month) => {
      const venue = 'tw-' + 'x'.repeat(61);
      const route = base + '?month=' + month + '&venue=' + venue + '&page=2&lang=en';
      const ui = browser(route, {
        fetch: async (_url, init) =>
          response(
            success({ page: (JSON.parse(init.body) as { page: number }).page, hasMore: true })
          )
      });
      await settle();
      ui.get('next').onclick?.();
      await settle();
      ui.get('previous').onclick?.();
      await settle();
      expect(ui.fetch.mock.calls.map((call) => JSON.parse(call[1].body) as unknown)).toEqual(
        [2, 3, 2].map((page) => ({ idToken: 'mock-token-memory-only', page, month, venue }))
      );
      expect(ui.get('month-period').textContent).toBe(month);
      expect(ui.history.replaceState).toHaveBeenLastCalledWith(null, '', route);
      expect(ui.forbidden).not.toHaveBeenCalled();
    }
  );
});

describe('actual inline controller in VM with mocked SDK and fetch', () => {
  it('shows loading, blocks actions, then renders authenticated lifetime totals and local date/timezone', async () => {
    let complete: ((result: MockResponse) => void) | undefined;
    const pending = new Promise<MockResponse>((resolve) => {
      complete = resolve;
    });
    const vm = browser(base, { fetch: async () => pending });
    await settle();
    expect(vm.get('status').textContent).toContain('正在載入');
    expect(vm.get('main').attributes['aria-busy']).toBe('true');
    expect(vm.get('totals').hidden).toBe(true);
    vm.get('retry').onclick?.();
    await settle();
    vm.get('next').onclick?.();
    expect(vm.fetch).toHaveBeenCalledOnce();
    const [url, init] = vm.fetch.mock.calls[0] ?? [];
    expect(url).toBe('/api/line/venue-history');
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-venue-history': '1' }
    });
    expect(JSON.parse(String(init?.body))).toEqual({ idToken: 'mock-token-memory-only', page: 1 });
    expect(vm.timeout).toHaveBeenCalledWith(15000);
    complete?.(response());
    await settle();
    expect(vm.get('status').textContent).toContain('由新到舊');
    expect(vm.get('count').textContent).toBe('31');
    expect(vm.get('days').textContent).toBe('25');
    expect(vm.get('month-count').textContent).toBe('7');
    expect(vm.get('month-period').textContent).toMatch(/^[0-9]{4}-[0-9]{2}$/);
    expect(vm.get('totals').hidden).toBe(false);
    expect(vm.get('entries').children[0]?.textContent).toContain(
      '2026-10-26 07:30:00 (Asia/Taipei)'
    );
    expect(vm.get('main').attributes['aria-busy']).toBe('false');
    expect(vm.forbidden).not.toHaveBeenCalled();
  });
  it('renders truthful empty state and zero totals only after success', async () => {
    const vm = browser(base, {
      fetch: async () =>
        response(
          success({
            totals: { attendanceCount: 0, attendanceDays: 0, monthCount: 0 },
            entries: []
          })
        )
    });
    await settle();
    expect(vm.get('status').textContent).toContain('沒有團練紀錄');
    expect(vm.get('entries').children).toEqual([]);
    expect(vm.get('count').textContent).toBe('0');
    expect(vm.get('previous').disabled).toBe(true);
    expect(vm.get('next').disabled).toBe(true);
  });
  it('clears stale records on fetch rejection and retries without fabricated success', async () => {
    const vm = browser();
    await settle();
    vm.fetch.mockRejectedValueOnce(new Error('private-token-in-transport-error'));
    vm.get('retry').onclick?.();
    await settle();
    expect(vm.get('status').textContent).toContain('服務尚未就緒');
    expect(vm.get('status').textContent).not.toContain('private-token');
    expect(vm.get('totals').hidden).toBe(true);
    expect(vm.get('count').textContent).toBe('');
    expect(vm.get('entries').children).toEqual([]);
    expect(vm.get('retry').hidden).toBe(false);
    vm.get('retry').onclick?.();
    await settle();
    expect(vm.fetch).toHaveBeenCalledTimes(3);
    expect(vm.get('totals').hidden).toBe(false);
    expect(vm.forbidden).not.toHaveBeenCalled();
  });
  it.each([400, 403, 404, 503])(
    'handles stable HTTP %s without echoing error payload',
    async (status) => {
      const error = response({ error: '<script>private-sensitive-value</script>' }, status);
      const vm = browser(base, { fetch: async () => error });
      await settle();
      expect(error.json).not.toHaveBeenCalled();
      expect(vm.get('status').textContent).toContain(
        status === 400 ? '查詢參數無效' : status === 403 ? '隱私同意' : '服務尚未就緒'
      );
      expect(vm.get('status').textContent).not.toContain('private-sensitive');
      expect(vm.get('totals').hidden).toBe(true);
      expect(vm.get('entries').children).toEqual([]);
      expect(vm.get('retry').disabled).toBe(false);
    }
  );
  it('fails closed on expired token and reopens the same official LIFF with public filters only', async () => {
    const route = base + '?month=2026-10&venue=tw-test-one&page=2&lang=en';
    const vm = browser(route, { fetch: async () => response({ error: 'unauthenticated' }, 401) });
    await settle();
    expect(vm.get('status').textContent).toContain('expired');
    expect(vm.get('entries').children).toEqual([]);
    vm.get('retry').onclick?.();
    expect(vm.location.replace).toHaveBeenCalledWith(
      'https://liff.line.me/existing-liff/venue-history?month=2026-10&venue=tw-test-one&page=2&lang=en'
    );
    expect(vm.fetch).toHaveBeenCalledOnce();
    expect(vm.liff.login).not.toHaveBeenCalled();
  });
  it('rechecks the current SDK credential before each request', async () => {
    const vm = browser();
    await settle();
    vm.liff.getIDToken.mockReturnValue('');
    vm.get('retry').onclick?.();
    await settle();
    expect(vm.fetch).toHaveBeenCalledOnce();
    expect(vm.get('status').textContent).toContain('已失效');
    expect(vm.get('totals').hidden).toBe(true);
  });
  it.each([
    {},
    success({ pageSize: 10 }),
    success({ page: 2 }),
    success({ timezone: 'UTC' }),
    success({ totals: { attendanceCount: -1, attendanceDays: 1, monthCount: 1 } }),
    success({ entries: [{ ...row, checkedInAt: 'not-a-date' }] }),
    success({ entries: [{ ...row, venueTimezone: 'unknown/zone' }] }),
    success({ entries: [{ ...row, venueLocalDate: '2026-02-30' }] }),
    success({ entries: Array.from({ length: 21 }, () => row) })
  ])('rejects malformed success data rather than displaying invented totals: %#', async (data) => {
    const vm = browser(base, { fetch: async () => response(data) });
    await settle();
    expect(vm.get('status').textContent).toContain('服務尚未就緒');
    expect(vm.get('totals').hidden).toBe(true);
    expect(vm.get('entries').children).toEqual([]);
  });
  it('uses textContent for untrusted names/codes, sorts newest first, and keeps venue-local dates', async () => {
    const evil = '<img src=x onerror="attack-marker()">&';
    const newer = {
      ...row,
      id: 'newer',
      checkedInAt: '2026-10-26T03:00:00Z',
      venueName: evil,
      venueCode: evil
    };
    const older = {
      ...row,
      id: 'older',
      venueTimezone: 'Pacific/Honolulu',
      venueLocalDate: '2026-10-25'
    };
    const vm = browser(base, { fetch: async () => response(success({ entries: [older, newer] })) });
    await settle();
    const displayed = vm.get('entries').children.map((node) => node.textContent);
    expect(displayed[0]).toContain(evil);
    expect(displayed[1]).toContain('2026-10-25 13:30:00 (Pacific/Honolulu)');
    expect(vm.forbidden).not.toHaveBeenCalled();
  });
  it('leaves primary state untouched and lets the SDK own secondary navigation', async () => {
    let complete: (() => void) | undefined;
    const init = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const vm = browser(primary('/venue-history?month=2026-10&lang=en'), {
      loggedIn: false,
      init: () => init
    });
    expect(vm.liff.init).toHaveBeenCalledOnce();
    expect(vm.history.replaceState).not.toHaveBeenCalled();
    complete?.();
    await settle();
    expect(vm.liff.isLoggedIn).not.toHaveBeenCalled();
    expect(vm.liff.login).not.toHaveBeenCalled();
    expect(vm.fetch).not.toHaveBeenCalled();
    expect(vm.preferences).not.toHaveBeenCalled();
    expect(vm.history.replaceState).not.toHaveBeenCalled();
    expect(vm.location.replace).not.toHaveBeenCalled();
    expect(vm.get('status').textContent).toContain('Opening the LINE page');
  });
  it('preserves only allowlisted filters through login and callback cleanup', async () => {
    const route = base + '?month=2026-10&venue=tw-test-one&page=2&lang=en';
    const first = browser(route, { loggedIn: false });
    await settle();
    expect(first.liff.login).toHaveBeenCalledWith({
      redirectUri: 'https://app.test' + route + '&_line_login_attempt=1'
    });
    expect(first.fetch).not.toHaveBeenCalled();
    const second = browser(
      route +
        '&_line_login_attempt=1&code=private-code&state=private-state&liffRedirectUri=https%3A%2F%2Fevil.test',
      {
        fetch: async () => response(success({ page: 2 }))
      }
    );
    await settle();
    expect(second.history.replaceState).toHaveBeenCalledWith(null, '', route);
    expect(second.location.replace).not.toHaveBeenCalled();
    expect(second.fetch.mock.calls[0]?.[0]).toBe('/api/line/venue-history');
    expect(second.fetch.mock.calls[0]?.[1].body).not.toContain('private-code');
    expect(second.forbidden).not.toHaveBeenCalled();
  });
  it.each([
    { route: base + '?_line_login_attempt=1', options: { loggedIn: false } },
    { route: base + '?code=private-code', options: { loggedIn: false } },
    { route: base + '?error=access_denied', options: { loggedIn: false } },
    { route: base, options: { loggedIn: false, inClient: true } },
    { route: base, options: { idToken: '' } },
    {
      route: base,
      options: {
        init: async () => {
          throw new Error('private-sdk-error');
        }
      }
    }
  ])('does not loop login or leak SDK errors: %#', async ({ route, options }) => {
    const vm = browser(route, options);
    await settle();
    expect(vm.liff.login).not.toHaveBeenCalled();
    expect(vm.fetch).not.toHaveBeenCalled();
    expect(vm.get('status').textContent).toContain('LINE 登入未完成或已失效');
    expect(vm.get('status').textContent).not.toContain('private-');
    expect(vm.forbidden).not.toHaveBeenCalled();
  });
});
