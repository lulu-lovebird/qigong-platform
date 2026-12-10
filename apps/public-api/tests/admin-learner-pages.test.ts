import { setImmediate } from 'node:timers/promises';
import { Script } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  adminLearnerDirectoryTexts,
  renderAdminLearnerPage,
  type AdminLearnerPage
} from '../src/admin-learner-pages.js';
import { learnerPrivacyTexts } from '../src/learner-privacy-locale.js';

type Event = { preventDefault: () => void; returnValue?: string };
type Handler = (event?: Event) => void | Promise<void>;
interface Element {
  tagName: string;
  children: Element[];
  dataset: Record<string, string>;
  attributes: Map<string, string>;
  textContent: string;
  value: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  indeterminate: boolean;
  className: string;
  type: string;
  style: Record<string, string>;
  onclick?: Handler;
  onchange?: Handler;
  oninput?: (event?: Event) => void;
  onsubmit?: Handler;
  append: (...elements: Array<Element | string>) => void;
  prepend: (...elements: Array<Element | string>) => void;
  replaceChildren: (...elements: Array<Element | string>) => void;
  setAttribute: (key: string, value: string) => void;
  getAttribute: (key: string) => string | null;
  querySelectorAll: (selector: string) => Element[];
  after?: (...elements: Element[]) => void;
  focus: ReturnType<typeof vi.fn>;
  remove: () => void;
}
const jsonBody = (body: unknown): Record<string, unknown> => {
  if (typeof body !== 'string') throw new Error('Expected JSON request');
  return JSON.parse(body) as Record<string, unknown>;
};
const requestPath = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
const matches = (element: Element, selector: string) => {
  if (selector === 'input') return element.tagName === 'input';
  if (selector.includes('data-method'))
    return 'method' in element.dataset && (!selector.includes(':checked') || element.checked);
  if (selector.includes('data-group')) return 'group' in element.dataset;
  if (selector.includes('data-feeling'))
    return (
      'feeling' in element.dataset &&
      (!selector.includes('aria-pressed') || element.getAttribute('aria-pressed') === 'true')
    );
  return false;
};
const element = (tagName = 'div'): Element => {
  const item: Element = {
    tagName,
    children: [],
    dataset: {},
    attributes: new Map(),
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    checked: false,
    indeterminate: false,
    className: '',
    type: '',
    style: {},
    append: (...children) => {
      for (const child of children) {
        if (typeof child === 'string') item.textContent += child;
        else item.children.push(child);
      }
    },
    prepend: (...children) => {
      const elements: Element[] = [];
      for (const child of children) {
        if (typeof child === 'string') item.textContent = child + item.textContent;
        else elements.push(child);
      }
      item.children.unshift(...elements);
    },
    replaceChildren: (...children) => {
      item.children = [];
      item.textContent = '';
      item.append(...children);
    },
    setAttribute: (key, value) => {
      item.attributes.set(key, value);
    },
    getAttribute: (key) => item.attributes.get(key) ?? null,
    querySelectorAll: (selector) =>
      item.children.flatMap((child) => [
        ...(matches(child, selector) ? [child] : []),
        ...child.querySelectorAll(selector)
      ]),
    remove: () => {},
    focus: vi.fn()
  };
  Object.defineProperty(item, 'innerHTML', {
    set() {
      throw new Error('Unsafe HTML write');
    }
  });
  return item;
};

const fixture = (kind: AdminLearnerPage, locale: 'en' | 'zh_TW' = 'en') => {
  const nodes = new Map<string, Element>(),
    parents = new Map<Element, Element>();
  const create = (tag = 'div') => {
    const e = element(tag),
      append = e.append;
    e.append = (...children) => {
      for (const child of children) if (typeof child !== 'string') parents.set(child, e);
      append(...children);
    };
    e.after = (...elements) => {
      const p = parents.get(e);
      if (!p) return;
      const idx = p.children.indexOf(e);
      p.children.splice(idx + 1, 0, ...elements);
      for (const child of elements) parents.set(child, p);
    };
    e.remove = () => {
      const p = parents.get(e);
      if (p) p.children = p.children.filter((c) => c !== e);
    };
    return e;
  };
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, create());
    return nodes.get(id)!;
  };
  const listeners = new Map<string, Handler>(),
    confirm = vi.fn(() => true);
  const window: {
    addEventListener: (n: string, h: Handler) => void;
    qigongJournalMayLeave?: () => boolean;
  } = {
    addEventListener: (n, h) => {
      listeners.set(n, h);
    }
  };
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    let data: unknown = {};
    const path = requestPath(input);
    if (path.includes('privacy-policy/publish')) data = { published: true };
    else if (path.includes('privacy-policy'))
      data =
        init?.method === 'POST'
          ? {
              version: 'baiyin-checkin-supplement-v1',
              hash: 'b'.repeat(64),
              active: false,
              contentZhTw: '# Updated ZH\n\nEdited <script>safe</script>',
              contentEn: '# Updated EN\n\nEdited English',
              updatedAt: '2026-12-10T01:00:00.000Z'
            }
          : {
              version: 'baiyin-checkin-supplement-v1',
              hash: 'a'.repeat(64),
              active: false,
              contentZhTw: '# Initial ZH\n\nInitial text',
              contentEn: '# Initial EN\n\nInitial text',
              updatedAt: '2026-12-06T00:00:00.000Z'
            };
    else if (init?.method === 'POST') data = { status: 'suspended', version: 2 };
    else if (kind === 'learners')
      data = {
        page: 1,
        limit: 50,
        total: 1,
        summary: {
          totalLearners: 1,
          activeCount: 1,
          suspendedCount: 0,
          attentionCount: 1,
          pendingApplicationsCount: 2
        },
        regions: [
          { id: '11111111-1111-4111-8111-111111111111', code: 'tw-general', name: 'Taiwan' }
        ],
        entries: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            name: 'Literal <script>learner</script>',
            email: 'literal+<script>@example.test',
            phone: '+886912345678',
            status: 'active',
            version: 1,
            regionName: 'Taiwan',
            platforms: ['telegram'],
            privacyStatus: 'pending',
            reflectionConsent: null,
            totalCheckins: 3,
            lastCheckinDate: '2026-12-08',
            notices: ['privacy_pending']
          }
        ]
      };
    else
      data = {
        page: 1,
        total: 1,
        entries: [
          {
            alias: 'Literal <b>alias</b>',
            date: '2026-10-10',
            methods: ['Dayan'],
            practiceNote: 'Literal <script>reflection</script>',
            feelingTags: ['Relaxed']
          }
        ]
      };
    return new Response(JSON.stringify(data));
  });
  const html = renderAdminLearnerPage(kind, locale, true);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw Error('Missing script');
  new Script(script.slice(script.indexOf('const learnerAdminConfig='))).runInNewContext({
    document: {
      getElementById: get,
      createElement: create,
      cookie: '__Host-qigong-admin-csrf=test-csrf'
    },
    window,
    confirm,
    fetch: fetchMock,
    AbortSignal,
    URLSearchParams
  });
  const descend = (e: Element): Element[] => e.children.flatMap((c) => [c, ...descend(c)]);
  return {
    get,
    fetchMock,
    confirm,
    window,
    listeners,
    descend,
    html,
    t: learnerPrivacyTexts(locale),
    d: adminLearnerDirectoryTexts(locale)
  };
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await setImmediate();
};
describe('Scoped suspension and publication generated pages', () => {
  it.each(['en', 'zh_TW'] as const)(
    'parses %s pages and renders shared content as literal text',
    async (locale) => {
      for (const kind of ['learners', 'shared', 'privacy'] as const) {
        const f = fixture(kind, locale);
        await settle();
        expect(f.get('status').textContent).not.toBe(f.t.failed);
        if (kind === 'learners') {
          const rendered = f.descend(f.get('learner-entries'));
          expect(rendered.some((n) => n.textContent.includes('<script>learner</script>'))).toBe(
            true
          );
          expect(
            rendered.some((n) => n.textContent.includes('literal+<script>@example.test'))
          ).toBe(true);
          expect(rendered.some((n) => n.textContent === f.d.notices.privacy_pending)).toBe(true);
          expect(f.get('kpi-attention').textContent).toBe('1');
          expect(f.get('learner-pending-banner').hidden).toBe(false);
        }
        if (kind === 'shared')
          expect(
            f
              .descend(f.get('learner-entries'))
              .some((n) => n.textContent.includes('<script>reflection</script>'))
          ).toBe(true);
      }
    }
  );
  it.each(['en', 'zh_TW'] as const)(
    'keeps failed %s reasons, guards changed edits, and sends CSRF/versioned suspension',
    async (locale) => {
      const f = fixture('learners', locale);
      await settle();
      const entries = f.get('learner-entries');
      const row = f.descend(entries).find((n) => n.tagName === 'tbody')!.children[0]!;
      await f
        .descend(row)
        .find((n) => n.tagName === 'button')!
        .onclick?.();
      const tbody = f.descend(entries).find((n) => n.tagName === 'tbody')!;
      const actionRow = tbody.children[1]!;
      const input = f.descend(actionRow).find((n) => n.tagName === 'textarea')!;
      input.value = 'Course paused';
      f.confirm.mockReturnValue(false);
      expect(f.window.qigongJournalMayLeave?.()).toBe(false);
      f.confirm.mockReturnValue(true);
      f.fetchMock.mockResolvedValueOnce(new Response('{}', { status: 409 }));
      const submit = f.descend(actionRow).find((n) => n.tagName === 'button')!;
      await submit.onclick?.();
      expect(input.value).toBe('Course paused');
      expect(f.get('status').textContent).toBe(f.t.conflict);
      await submit.onclick?.();
      const request = f.fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')![1]!;
      expect(request.headers).toMatchObject({ 'x-csrf-token': 'test-csrf' });
      expect(jsonBody(request.body)).toEqual({ version: 1, reason: 'Course paused' });
      expect(f.descend(row).some((n) => n.textContent === f.t.inactive)).toBe(true);
      expect(f.descend(row).some((n) => n.textContent.includes('Course paused'))).toBe(true);
      expect(tbody.children).toHaveLength(1);
      expect(f.window.qigongJournalMayLeave?.()).toBe(true);
    }
  );
  it('supports filtering by attention and searching by email/name', async () => {
    const f = fixture('learners', 'zh_TW');
    await settle();
    f.get('learner-query').value = 'example.test';
    await f.get('kpi-attention-filter').onclick?.();
    await settle();
    const lastUrl = requestPath(f.fetchMock.mock.calls.at(-1)![0]);
    const params = new URLSearchParams(lastUrl.split('?')[1]);
    expect(params.get('q')).toBe('example.test');
    expect(params.get('attention')).toBe('attention');
    expect(params.get('limit')).toBe('50');
  });
  it('rejects NUL in publication reasons before submitting', async () => {
    const f = fixture('privacy');
    await settle();
    f.get('policy-reason').value = 'Bad' + String.fromCharCode(0) + 'reason';
    await f.get('policy-publish').onclick?.();
    expect(f.get('status').textContent).toBe(f.t.invalid);
    expect(f.fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
  });
  it('requires a reviewed publication reason and retains it on failure', async () => {
    const f = fixture('privacy');
    await settle();
    await f.get('policy-publish').onclick?.();
    expect(f.fetchMock.mock.calls.some((c) => c[1]?.method === 'POST')).toBe(false);
    f.get('policy-reason').value = 'Operator reviewed';
    f.fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await f.get('policy-publish').onclick?.();
    expect(f.get('policy-reason').value).toBe('Operator reviewed');
    await f.get('policy-publish').onclick?.();
    expect(f.get('policy-reason').value).toBe('');
    expect(f.get('policy-publish').disabled).toBe(true);
  });
  it('supports editing privacy policy content, updating preview safely, and guarding unsaved changes', async () => {
    const f = fixture('privacy', 'zh_TW');
    await settle();
    expect(f.get('policy-content-zh').value).toBe('# Initial ZH\n\nInitial text');
    expect(f.window.qigongJournalMayLeave?.()).toBe(true);

    f.get('policy-content-zh').value = '# Updated ZH\n\nEdited <script>safe</script>';
    f.get('policy-content-en').value = '# Updated EN\n\nEdited English';
    f.get('policy-edit-reason').value = 'Updated wording';
    f.get('policy-reason').value = 'Publish while dirty';
    await f.get('policy-publish').onclick?.();
    expect(
      f.fetchMock.mock.calls.some(
        (c) => requestPath(c[0]) === '/admin/api/privacy-policy/publish' && c[1]?.method === 'POST'
      )
    ).toBe(false);
    f.get('policy-reason').value = '';
    f.confirm.mockReturnValue(false);
    expect(f.window.qigongJournalMayLeave?.()).toBe(false);
    f.confirm.mockReturnValue(true);

    f.fetchMock.mockResolvedValueOnce(new Response('{}', { status: 409 }));
    await f.get('policy-save').onclick?.();
    expect(f.get('status').textContent).toBe(f.t.conflict);
    expect(f.get('policy-edit-reason').value).toBe('Updated wording');

    await f.get('policy-save').onclick?.();
    const saveCall = f.fetchMock.mock.calls.find(
      (c) => requestPath(c[0]) === '/admin/api/privacy-policy' && c[1]?.method === 'POST'
    );
    expect(saveCall).toBeTruthy();
    expect(jsonBody(saveCall![1]!.body)).toEqual({
      version: 'baiyin-checkin-supplement-v1',
      expectedHash: 'a'.repeat(64),
      contentZhTw: '# Updated ZH\n\nEdited <script>safe</script>',
      contentEn: '# Updated EN\n\nEdited English',
      reason: 'Updated wording'
    });
    expect(f.get('policy-edit-reason').value).toBe('');
    expect(
      f
        .descend(f.get('policy-preview'))
        .some((n) => n.textContent.includes('<script>safe</script>'))
    ).toBe(true);
    expect(f.window.qigongJournalMayLeave?.()).toBe(true);

    f.get('policy-reason').value = 'Publish edited policy';
    await f.get('policy-publish').onclick?.();
    const publishCall = f.fetchMock.mock.calls.find(
      (c) => requestPath(c[0]) === '/admin/api/privacy-policy/publish' && c[1]?.method === 'POST'
    );
    expect(jsonBody(publishCall![1]!.body)).toEqual({
      version: 'baiyin-checkin-supplement-v1',
      hash: 'b'.repeat(64),
      reason: 'Publish edited policy'
    });
  });
});
