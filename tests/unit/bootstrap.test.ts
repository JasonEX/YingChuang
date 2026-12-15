import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';

import type { LaunchCallback, LaunchEvent } from '@/core/AutoEnableManager';

/** A non-progressive launch: one chapter, already complete. */
function completeEvent(chapter: unknown, rule?: unknown): LaunchEvent {
  return {
    stage: 'complete',
    chapter,
    rule,
  } as unknown as LaunchEvent;
}

let configStore: {
  load: () => Promise<void>;
  flushSave: () => Promise<void>;
  setCustomCSS: (css: string) => void;
  updateProtection: (settings: { mode: 'standard' | 'aggressive' }) => void;
  protection: {
    blockRedirects: boolean;
    enableRightClick: boolean;
    enableSelection: boolean;
    blockPopups: boolean;
    mode: 'standard' | 'aggressive';
  };
};
let readerStore: {
  activate: () => void;
  deactivate: () => void;
  setChapter: (chapter: { url?: string }, rule?: unknown) => string;
  beginChapterSections: (entryId: string, progress: unknown, abort: () => void) => boolean;
  cancelChapterSections: (entryId: string, reason: 'aborted' | 'failed') => void;
  sectionDelivery: (id: string) => import('@/core/auto-enable/SectionMerger').SectionDelivery;
  appendChapterSection: (entryId: string, delta: unknown) => Promise<boolean>;
  completeChapterSections: (
    entryId: string,
    chapter: unknown,
    rule?: unknown,
    info?: { truncated?: boolean }
  ) => Promise<boolean>;
  showToast: (message: string, type?: 'info' | 'error') => void;
  currentChapterIndex: number;
  chapters: Array<{ chapter: { url?: string } }>;
};

const {
  mockActivateProtection,
  mockDeactivateProtection,
  mockGetAutoEnableManager,
  mockGetRuleManager,
  mockGetSitePreference,
  mockRemoveOverlays,
  mockSetSitePreference,
} = vi.hoisted(() => ({
  mockActivateProtection: vi.fn(),
  mockDeactivateProtection: vi.fn(),
  mockGetAutoEnableManager: vi.fn(),
  mockGetRuleManager: vi.fn(),
  mockGetSitePreference: vi.fn(),
  mockRemoveOverlays: vi.fn(),
  mockSetSitePreference: vi.fn(),
}));

vi.mock('@/core/AutoEnableManager', () => ({
  getAutoEnableManager: (opts: unknown) => mockGetAutoEnableManager(opts),
}));

vi.mock('@/core/rules/RuleManager', () => ({
  getRuleManager: () => mockGetRuleManager(),
}));

vi.mock('@/core/protection', () => ({
  getSiteProtection: () => ({
    activate: mockActivateProtection,
    deactivate: mockDeactivateProtection,
    removeOverlays: mockRemoveOverlays,
  }),
}));

vi.mock('@/core/rules/RuleStorage', () => ({
  getRuleStorage: () => ({
    getSitePreference: mockGetSitePreference,
    setSitePreference: mockSetSitePreference,
  }),
}));

vi.mock('@/ui/stores/config', () => ({
  toProtectionOptions: (protection: unknown) => protection,
  useConfigStore: () => configStore,
}));

vi.mock('@/ui/stores/reader', () => ({
  useReaderStore: () => readerStore,
}));

vi.mock('@/ui/components/reader', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    ReaderView: defineComponent({
      name: 'ReaderViewStub',
      props: {
        onProtectionModeChange: { type: Function, required: false },
      },
      setup(props) {
        return () =>
          h('div', { id: 'reader-view-stub' }, [
            h(
              'button',
              {
                id: 'protection-mode-trigger',
                onClick: () => props.onProtectionModeChange?.('aggressive'),
              },
              'aggressive'
            ),
          ]);
      },
    }),
  };
});

vi.mock('@/ui/components/entry', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    ReaderEntryButton: defineComponent({
      name: 'ReaderEntryButtonStub',
      emits: ['enter'],
      setup(_props, { emit }) {
        return () =>
          h('button', { id: 'mnr-entry-button', onClick: () => emit('enter') }, '进入阅读模式');
      },
    }),
  };
});

describe('bootstrap', () => {
  let dom: JSDOM;

  /** A chapter on a site the user exited the reader on loads with only the manual entry. */
  async function loadDisabledSiteChapter(): Promise<typeof import('@/bootstrap')> {
    mockGetSitePreference.mockReturnValue({ enabled: false, timestamp: 1 });
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'complete' });
    const bootstrap = await import('@/bootstrap');
    await vi.waitFor(() => expect(document.getElementById('mnr-entry-root')).not.toBeNull());
    return bootstrap;
  }

  beforeEach(() => {
    vi.resetModules();
    mockActivateProtection.mockReset();
    mockDeactivateProtection.mockReset();
    mockGetAutoEnableManager.mockReset();
    mockGetRuleManager.mockReset();
    mockGetSitePreference.mockReset();
    mockRemoveOverlays.mockReset();
    mockSetSitePreference.mockReset();
    mockGetRuleManager.mockReturnValue({
      matchRule: vi.fn(() => null),
    });

    configStore = {
      load: vi.fn(async () => {}),
      flushSave: vi.fn(async () => {}),
      setCustomCSS: vi.fn(),
      updateProtection: vi.fn(settings => {
        configStore.protection = { ...configStore.protection, ...settings };
      }),
      protection: {
        blockRedirects: true,
        enableRightClick: false,
        enableSelection: false,
        blockPopups: true,
        mode: 'standard',
      },
    };
    readerStore = {
      activate: vi.fn(),
      deactivate: vi.fn(),
      setChapter: vi.fn((chapter: { url?: string }) => {
        readerStore.chapters = [{ chapter: { url: chapter.url } }];
        readerStore.currentChapterIndex = 0;
        return 'chapter-1';
      }),
      beginChapterSections: vi.fn(() => true),
      cancelChapterSections: vi.fn(),
      sectionDelivery: id => async update => {
        if (update.stage === 'append')
          await readerStore.appendChapterSection(id, {
            ...update.delta,
            loaded: update.progress.loaded,
            total: update.progress.total,
          });
        else if (update.stage === 'complete')
          await readerStore.completeChapterSections(id, update.chapter, update.rule, {
            truncated: update.truncated,
          });
        else readerStore.cancelChapterSections(id, update.reason);
      },
      appendChapterSection: vi.fn(async () => true),
      completeChapterSections: vi.fn(async () => true),
      showToast: vi.fn(),
      currentChapterIndex: 0,
      chapters: [],
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shares config initialization across automatic and manual entry', async () => {
    dom = new JSDOM('<html><body></body></html>', { url: 'https://example.com/' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    let finish!: () => void;
    configStore.load = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    const manager = {
      check: vi.fn(() => ({ shouldEnable: false })),
      setLaunchCallback: vi.fn(),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);
    const bootstrap = await import('@/bootstrap');
    const manual = bootstrap.manualEnable();
    const automatic = bootstrap.initialize();
    expect(configStore.load).toHaveBeenCalledTimes(1);
    expect(manager.manualEnable).not.toHaveBeenCalled();
    finish();
    await Promise.all([automatic, manual]);
    expect(manager.manualEnable).toHaveBeenCalledTimes(1);
    expect(manager.check).not.toHaveBeenCalled();
  });

  it('does not parse after failed initialization and permits a manual retry', async () => {
    dom = new JSDOM('<html><body></body></html>', { url: 'https://example.com/' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    configStore.load = vi
      .fn()
      .mockRejectedValueOnce(new Error('load failed'))
      .mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const manager = {
      setLaunchCallback: vi.fn(),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);
    const bootstrap = await import('@/bootstrap');
    await bootstrap.manualEnable();
    expect(manager.manualEnable).not.toHaveBeenCalled();
    expect(mockDeactivateProtection).toHaveBeenCalled();
    await bootstrap.manualEnable();
    expect(configStore.load).toHaveBeenCalledTimes(2);
    expect(manager.manualEnable).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an enabled site', '/12345.html', { enabled: true, timestamp: 1 }, false, true],
    ['a site rule', '/12345.html', null, true, true],
    ['a site rule on a path that is not chapter-like', '/book/123/456/', null, true, false],
    ['an unknown site', '/12345.html', null, false, false],
    ['a disabled site with a rule', '/12345.html', { enabled: false, timestamp: 1 }, true, false],
  ])('early protection on %s (%s)', async (_, path, pref, ruleMatched, active) => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: `https://example.com${path}`,
      pretendToBeVisual: true,
    });

    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
    mockGetSitePreference.mockReturnValue(pref);
    mockGetRuleManager.mockReturnValue({ matchRule: vi.fn(() => (ruleMatched ? {} : null)) });

    await import('@/bootstrap');

    if (!active) {
      expect(mockActivateProtection).not.toHaveBeenCalled();
      return;
    }
    expect(mockActivateProtection).toHaveBeenCalledWith(
      expect.objectContaining({
        blockRedirects: true,
        blockPopups: true,
        clearTimers: false,
      })
    );
  });

  it("leaves early protection off inside frames such as the reader's chapter iframe", async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/12345.html',
      pretendToBeVisual: true,
    });
    const realWindow = dom.window;
    const framedWindow = new Proxy(realWindow, {
      get: (target, key) => {
        if (key === 'top') return {};
        const value = Reflect.get(target, key);
        return typeof value === 'function' && !/^[A-Z]/.test(String(key))
          ? value.bind(target)
          : value;
      },
    });
    vi.stubGlobal('window', framedWindow);
    vi.stubGlobal('document', realWindow.document);
    vi.stubGlobal('sessionStorage', realWindow.sessionStorage);
    mockGetRuleManager.mockReturnValue({ matchRule: vi.fn(() => ({})) });

    await import('@/bootstrap');

    expect(mockActivateProtection).not.toHaveBeenCalled();
  });

  it('shows an isolated manual entry on a site the user exited the reader on', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/2/',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    await loadDisabledSiteChapter();

    const entryHost = document.getElementById('mnr-entry-root');
    expect(entryHost?.querySelector('#mnr-entry-button')).toBeNull();
    expect(entryHost?.shadowRoot?.querySelector('#mnr-entry-button')?.textContent).toBe(
      '进入阅读模式'
    );
    expect(mockGetSitePreference).toHaveBeenCalledWith('example.com');
    expect(mockDeactivateProtection).toHaveBeenCalled();
    expect(mockRemoveOverlays).not.toHaveBeenCalled();
    expect(configStore.load).not.toHaveBeenCalled();
    expect(mockGetAutoEnableManager).not.toHaveBeenCalled();
  });

  it('offers the manual entry on chapter pages below the detection threshold', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/12345.html',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'complete' });
    const manager = {
      check: vi.fn(() => ({ shouldEnable: false, method: 'detection', showManualEntry: true })),
      setLaunchCallback: vi.fn(),
      execute: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    await import('@/bootstrap');

    await vi.waitFor(() => expect(document.getElementById('mnr-entry-root')).not.toBeNull());
    expect(manager.execute).not.toHaveBeenCalled();
    expect(mockDeactivateProtection).toHaveBeenCalled();
  });

  it('keeps non-chapter decisions free of any entry', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/12345.html',
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'complete' });
    const manager = { check: vi.fn(() => ({ shouldEnable: false, method: 'manual' })) };
    mockGetAutoEnableManager.mockReturnValue(manager);

    await import('@/bootstrap');

    await vi.waitFor(() => expect(manager.check).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(mockDeactivateProtection).toHaveBeenCalled());
    expect(document.getElementById('mnr-entry-root')).toBeNull();
  });

  it('installs debug error listeners only on reader entry pages', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/about',
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'complete' });

    await import('@/bootstrap');

    await vi.waitFor(() => expect(mockDeactivateProtection).toHaveBeenCalled());
    expect(
      (dom.window as unknown as Record<string, unknown>).__mnrDebugErrorListenersInstalled__
    ).toBeUndefined();
  });

  it('auto-bootstraps ambiguous section pages when an explicit rule matches', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/24/18442_6.html',
      pretendToBeVisual: true,
    });

    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      get: () => 'complete',
    });

    const ruleManager = {
      matchRule: vi.fn(() => ({
        rule: {
          id: 'paged-section',
          version: 1,
          match: { pattern: 'example' },
          content: { selector: '.con' },
        },
        source: 'builtin',
        matchedPattern: 'example',
      })),
    };
    mockGetRuleManager.mockReturnValue(ruleManager);

    const manager = {
      check: vi.fn(() => ({ shouldEnable: true, method: 'builtin-rule' })),
      setLaunchCallback: vi.fn(),
      execute: vi.fn(async () => {}),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    await import('@/bootstrap');
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(ruleManager.matchRule).toHaveBeenCalledWith('https://example.com/24/18442_6.html');
    expect(configStore.load).toHaveBeenCalledTimes(1);
    expect(manager.check).toHaveBeenCalledTimes(1);
    expect(manager.execute).toHaveBeenCalledTimes(1);
  });

  it('mounts reader UI when auto-enable launches', async () => {
    vi.useFakeTimers();

    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/book/1',
      pretendToBeVisual: true,
    });

    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const decision = { shouldEnable: true, method: 'detection' };
    const chapter = { title: 't', content: 'c', rawContent: 'c', url: dom.window.location.href };

    let launchCb: LaunchCallback | null = null;

    const manager = {
      check: vi.fn(() => decision),
      setLaunchCallback: vi.fn((cb: LaunchCallback) => {
        launchCb = cb;
      }),
      execute: vi.fn(async () => {
        launchCb?.(completeEvent(chapter));
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    const bootstrap = await import('@/bootstrap');

    const initPromise = bootstrap.initialize();
    await vi.runAllTimersAsync();
    await initPromise;

    expect(bootstrap.isActive()).toBe(true);
    expect(document.getElementById('mnr-reader-root')).not.toBeNull();
    expect(document.getElementById('mnr-hide-original')).not.toBeNull();
    expect(readerStore.activate).toHaveBeenCalledTimes(1);
    expect(readerStore.setChapter).toHaveBeenCalledTimes(1);
    expect(document.getElementById('mnr-entry-root')).toBeNull();

    const host = document.getElementById('mnr-reader-root') as HTMLElement;
    expect(host.shadowRoot?.querySelector('#reader-view-stub')).not.toBeNull();

    const protectionTrigger = host.shadowRoot?.querySelector(
      '#protection-mode-trigger'
    ) as HTMLButtonElement;
    protectionTrigger.click();
    await vi.waitFor(() => expect(configStore.flushSave).toHaveBeenCalledTimes(1));
    expect(configStore.updateProtection).toHaveBeenCalledWith({ mode: 'aggressive' });
    expect(mockActivateProtection).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'aggressive', clearTimers: false })
    );
    expect(mockRemoveOverlays).not.toHaveBeenCalled();

    mockRemoveOverlays.mockImplementationOnce(() => {
      expect(document.getElementById('mnr-hide-original')).toBeNull();
    });
    bootstrap.closeReader();
    expect(mockRemoveOverlays).toHaveBeenCalledTimes(1);
  });

  it('offers medium-confidence detection through the manual entry, not a prompt', async () => {
    vi.useFakeTimers();

    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/book/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const manager = {
      check: vi.fn(() => ({
        shouldEnable: true,
        method: 'detection',
        confidence: 0.7,
        showManualEntry: true,
      })),
      setLaunchCallback: vi.fn(),
      // Below the auto-launch threshold, execute() declines to launch.
      execute: vi.fn(async () => {}),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    const bootstrap = await import('@/bootstrap');
    const initPromise = bootstrap.initialize();
    await vi.runAllTimersAsync();
    await initPromise;

    expect(bootstrap.isActive()).toBe(false);
    expect(manager.execute).toHaveBeenCalledTimes(1);
    expect(mockDeactivateProtection).toHaveBeenCalled();
    expect(Array.from(document.body.children, element => element.id)).toEqual(['mnr-entry-root']);
    expect(
      document.getElementById('mnr-entry-root')?.shadowRoot?.querySelector('#mnr-entry-button')
    ).not.toBeNull();
  });

  it('clears custom CSS from the userscript menu', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/',
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    const commands = new Map<string, () => void>();
    vi.stubGlobal(
      'GM_registerMenuCommand',
      vi.fn((name: string, callback: () => void) => commands.set(name, callback))
    );
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'complete' });

    await import('@/bootstrap');
    commands.get('清空自定义 CSS')?.();

    await vi.waitFor(() => expect(configStore.flushSave).toHaveBeenCalledTimes(1));
    expect(configStore.setCustomCSS).toHaveBeenCalledWith('');
  });

  it('updates a progressive chapter without mounting a second reader', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const first = {
      title: '第1章',
      content: '<p>第一页</p>',
      rawContent: '<p>第一页</p>',
      url: dom.window.location.href,
    };
    const merged = { ...first, content: '<p>第一页</p><p>第二页</p>' };
    let launchCb: LaunchCallback | null = null;
    const abort = vi.fn();
    const manager = {
      check: vi.fn(() => ({ shouldEnable: true, method: 'builtin-rule' })),
      setLaunchCallback: vi.fn((callback: LaunchCallback) => {
        launchCb = callback;
      }),
      execute: vi.fn(async () => {
        const update = launchCb?.({
          stage: 'initial',
          chapter: first,
          progress: { url: first.url, loaded: 1, total: 2 },
          abort,
        } as unknown as LaunchEvent);
        await update?.({
          stage: 'append',
          delta: { content: '<p>第二页</p>', rawContent: '<p>第二页</p>' },
          progress: { url: first.url, loaded: 2, total: 2 },
        });
        await update?.({
          stage: 'complete',
          chapter: merged as never,
          truncated: false,
        });
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    const bootstrap = await import('@/bootstrap');
    await bootstrap.initialize();

    expect(bootstrap.isActive()).toBe(true);
    expect(readerStore.setChapter).toHaveBeenCalledWith(first, undefined);
    expect(readerStore.beginChapterSections).toHaveBeenCalledWith(
      'chapter-1',
      { url: first.url, loaded: 1, total: 2 },
      abort
    );
    expect(readerStore.appendChapterSection).toHaveBeenCalledWith('chapter-1', {
      content: '<p>第二页</p>',
      rawContent: '<p>第二页</p>',
      loaded: 2,
      total: 2,
    });
    expect(readerStore.completeChapterSections).toHaveBeenCalledWith(
      'chapter-1',
      merged,
      undefined,
      { truncated: false }
    );
    expect(readerStore.activate).toHaveBeenCalledTimes(1);
    expect(readerStore.cancelChapterSections).not.toHaveBeenCalled();
    expect(document.querySelectorAll('#mnr-reader-root')).toHaveLength(1);
  });

  it('binds late launch updates to their original entry after reopening', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const first = {
      title: '第1章',
      content: '<p>第一页</p>',
      rawContent: '<p>第一页</p>',
      url: dom.window.location.href,
    };
    const merged = { ...first, content: '<p>第一页</p><p>第二页</p>' };
    let launchCb: LaunchCallback | null = null;
    const abort = vi.fn();
    const delivery: { update?: import('@/core/auto-enable/SectionMerger').SectionDelivery } = {};
    const manager = {
      check: vi.fn(() => ({ shouldEnable: true, method: 'builtin-rule' })),
      setLaunchCallback: vi.fn((callback: LaunchCallback) => {
        launchCb = callback;
      }),
      execute: vi.fn(async () => {
        delivery.update =
          launchCb?.({
            stage: 'initial',
            chapter: first,
            progress: { url: first.url, loaded: 1, total: 2 },
            abort,
          } as unknown as LaunchEvent) || undefined;
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    const bootstrap = await import('@/bootstrap');
    await bootstrap.initialize();

    bootstrap.closeReader();
    vi.mocked(readerStore.setChapter).mockReturnValue('chapter-new');
    const send = launchCb as unknown as LaunchCallback;
    send({
      stage: 'initial',
      chapter: first,
      progress: { url: first.url, loaded: 1 },
      abort,
    } as unknown as LaunchEvent);
    vi.mocked(readerStore.appendChapterSection).mockClear();
    await delivery.update?.({
      stage: 'append',
      delta: { content: 'OLD', rawContent: 'OLD' },
      progress: { url: first.url, loaded: 2 },
    });
    await delivery.update?.({ stage: 'complete', chapter: merged as never, truncated: false });
    await delivery.update?.({ stage: 'cancel', reason: 'aborted' });
    expect(readerStore.appendChapterSection).toHaveBeenCalledWith('chapter-1', expect.anything());
    expect(readerStore.completeChapterSections).toHaveBeenCalledWith(
      'chapter-1',
      merged,
      undefined,
      { truncated: false }
    );
    expect(readerStore.cancelChapterSections).toHaveBeenCalledWith('chapter-1', 'aborted');
  });

  it('drops progressive state when background merging fails after launch', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const first = {
      title: '第1章',
      content: '<p>第一页</p>',
      rawContent: '<p>第一页</p>',
      url: dom.window.location.href,
    };
    let launchCb: LaunchCallback | null = null;
    const manager = {
      check: vi.fn(() => ({ shouldEnable: true, method: 'builtin-rule' })),
      setLaunchCallback: vi.fn((callback: LaunchCallback) => {
        launchCb = callback;
      }),
      execute: vi.fn(async () => {
        const update = launchCb?.({
          stage: 'initial',
          chapter: first,
          progress: { url: first.url, loaded: 1 },
          abort: vi.fn(),
        } as unknown as LaunchEvent);
        // A site hook or the parser threw while fetching a later section page.
        await update?.({ stage: 'cancel', reason: 'failed' });
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    const bootstrap = await import('@/bootstrap');
    await bootstrap.initialize();

    // The reader keeps the first page, but the chapter must stop reporting itself as merging.
    expect(bootstrap.isActive()).toBe(true);
    expect(readerStore.setChapter).toHaveBeenCalledWith(first, undefined);
    expect(readerStore.cancelChapterSections).toHaveBeenCalledWith('chapter-1', 'failed');
    expect(readerStore.completeChapterSections).not.toHaveBeenCalled();
    expect(document.querySelectorAll('#mnr-reader-root')).toHaveLength(1);
  });

  it('closeReader restores the page and disables auto-entry for the site', async () => {
    // Import the module on a non-chapter page to avoid auto-bootstrap side effects.
    const domInit = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/index.html',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domInit.window);
    vi.stubGlobal('document', domInit.window.document);
    vi.stubGlobal('sessionStorage', domInit.window.sessionStorage);

    const bootstrap = await import('@/bootstrap');

    // Switch to a chapter URL before initializing (entryPageKind should be 'chapter').
    const domChapter = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domChapter.window);
    vi.stubGlobal('document', domChapter.window.document);
    vi.stubGlobal('sessionStorage', domChapter.window.sessionStorage);
    document.title = 'Original Chapter Title';
    window.history.replaceState({ site: 'original' }, '', window.location.href);

    const decision = { shouldEnable: true, method: 'detection' };
    const chapter = {
      title: 't',
      content: 'c',
      rawContent: 'c',
      url: domChapter.window.location.href,
    };
    let launchCb: ((c: unknown) => void) | null = null;

    const manager = {
      check: vi.fn(() => decision),
      setLaunchCallback: vi.fn((cb: (c: unknown) => void) => {
        launchCb = cb;
      }),
      execute: vi.fn(async () => {
        launchCb?.(completeEvent(chapter));
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    await bootstrap.initialize();
    expect(bootstrap.isActive()).toBe(true);

    document.title = '第1章 - 示例书';
    window.history.replaceState({ mnr: true, mnrChapter: 0 }, '', window.location.href);

    bootstrap.closeReader();

    expect(mockSetSitePreference).toHaveBeenCalledTimes(1);
    expect(mockSetSitePreference).toHaveBeenCalledWith('example.com', {
      enabled: false,
      timestamp: expect.any(Number),
    });
    expect(readerStore.deactivate).toHaveBeenCalledTimes(1);
    expect(mockDeactivateProtection).toHaveBeenCalled();
    expect(document.getElementById('mnr-reader-root')).toBeNull();
    expect(document.getElementById('mnr-hide-original')).toBeNull();
    expect(document.getElementById('mnr-entry-root')).not.toBeNull();
    expect(document.title).toBe('Original Chapter Title');
    expect(window.history.state).toEqual({ site: 'original' });
    expect(bootstrap.isActive()).toBe(false);
  });

  it('closeReader restores in place when only the entry URL hash differs', async () => {
    const domInit = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/index.html',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domInit.window);
    vi.stubGlobal('document', domInit.window.document);
    vi.stubGlobal('sessionStorage', domInit.window.sessionStorage);

    const bootstrap = await import('@/bootstrap');

    const domChapter = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1#comments',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domChapter.window);
    vi.stubGlobal('document', domChapter.window.document);
    vi.stubGlobal('sessionStorage', domChapter.window.sessionStorage);
    document.title = 'Original Chapter Title';

    const chapter = {
      title: 't',
      content: 'c',
      rawContent: 'c',
      url: 'https://example.com/chapter/1',
    };
    let launchCb: ((c: unknown) => void) | null = null;
    mockGetAutoEnableManager.mockReturnValue({
      check: vi.fn(() => ({ shouldEnable: true, method: 'detection' })),
      setLaunchCallback: vi.fn((cb: (c: unknown) => void) => {
        launchCb = cb;
      }),
      execute: vi.fn(async () => {
        launchCb?.(completeEvent(chapter));
      }),
      manualEnable: vi.fn(async () => {}),
    });

    await bootstrap.initialize();
    expect(bootstrap.isActive()).toBe(true);

    bootstrap.closeReader();

    expect(window.location.href).toBe('https://example.com/chapter/1#comments');
    expect(document.title).toBe('Original Chapter Title');
    expect(document.getElementById('mnr-entry-root')).not.toBeNull();
  });

  it('closeReader keeps manual entry for rule-matched ambiguous chapter URLs', async () => {
    const domInit = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/index.html',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domInit.window);
    vi.stubGlobal('document', domInit.window.document);
    vi.stubGlobal('sessionStorage', domInit.window.sessionStorage);

    const bootstrap = await import('@/bootstrap');

    const domChapter = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://www.deqixs.org/24/18442_6.html',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domChapter.window);
    vi.stubGlobal('document', domChapter.window.document);
    vi.stubGlobal('sessionStorage', domChapter.window.sessionStorage);

    const rule = {
      id: 'deqixs',
      version: 1,
      match: { pattern: 'deqixs' },
      content: { selector: '.con' },
      meta: { source: 'builtin' },
    };
    const chapter = {
      title: 't',
      content: 'c',
      rawContent: 'c',
      url: domChapter.window.location.href,
    };
    let launchCb: ((c: unknown, r?: unknown) => void) | null = null;

    const manager = {
      check: vi.fn(() => ({ shouldEnable: true, method: 'builtin-rule', rule })),
      setLaunchCallback: vi.fn((cb: (c: unknown, r?: unknown) => void) => {
        launchCb = cb;
      }),
      execute: vi.fn(async () => {
        launchCb?.(completeEvent(chapter, rule));
      }),
      manualEnable: vi.fn(async () => {}),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);

    await bootstrap.initialize();
    expect(bootstrap.isActive()).toBe(true);

    bootstrap.closeReader();

    expect(mockSetSitePreference).toHaveBeenCalledWith('www.deqixs.org', {
      enabled: false,
      timestamp: expect.any(Number),
    });
    expect(document.getElementById('mnr-entry-root')).not.toBeNull();
  });

  it('closeReader keeps an existing opt-out without rewriting it', async () => {
    const domInit = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/index.html',
    });
    vi.stubGlobal('window', domInit.window);
    vi.stubGlobal('document', domInit.window.document);
    const bootstrap = await import('@/bootstrap');

    const domChapter = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });
    vi.stubGlobal('window', domChapter.window);
    vi.stubGlobal('document', domChapter.window.document);
    vi.stubGlobal('sessionStorage', domChapter.window.sessionStorage);
    mockGetSitePreference.mockReturnValue({ enabled: false, timestamp: 1 });
    const chapter = { title: 't', content: 'c', rawContent: 'c', url: window.location.href };
    let launchCb: ((c: unknown) => void) | null = null;
    mockGetAutoEnableManager.mockReturnValue({
      setLaunchCallback: vi.fn((cb: (c: unknown) => void) => {
        launchCb = cb;
      }),
      manualEnable: vi.fn(async () => {
        launchCb?.(completeEvent(chapter));
      }),
    });

    await bootstrap.manualEnable();
    expect(bootstrap.isActive()).toBe(true);
    bootstrap.closeReader();

    expect(mockSetSitePreference).not.toHaveBeenCalled();
    expect(document.getElementById('mnr-entry-root')).not.toBeNull();
  });

  it('manual entry owns its lifecycle while manualEnable runs', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });

    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const manager = {
      check: vi.fn(() => ({ shouldEnable: false })),
      setLaunchCallback: vi.fn(),
      execute: vi.fn(async () => {}),
      manualEnable: vi.fn(() => pendingLaunch),
    };
    let finishLaunch = () => {};
    const pendingLaunch = new Promise<void>(resolve => {
      finishLaunch = resolve;
    });
    mockGetAutoEnableManager.mockReturnValue(manager);

    await loadDisabledSiteChapter();

    const entryHost = document.getElementById('mnr-entry-root');
    const entryButton = entryHost?.shadowRoot?.querySelector(
      '#mnr-entry-button'
    ) as HTMLButtonElement | null;
    expect(entryButton).not.toBeNull();
    entryButton?.click();

    await vi.waitFor(() => expect(manager.manualEnable).toHaveBeenCalledTimes(1));
    expect(document.getElementById('mnr-entry-root')).toBeNull();

    // A launch that leaves the reader closed hands the chapter page its entry back.
    finishLaunch();
    await vi.waitFor(() => expect(document.getElementById('mnr-entry-root')).not.toBeNull());
  });

  it('restores manual entry when reader launch fails on a chapter page', async () => {
    dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
      pretendToBeVisual: true,
    });

    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('sessionStorage', dom.window.sessionStorage);

    const launchError = new Error('parse failed');
    const manager = {
      check: vi.fn(() => ({ shouldEnable: false })),
      setLaunchCallback: vi.fn(),
      execute: vi.fn(async () => {}),
      manualEnable: vi.fn(async () => {
        throw launchError;
      }),
    };
    mockGetAutoEnableManager.mockReturnValue(manager);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await loadDisabledSiteChapter();

    const entryButton = document
      .getElementById('mnr-entry-root')
      ?.shadowRoot?.querySelector('#mnr-entry-button') as HTMLButtonElement | null;
    expect(entryButton).not.toBeNull();
    entryButton?.click();

    await vi.waitFor(() => expect(manager.manualEnable).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(document.getElementById('mnr-entry-root')).not.toBeNull());
    expect(consoleError).toHaveBeenCalledWith('[MNR] Manual enable error:', launchError);
  });
});
