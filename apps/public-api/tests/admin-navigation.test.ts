import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { renderAdminShell, type AdminPage } from '../src/admin-dashboard.js';
import type { AdminLocale } from '../src/admin-locale.js';
type Event = { target: { closest: (selector: string) => Node | null }; preventDefault: () => void };
type Handler = (event: Event) => unknown;
interface Node {
  hidden: boolean;
  value: string;
  open: boolean;
  href: string;
  dataset: Record<string, string>;
  links: Node[];
  listeners: Map<string, Handler>;
  attributes: Map<string, string>;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  querySelectorAll: (selector: string) => Node[];
  addEventListener: (event: string, handler: Handler) => void;
}
const make = (): Node => {
  const node: Node = {
    hidden: false,
    value: '',
    open: true,
    href: '',
    dataset: {},
    links: [],
    listeners: new Map(),
    attributes: new Map(),
    setAttribute: (name, value) => {
      node.attributes.set(name, value);
    },
    removeAttribute: (name) => {
      node.attributes.delete(name);
    },
    querySelectorAll: () => node.links,
    addEventListener: (event, handler) => {
      node.listeners.set(event, handler);
    }
  };
  return node;
};
const fixture = (
  locale: AdminLocale = 'zh_TW',
  options: {
    allowed?: boolean;
    page?: AdminPage;
    path?: string;
    channelInvites?: boolean;
    achievements?: boolean;
    management?: boolean;
    suiteManagement?: boolean;
    suitePeople?: boolean;
    admin?: boolean;
    mobile?: boolean;
    fail?: boolean;
  } = {}
) => {
  const html = renderAdminShell(options.page ?? 'tags', '', '', locale, options.admin ?? false),
    nodes = new Map<string, Node>();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) nodes.set(m[1]!, make());
  const groups = new Map<string, Node>();
  const links: Node[] = [];
  for (const section of html.matchAll(/<details class="nav-group"([^>]*)>([\s\S]*?)<\/details>/g)) {
    const id = /data-nav-group="([^"]+)"/.exec(section[1]!)![1]!,
      group = make();
    group.hidden = /\bhidden\b/.test(section[1]!);
    group.open = /\bopen\b/.test(section[1]!);
    if (section[1]!.includes('data-current-group="true"'))
      group.attributes.set('data-current-group', 'true');
    groups.set(id, group);
    for (const anchor of section[2]!.matchAll(/<a ([^>]+)>/g)) {
      const link = make(),
        attrs = anchor[1]!;
      link.href = /href="([^"]+)"/.exec(attrs)![1]!;
      link.hidden = /\bhidden\b/.test(attrs);
      if (attrs.includes('aria-current="page"')) link.attributes.set('aria-current', 'page');
      const page = /data-journal-nav="([^"]+)"/.exec(attrs)?.[1];
      if (page) link.dataset.journalNav = page;
      const suite = /data-venue-suite-nav="([^"]+)"/.exec(attrs)?.[1];
      if (suite) link.dataset.venueSuiteNav = suite;
      if (attrs.includes('data-line-invites-nav')) link.dataset.invites = 'true';
      if (attrs.includes('data-channel-invites-nav')) link.dataset.channelInvites = 'true';
      if (attrs.includes('data-achievements-nav')) link.dataset.achievements = 'true';
      if (attrs.includes('data-achievement-management-nav')) link.dataset.management = 'true';
      group.links.push(link);
      links.push(link);
    }
  }
  let resize: (() => void) | undefined;
  const media = {
    matches: options.mobile ?? false,
    addEventListener: (_event: string, handler: () => void) => {
      resize = handler;
    }
  };
  const mayLeave = vi.fn(() => true),
    location = {
      href:
        'https://checkin.baiyinqigong.org' +
        (options.path ?? '/admin/practice-feeling-tags') +
        '?lang=' +
        locale,
      assign: vi.fn()
    };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    if (options.fail) throw Error('Synthetic transport failure');
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return Response.json(
      url.includes('venue-suite')
        ? { management: options.suiteManagement ?? false, people: options.suitePeople ?? false }
        : url.includes('achievement-management')
          ? { canManage: options.management ?? false }
          : url.includes('channel-invites')
            ? { canManage: options.channelInvites ?? options.allowed ?? false }
            : url.includes('line-invites')
              ? { canManage: options.allowed ?? false }
              : url.includes('achievements')
                ? { canReadAchievements: options.achievements ?? options.allowed ?? false }
                : {
                    canReadJournal: options.allowed ?? false,
                    canManageTags: options.allowed ?? false,
                    canManageLearners: options.allowed ?? false,
                    canImportRoster: options.allowed ?? false,
                    canReadShared: options.allowed ?? false,
                    canPublishPrivacy: options.allowed ?? false
                  }
    );
  });
  const document = {
    cookie: '',
    getElementById: (id: string) => nodes.get(id),
    querySelectorAll: (selector: string) =>
      selector === '[data-nav-group]'
        ? [...groups.values()]
        : selector === '[data-journal-nav]'
          ? links.filter((link) => link.dataset.journalNav)
          : selector === '[data-channel-invites-nav]'
            ? links.filter((link) => link.dataset.channelInvites)
            : selector === '[data-line-invites-nav]'
              ? links.filter((link) => link.dataset.invites)
              : selector === '[data-achievements-nav]'
                ? links.filter((link) => link.dataset.achievements)
                : selector === '[data-achievement-management-nav]'
                  ? links.filter((link) => link.dataset.management)
                  : selector === '[data-venue-suite-nav]'
                    ? links.filter((link) => link.dataset.venueSuiteNav)
                    : []
  };
  const context = vm.createContext({
    document,
    window: { qigongJournalMayLeave: mayLeave },
    location,
    fetch,
    confirm: () => true,
    URL,
    matchMedia: () => media
  });
  for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
    new vm.Script(script[1]!).runInContext(context);
  return {
    html,
    groups,
    links,
    nodes,
    fetch,
    mayLeave,
    location,
    resize: (mobile: boolean) => {
      media.matches = mobile;
      resize?.();
    }
  };
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await setImmediate();
};
describe('Compact grouped admin navigation', () => {
  it('shares density tokens while keeping touch targets and form fonts independently accessible', () => {
    const html = fixture().html;
    expect(html).toContain('--admin-input-font:.875rem');
    expect(html).toContain('--admin-control-height:34px');
    expect(html).toContain('font-size:var(--admin-input-font)');
    expect(html).toContain('@media(max-width:760px),(pointer:coarse)');
    expect(html).toContain('--admin-control-height:44px; --admin-input-font:1rem');
    expect(html).toContain(
      'textarea { display:block; width:100%; min-height:var(--admin-textarea-height); resize:vertical; }'
    );
    expect(html).toContain('.access-error:empty { min-height:0; margin:0; }');
  });
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'preserves ordered routes and reveals granted navigation links in %s',
    async (locale) => {
      const f = fixture(locale, { allowed: true, admin: true });
      await settle();
      expect([...f.groups.keys()]).toEqual([
        'reports',
        'learners',
        'journal',
        'settings',
        'venue-suite'
      ]);
      expect(f.groups.get('venue-suite')?.links.map((link) => link.href)).toEqual([
        '/admin/venue-management?lang=' + locale,
        '/admin/venue-weekend-attendance?lang=' + locale,
        '/admin/venue-learner-attendance?lang=' + locale,
        '/admin/venue-people'
      ]);
      const expected = {
        reports: ['/admin/', '/admin/leaderboard', '/admin/achievements', '/admin/method-analysis'],
        learners: [
          '/admin/applications',
          '/admin/learners',
          '/admin/learner-roster',
          '/admin/line-invites',
          '/admin/channel-invites',
          '/admin/practice-guidance'
        ],
        journal: ['/admin/journal', '/admin/shared-journal', '/admin/practice-feeling-tags'],
        settings: [
          '/admin/administrators',
          '/admin/privacy-policy',
          '/admin/notifications',
          '/admin/achievement-management',
          '/admin/mcp-operations'
        ]
      };
      for (const [key, paths] of Object.entries(expected))
        expect(f.groups.get(key)?.links.map((link) => link.href)).toEqual(
          paths.map((path) => path + '?lang=' + locale)
        );
      expect(f.html).toContain('aria-current="page"');
      expect(f.html).toContain('aria-labelledby="nav-group-journal"');
      expect(f.groups.get('journal')?.hidden).toBe(false);
      expect(f.links.filter((link) => link.dataset.journalNav && link.hidden)).toEqual([]);
    }
  );
  const sidebarCopy: Record<AdminLocale, string> = {
    en: `Bai Yin Qigong | Student Portal
      Reports | Overview | Leaderboard | Achievements | Practice Analysis | Group Practice Attendance · Reports
      Student Management | Learner Applications | Access Rights | Import Students | LINE invitations | Telegram / WhatsApp invitations | Practice Guides
      Insights & Tags | Practice Feed | Check-in History | Edit feeling tags
      Settings | Admin access | Privacy policy management | Notifications | Activity and achievement management | Group Practice Attendance · Venues | MCP Operation Approvals
      GP Attendance | Venues | Weekend Attendance | Attendance History | Personnel / CSV
      Log Out`,
    zh_TW: `白雁氣功 | 學員與練功管理平台
      報表與分析 | 總覽 | 排行榜 | 成就榜 | 功法分析 | 團練場出席管理 · 出席報表
      學員管理 | 學員申請管理 | 學員使用資格 | 學員名單匯入 | LINE 學員邀請 | Telegram／WhatsApp邀請 | 練功指引管理
      心得與標籤 | 練功心得流 | 共享打卡歷史 | 編輯快速標籤
      系統與個人設定 | 管理員權限 | 隱私權政策管理 | 我的通知設定 | 活動與成就管理 | 團練場出席管理 · 場地設定 | MCP 操作核准
      團練場出席管理 | 場地設定 | 週末出席報表 | 學員出席歷程 | 人員／CSV
      登出`,
    zh_CN: `白雁气功 | 学员与练功管理平台
      报表与分析 | 总览 | 排行榜 | 成就榜 | 功法分析 | 团练场出席管理 · 出席报表
      学员管理 | 学员申请管理 | 学员使用资格 | 學員名單匯入 | LINE 学员邀请 | Telegram／WhatsApp邀请 | 练功指引管理
      心得与标签 | 练功心得流 | 共享打卡历史 | 编辑快速标签
      系统与个人设定 | 管理员权限 | 隐私权政策管理 | 我的通知设定 | 活动与成就管理 | 团练场出席管理 · 场地设置 | MCP 操作核准
      团练场出席管理 | 场地设置 | 周末出席报表 | 学员出席历程 | 人员／CSV
      登出`
  };
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'renders the exact ordered sidebar copy in %s',
    (locale) => {
      const html = renderAdminShell('overview', '', '', locale, true, true);
      const sidebar = /<aside class="sidebar">([\s\S]*?)<\/aside>/.exec(html)?.[1];
      if (!sidebar) throw new Error('Missing sidebar');
      const labels = Array.from(
        sidebar.matchAll(
          /<(?:span class="brand-title-text"|small|summary class="nav-group-title"[^>]*|a [^>]*|button id="logout"[^>]*)>([^<]+)</g
        ),
        ([, label]) => label
      );
      expect(labels).toEqual(sidebarCopy[locale].split(/[|\n]/).map((label) => label.trim()));
    }
  );
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'starts capability-dependent groups hidden and requires the existing admin-access grant in %s',
    async (locale) => {
      const f = fixture(locale);
      expect(f.groups.get('journal')?.hidden).toBe(true);
      await settle();
      expect(f.groups.get('journal')?.hidden).toBe(true);
      expect(
        f.links
          .filter((link) => link.dataset.journalNav || link.dataset.invites)
          .every((link) => link.hidden)
      ).toBe(true);
      expect(f.links.some((link) => link.href.startsWith('/admin/administrators'))).toBe(false);
      expect(f.groups.get('settings')?.links.some((link) => !link.hidden)).toBe(true);
    }
  );
  it('requires an independent channel-invitation capability and fails closed', async () => {
    const granted = fixture('en', { channelInvites: true });
    const denied = fixture('en', { allowed: true, channelInvites: false });
    const failed = fixture('en', { channelInvites: true, fail: true });
    expect(granted.links.find((link) => link.dataset.channelInvites)?.hidden).toBe(true);
    await settle();
    expect(granted.links.find((link) => link.dataset.channelInvites)?.hidden).toBe(false);
    expect(denied.links.find((link) => link.dataset.channelInvites)?.hidden).toBe(true);
    expect(failed.links.find((link) => link.dataset.channelInvites)?.hidden).toBe(true);
  });
  it('requires an independent reporting capability for the achievement link', async () => {
    const granted = fixture('en', { achievements: true });
    const denied = fixture('en', { allowed: true, achievements: false });
    const failed = fixture('en', { achievements: true, fail: true });
    expect(granted.links.find((link) => link.dataset.achievements)?.hidden).toBe(true);
    await settle();
    expect(granted.links.find((link) => link.dataset.achievements)?.hidden).toBe(false);
    expect(denied.links.find((link) => link.dataset.achievements)?.hidden).toBe(true);
    expect(failed.links.find((link) => link.dataset.achievements)?.hidden).toBe(true);
    expect(granted.groups.get('journal')?.hidden).toBe(true);
  });
  it('requires a separate management capability rather than inferring it from ordinary reports', async () => {
    const ordinary = fixture('en', { allowed: true }),
      manager = fixture('en', { management: true }),
      failed = fixture('en', { management: true, fail: true });
    await settle();
    expect(ordinary.links.find((link) => link.dataset.management)?.hidden).toBe(true);
    expect(manager.links.find((link) => link.dataset.management)?.hidden).toBe(false);
    expect(failed.links.find((link) => link.dataset.management)?.hidden).toBe(true);
    expect(manager.groups.get('settings')?.open).toBe(false);
  });
  it('shows only independently enabled suite shell links, leaving disabled or failed flags hidden', async () => {
    const settings = fixture('en', { suiteManagement: true });
    const people = fixture('en', { suitePeople: true });
    const disabled = fixture('en', { allowed: true });
    const failed = fixture('en', { suiteManagement: true, suitePeople: true, fail: true });
    await settle();
    for (const [view, key] of [
      [settings, 'management'],
      [people, 'people']
    ] as const) {
      expect(view.groups.get('venue-suite')?.hidden).toBe(false);
      expect(view.links.find((link) => link.dataset.venueSuiteNav === key)?.hidden).toBe(false);
      expect(
        view.links.find((link) => link.dataset.venueSuiteNav && link.dataset.venueSuiteNav !== key)
          ?.hidden
      ).toBe(true);
    }
    expect(disabled.groups.get('venue-suite')?.hidden).toBe(true);
    expect(failed.groups.get('venue-suite')?.hidden).toBe(true);
  });
  it('keeps capability links and empty headings hidden on failed permission requests', async () => {
    const f = fixture('en', { fail: true });
    await settle();
    expect(f.groups.get('journal')?.hidden).toBe(true);
    expect(
      f.links
        .filter((link) => link.dataset.journalNav || link.dataset.invites)
        .every((link) => link.hidden)
    ).toBe(true);
  });
  it.each([true, false])(
    'uses native disclosure and restores visible desktop navigation after mobile=%s',
    (mobile) => {
      const f = fixture('en', { mobile }),
        details = f.nodes.get('admin-nav-disclosure')!;
      expect(details.open).toBe(!mobile);
      f.resize(false);
      expect(details.open).toBe(true);
      f.resize(true);
      expect(details.open).toBe(false);
      expect(f.html).toContain('<summary>');
    }
  );
  it.each(['zh_TW', 'zh_CN', 'en'] as const)(
    'opens only the current category in %s once its capabilities arrive',
    async (locale) => {
      const f = fixture(locale, { allowed: true, admin: true });
      expect(f.groups.get('journal')?.open).toBe(false);
      await settle();
      expect(f.groups.size).toBe(5);
      expect([...f.groups].filter(([, group]) => group.open).map(([id]) => id)).toEqual([
        'journal'
      ]);
      expect(
        f.links
          .filter((link) => link.attributes.get('aria-current') === 'page')
          .map((link) => link.href)
      ).toEqual(['/admin/practice-feeling-tags?lang=' + locale]);
      expect(f.html.match(/name="admin-navigation-groups"/g)).toHaveLength(5);
      expect(f.html).toContain('data-current-group="true"');
      expect(f.html).toContain('.nav-group:not([open]) > .nav-group-links { display:none; }');
      expect(f.html).toContain(".nav-group-title::after { content:'+';");
    }
  );
  it.each([
    ['fieldSchedule', '/admin/venue-management'],
    ['venueWeekendAttendance', '/admin/venue-weekend-attendance'],
    ['venueLearnerAttendance', '/admin/venue-learner-attendance']
  ] as const)('opens and highlights %s only when its own link is visible', async (page, path) => {
    const allowed = fixture('en', {
      page,
      path,
      mobile: true,
      suiteManagement: true,
      suitePeople: true
    });
    const denied = fixture('en', {
      page,
      path,
      suiteManagement: page !== 'fieldSchedule',
      suitePeople: page === 'fieldSchedule'
    });
    await settle();
    expect(allowed.nodes.get('admin-nav-disclosure')?.open).toBe(true);
    expect(allowed.groups.get('venue-suite')?.open).toBe(true);
    expect(allowed.groups.get('venue-suite')?.attributes.get('data-current-group')).toBe('true');
    expect(
      allowed.links.filter((link) => link.attributes.has('aria-current')).map((link) => link.href)
    ).toEqual([path + '?lang=en']);
    expect(denied.groups.get('venue-suite')?.open).toBe(false);
    expect(denied.links.some((link) => link.attributes.has('aria-current'))).toBe(false);
  });
  it('opens a page with a visible link without waiting for capabilities', () => {
    const f = fixture('en', { page: 'review', path: '/admin/applications' });
    expect(f.groups.get('learners')?.open).toBe(true);
    expect(
      f.links
        .find((link) => link.href.startsWith('/admin/applications?'))
        ?.attributes.get('aria-current')
    ).toBe('page');
  });
  it('opens only the requested category without navigation, fetching or a draft veto', async () => {
    const f = fixture('en', { allowed: true });
    await settle();
    const reports = f.groups.get('reports')!,
      learners = f.groups.get('learners')!;
    const event = { target: { closest: () => null }, preventDefault: vi.fn() },
      calls = f.fetch.mock.calls.length;
    reports.open = true;
    reports.listeners.get('toggle')!(event);
    expect(reports.open).toBe(true);
    learners.open = true;
    learners.listeners.get('toggle')!(event);
    expect(learners.open).toBe(true);
    expect(reports.open).toBe(false);
    reports.listeners.get('toggle')!(event);
    expect(learners.open).toBe(true);
    learners.open = false;
    learners.listeners.get('toggle')!(event);
    expect([...f.groups.values()].every((group) => !group.open)).toBe(true);
    expect(f.fetch).toHaveBeenCalledTimes(calls);
    expect(f.mayLeave).not.toHaveBeenCalled();
    expect(f.location.assign).not.toHaveBeenCalled();
  });
  it('closes empty or denied groups when pending capability results settle', async () => {
    const f = fixture('en', { fail: true }),
      journal = f.groups.get('journal')!;
    journal.open = true;
    journal.hidden = false;
    await settle();
    expect(journal.hidden).toBe(true);
    expect(journal.open).toBe(false);
    journal.open = true;
    journal.listeners.get('toggle')!({ target: { closest: () => null }, preventDefault: vi.fn() });
    expect(journal.open).toBe(false);
    expect(journal.links.every((link) => link.hidden)).toBe(true);
  });
  it('preserves manual category changes on resize and restores the destination category on a new page', async () => {
    const f = fixture('en', { allowed: true });
    await settle();
    const journal = f.groups.get('journal')!;
    journal.open = true;
    journal.listeners.get('toggle')!({ target: { closest: () => null }, preventDefault: vi.fn() });
    f.resize(true);
    f.resize(false);
    expect(journal.open).toBe(true);
    expect([...f.groups.values()].filter((group) => group.open)).toHaveLength(1);
    const fresh = fixture('en', { allowed: true, page: 'review', path: '/admin/applications' });
    await settle();
    expect([...fresh.groups].filter(([, group]) => group.open).map(([id]) => id)).toEqual([
      'learners'
    ]);
  });
  it('does not override another category opened before the active link becomes visible', async () => {
    const f = fixture('en', { allowed: true });
    const reports = f.groups.get('reports')!;
    reports.open = true;
    reports.listeners.get('toggle')!({ target: { closest: () => null }, preventDefault: vi.fn() });
    await settle();
    expect(reports.open).toBe(true);
    expect(f.groups.get('journal')?.open).toBe(false);
    expect(
      f.links.find((link) => link.dataset.journalNav === 'tags')?.attributes.get('aria-current')
    ).toBe('page');
  });
  it('retains the existing unsaved-draft navigation veto through grouped links', () => {
    const f = fixture();
    f.mayLeave.mockReturnValue(false);
    const preventDefault = vi.fn();
    f.nodes.get('admin-navigation')!.listeners.get('click')!({
      target: { closest: () => f.links[0]! },
      preventDefault
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(f.location.assign).not.toHaveBeenCalled();
  });
});
