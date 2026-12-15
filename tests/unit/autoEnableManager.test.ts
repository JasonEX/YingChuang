import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { JSDOM } from 'jsdom';
import type { ProtectionOptions } from '@/core/protection';

type MockedSiteProtection = {
  activate: ReturnType<typeof vi.fn>;
  deactivate: ReturnType<typeof vi.fn>;
  removeOverlays: ReturnType<typeof vi.fn>;
};

type MockedRuleStorage = {
  getSitePreference: ReturnType<typeof vi.fn>;
  setSitePreference: ReturnType<typeof vi.fn>;
};

type MockedRuleManager = {
  isVipChapter: ReturnType<typeof vi.fn>;
  matchRule: ReturnType<typeof vi.fn>;
};

type MockedSectionMerger = {
  merge: ReturnType<typeof vi.fn>;
};

const mockedRuleStorage: MockedRuleStorage = {
  getSitePreference: vi.fn(),
  setSitePreference: vi.fn(),
};

const mockedRuleManager: MockedRuleManager = {
  isVipChapter: vi.fn(() => null),
  matchRule: vi.fn(() => null),
};

const mockedProtection: MockedSiteProtection = {
  activate: vi.fn(),
  deactivate: vi.fn(),
  removeOverlays: vi.fn(),
};

const mockedSectionMerger: MockedSectionMerger = {
  merge: vi.fn(),
};

class MockDetectionEngine {
  quickCheck = vi.fn(() => true);
  detect = vi.fn(() => ({
    results: {},
    confidence: { overall: 0.7, reasons: ['mocked'] },
  }));
}

vi.mock('@/core/rules/RuleStorage', () => ({
  getRuleStorage: () => mockedRuleStorage,
}));

vi.mock('@/core/rules/RuleManager', () => ({
  getRuleManager: () => mockedRuleManager,
}));

vi.mock('@/core/protection', () => ({
  getSiteProtection: () => mockedProtection,
  isCloudflareChallenge: vi.fn(() => false),
}));

vi.mock('@/core/auto-enable/SectionMerger', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/auto-enable/SectionMerger')>()),
  createSectionMerger: () => mockedSectionMerger,
}));

vi.mock('@/core/detection', async importOriginal => ({
  ...(await importOriginal<typeof import('@/core/detection')>()),
  DetectionEngine: MockDetectionEngine,
}));

vi.mock('@/core/parser', () => ({
  Parser: class {
    constructor(_options?: unknown) {}
  },
}));

describe('AutoEnableManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockedRuleStorage.getSitePreference.mockReturnValue(null);
    mockedRuleStorage.setSitePreference.mockImplementation(() => {});

    mockedRuleManager.matchRule.mockReturnValue(null);

    mockedProtection.activate.mockImplementation(() => {});
    mockedProtection.deactivate.mockImplementation(() => {});
    mockedProtection.removeOverlays.mockImplementation(() => {});

    mockedSectionMerger.merge.mockResolvedValue({
      title: 'Chapter 1',
      content: '<p>content</p>',
      rawContent: '<p>raw</p>',
      url: 'https://example.com/chapter/1',
      prevUrl: null,
      nextUrl: null,
      indexUrl: null,
      confidence: 1,
      method: 'rule',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const createDoc = (url = 'https://example.com/chapter/1') => {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    return dom.window.document;
  };

  it('returns user-disabled decision and still shows floating button', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: false, timestamp: Date.now() });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'user-disabled',
      showManualEntry: true,
    });
  });

  it('does not auto-enable on a locked chapter document', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();
    const doc = createDoc('https://example.com/chapter/2');
    doc.body.innerHTML = '<main>预览正文</main><p>登录订阅本章: 16点</p>';

    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'manual',
      confidence: 0,
    });
    expect(decision.reasons.join(' ')).toContain('VIP/付费章节');
  });

  it('returns site-preference decision when user enabled auto-enable for the site', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: true, timestamp: Date.now() });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: true,
      method: 'site-preference',
      confidence: 1,
    });
  });

  it('skips auto-enable on toc pages even if the site preference is disabled', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: false, timestamp: Date.now() });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/book/1');
    doc.title = '章节目录 - 示例小说';

    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'manual',
    });
    expect(decision.showManualEntry).not.toBe(true);
  });

  it('skips URLs matching skip patterns', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ skipPatterns: [/skip/i] });

    const doc = createDoc('https://example.com/skip');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'manual',
    });
    expect(decision.reasons.join(' ')).toContain('skip');
  });

  it('does not let an enabled site preference override generic skip paths', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: true, timestamp: 1 });
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');

    const decision = await new AutoEnableManager().check(
      createDoc('https://example.com/forum/read/123.html')
    );

    expect(decision).toMatchObject({ shouldEnable: false, method: 'manual' });
    expect(decision.reasons).toContain('URL matches skip pattern');
  });

  it('lets a matching site rule win over generic skip paths', async () => {
    mockedRuleManager.matchRule.mockReturnValue({
      rule: { id: 'esjzone', name: 'ESJ', match: { pattern: '^https://www\\.esjzone\\.cc/' } },
    } as never);
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');

    const decision = await new AutoEnableManager().check(
      createDoc('https://www.esjzone.cc/forum/1677032544/162585.html')
    );

    expect(decision).toMatchObject({ shouldEnable: true, method: 'builtin-rule' });
  });

  it('applies skip patterns to the path, not the hostname', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');

    const decision = await new AutoEnableManager().check(
      createDoc('https://search.example.com/book/1/2.html')
    );

    expect(decision.reasons).not.toContain('URL matches skip pattern');
  });

  it('returns manual decision when quickCheck fails', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const m = manager as unknown as { detectionEngine: MockDetectionEngine };
    m.detectionEngine.quickCheck.mockReturnValue(false);

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'manual',
      showManualEntry: true,
    });
  });

  it('offers the manual entry for chapter detection below the threshold', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();
    const m = manager as unknown as { detectionEngine: MockDetectionEngine };
    m.detectionEngine.detect.mockReturnValue({
      results: {},
      confidence: { overall: 0.3, reasons: ['weak'] },
    });

    const decision = manager.check(createDoc('https://example.com/chapter/1'));

    expect(decision).toMatchObject({
      shouldEnable: false,
      method: 'detection',
      showManualEntry: true,
    });
  });

  it('treats every explicit rule match as a built-in rule decision', async () => {
    mockedRuleManager.matchRule.mockReturnValue({
      rule: {
        id: 'builtin',
        match: { pattern: 'example', type: 'regex' },
        meta: { source: 'builtin' },
      },
      source: 'builtin',
      matchedPattern: 'example',
    });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: true,
      method: 'builtin-rule',
      confidence: 1,
    });
  });

  it('returns builtin-rule decision when rule match is not from user', async () => {
    mockedRuleManager.matchRule.mockReturnValue({
      rule: {
        id: 'builtin',
        match: { pattern: 'example', type: 'regex' },
        meta: { source: 'builtin' },
      },
      source: 'builtin',
      matchedPattern: 'example',
    });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: true,
      method: 'builtin-rule',
      confidence: 1,
    });
  });

  it('allows explicit rules to override ambiguous page-kind detection', async () => {
    mockedRuleManager.matchRule.mockReturnValue({
      rule: {
        id: 'paged-section',
        match: { pattern: 'example', type: 'regex' },
        meta: { source: 'builtin' },
      },
      source: 'builtin',
      matchedPattern: 'example',
    });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/24/18442_6.html');
    const decision = await manager.check(doc);

    expect(decision).toMatchObject({
      shouldEnable: true,
      method: 'builtin-rule',
      confidence: 1,
    });
    expect(mockedRuleManager.matchRule).toHaveBeenCalledWith('https://example.com/24/18442_6.html');
  });

  it('getDecision returns the last decision and reset clears it', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();

    const doc = createDoc('https://example.com/chapter/1');
    const decision = await manager.check(doc);

    expect(manager.getDecision()).toEqual(decision);

    manager.reset();
    expect(manager.getDecision()).toBeUndefined();
  });

  it('execute returns early when shouldEnable is false', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ skipPatterns: [/./] });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/anything');
    await manager.execute(doc);

    expect(launchCallback).not.toHaveBeenCalled();
  });

  it('execute runs only once per instance', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ skipPatterns: [/./] });

    const checkSpy = vi.spyOn(manager, 'check');

    const doc = createDoc('https://example.com/anything');
    await manager.execute(doc);
    await manager.execute(doc);

    expect(checkSpy).toHaveBeenCalledTimes(1);
  });

  it('execute auto-launches on rule match and activates protection', async () => {
    mockedRuleManager.matchRule.mockReturnValue({
      rule: {
        id: 'builtin',
        match: { pattern: 'example', type: 'regex' },
        meta: { source: 'builtin' },
      },
      source: 'builtin',
      matchedPattern: 'example',
    });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: true });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    await manager.execute(doc);

    expect(mockedProtection.activate).toHaveBeenCalledTimes(1);
    expect(mockedProtection.removeOverlays).not.toHaveBeenCalled();
    expect(mockedSectionMerger.merge).toHaveBeenCalledTimes(1);
    expect(launchCallback).toHaveBeenCalledTimes(1);
  });

  it('launches a progressive first page before replacing it with the merged chapter', async () => {
    const rule = {
      id: 'progressive',
      version: 1,
      match: { pattern: 'example' },
      content: { selector: '#content' },
      advanced: { checkSection: true },
      meta: { source: 'builtin' as const },
    };
    const firstPage = {
      title: 'Chapter 1',
      content: '<p>first</p>',
      rawContent: '<p>first</p>',
      url: 'https://example.com/chapter/1',
      confidence: 1,
      method: 'rule' as const,
      rule,
    };
    const merged = { ...firstPage, content: '<p>first</p><p>second</p>' };
    mockedRuleManager.matchRule.mockReturnValue({
      rule,
      source: 'builtin',
      matchedPattern: 'example',
    });
    mockedSectionMerger.merge.mockImplementationOnce(
      async (
        _doc: Document,
        _url: string,
        options: {
          onFirstPage?: (chapter: typeof firstPage, progress: unknown) => void;
          onMergeEnd?: (end: unknown) => void;
          onSectionPage?: (delta: unknown, progress: unknown) => void;
        }
      ) => {
        await options.onFirstPage?.(firstPage, { url: firstPage.url, loaded: 1 });
        await options.onSectionPage?.(
          { content: '<p>second</p>', rawContent: '<p>second</p>' },
          { url: firstPage.url, loaded: 2 }
        );
        options.onMergeEnd?.({ loaded: 2, truncated: false });
        return merged;
      }
    );

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });
    const update = vi.fn();
    const launchCallback = vi.fn(() => update);
    manager.setLaunchCallback(launchCallback);

    await manager.execute(createDoc('https://example.com/chapter/1'));

    expect(launchCallback).toHaveBeenNthCalledWith(1, {
      stage: 'initial',
      chapter: firstPage,
      rule,
      progress: { url: firstPage.url, loaded: 1 },
      abort: expect.any(Function),
    });
    expect(update).toHaveBeenNthCalledWith(1, {
      stage: 'append',
      delta: { content: '<p>second</p>', rawContent: '<p>second</p>' },
      progress: { url: firstPage.url, loaded: 2 },
    });
    expect(update).toHaveBeenNthCalledWith(2, {
      stage: 'complete',
      chapter: merged,
      rule,
      truncated: false,
    });
  });

  it('leaves medium-confidence detection to the manual entry without parsing or protection', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({
      confidenceThreshold: 0.6,
      autoLaunchThreshold: 0.9,
      enableProtection: true,
    });
    const detectionEngine = manager as unknown as { detectionEngine: MockDetectionEngine };
    detectionEngine.detectionEngine.detect.mockReturnValue({
      results: {},
      confidence: { overall: 0.7, reasons: ['ok'] },
    });
    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    expect(manager.check(doc)).toMatchObject({ shouldEnable: true, method: 'detection' });
    await manager.execute(doc);

    expect(launchCallback).not.toHaveBeenCalled();
    expect(mockedSectionMerger.merge).not.toHaveBeenCalled();
    expect(mockedProtection.activate).not.toHaveBeenCalled();
    expect(mockedProtection.deactivate).toHaveBeenCalledTimes(1);
    expect(mockedRuleStorage.setSitePreference).not.toHaveBeenCalled();

    // Entering through the manual entry is what remembers the site.
    await manager.manualEnable(doc);
    expect(launchCallback).toHaveBeenCalledTimes(1);
    expect(mockedRuleStorage.setSitePreference).toHaveBeenCalledWith('example.com', {
      enabled: true,
      timestamp: expect.any(Number),
    });
  });

  it('logs and swallows launch errors', async () => {
    mockedSectionMerger.merge.mockRejectedValueOnce(new Error('boom'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });

    const m = manager as unknown as { detectionEngine: MockDetectionEngine };
    m.detectionEngine.detect.mockReturnValue({
      results: {},
      confidence: { overall: 1.0, reasons: ['ok'] },
    });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    await manager.execute(doc);

    expect(errorSpy).toHaveBeenCalled();
    expect(launchCallback).not.toHaveBeenCalled();
  });

  it('manualEnable does not persist site preference for invalid URLs', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = { location: { href: 'not a url' } } as unknown as Document;
    await manager.manualEnable(doc);

    expect(mockedRuleStorage.setSitePreference).not.toHaveBeenCalled();
    expect(launchCallback).toHaveBeenCalledTimes(1);
  });

  it('manualEnable activates protection and launches when merge succeeds', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: true });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    await manager.manualEnable(doc);

    expect(mockedProtection.activate).toHaveBeenCalledTimes(1);
    expect(mockedProtection.removeOverlays).not.toHaveBeenCalled();
    expect(mockedSectionMerger.merge).toHaveBeenCalledTimes(1);
    expect(launchCallback).toHaveBeenCalledTimes(1);
  });

  it('removes page overlays only in aggressive (cleanupScripts) mode', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({
      enableProtection: true,
      protectionOptions: { cleanupScripts: true },
    });
    manager.setLaunchCallback(vi.fn());

    await manager.manualEnable(createDoc('https://example.com/chapter/1'));

    expect(mockedProtection.removeOverlays).toHaveBeenCalledTimes(1);
  });

  it('manualEnable remembers an unset site preference', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });
    manager.setLaunchCallback(vi.fn());

    await manager.manualEnable(createDoc('https://example.com/chapter/1'));

    expect(mockedRuleStorage.setSitePreference).toHaveBeenCalledWith('example.com', {
      enabled: true,
      timestamp: expect.any(Number),
    });
  });

  it('manualEnable re-enables a site the user exited on', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: false, timestamp: 1 });
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });
    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    await manager.manualEnable(createDoc('https://example.com/chapter/1'));

    expect(launchCallback).toHaveBeenCalledTimes(1);
    expect(mockedRuleStorage.setSitePreference).toHaveBeenCalledWith('example.com', {
      enabled: true,
      timestamp: expect.any(Number),
    });
  });

  it('manualEnable leaves an enabled site preference untouched', async () => {
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: true, timestamp: 1 });
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });
    manager.setLaunchCallback(vi.fn());

    await manager.manualEnable(createDoc('https://example.com/chapter/1'));

    expect(mockedRuleStorage.setSitePreference).not.toHaveBeenCalled();
  });

  it('manualEnable remembers rule-matched pages whose URL is ambiguous', async () => {
    mockedRuleManager.matchRule.mockReturnValue({ rule: { id: 'r' } });
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });
    manager.setLaunchCallback(vi.fn());

    await manager.manualEnable(createDoc('https://example.com/24/18442_6.html'));

    expect(mockedRuleStorage.setSitePreference).toHaveBeenCalledWith('example.com', {
      enabled: true,
      timestamp: expect.any(Number),
    });
  });

  it('manualEnable does not parse or launch a locked chapter document', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: true });
    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);
    const doc = createDoc('https://example.com/chapter/2');
    doc.body.innerHTML = '<main>预览正文</main><p>登录订阅本章: 16点</p>';

    await manager.manualEnable(doc);

    expect(mockedProtection.activate).not.toHaveBeenCalled();
    expect(mockedSectionMerger.merge).not.toHaveBeenCalled();
    expect(launchCallback).not.toHaveBeenCalled();
    expect(mockedProtection.deactivate).toHaveBeenCalledTimes(1);
    expect(infoSpy).toHaveBeenCalledWith('[AutoEnableManager] Manual enable skipped: vip');
  });

  it('manualEnable passes the parsed rule to the launch callback', async () => {
    const rule = {
      id: 'iframe-rule',
      version: 1,
      match: { pattern: 'example' },
      content: { selector: '#content' },
      advanced: { useIframe: true },
      meta: { source: 'builtin' as const },
    };
    mockedSectionMerger.merge.mockResolvedValueOnce({
      title: 'Chapter 1',
      content: '<p>content</p>',
      rawContent: '<p>raw</p>',
      url: 'https://example.com/chapter/1',
      prevUrl: null,
      nextUrl: null,
      indexUrl: null,
      confidence: 1,
      method: 'rule',
      rule,
    });

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    await manager.manualEnable(doc);

    expect(launchCallback).toHaveBeenCalledWith({
      stage: 'complete',
      chapter: expect.objectContaining({ rule }),
      rule,
    });
  });

  it('shares an automatic parse with repeated manual entries', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();
    const doc = createDoc();
    mockedRuleStorage.getSitePreference.mockReturnValue({ enabled: true });
    const chapter = {
      title: 'Chapter 1',
      content: '<p>content</p>',
      rawContent: '<p>content</p>',
      url: doc.URL,
      confidence: 1,
      method: 'rule' as const,
    };
    let finish!: (value: typeof chapter) => void;
    mockedSectionMerger.merge.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const launch = vi.fn();
    manager.setLaunchCallback(launch);
    const auto = manager.execute(doc);
    const manual = manager.manualEnable(doc);
    const repeated = manager.manualEnable(doc);
    expect(mockedSectionMerger.merge).toHaveBeenCalledTimes(1);
    finish(chapter);
    await Promise.all([auto, manual, repeated]);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('keeps the first page and protection when manual background merging fails', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();
    const doc = createDoc();
    const firstPage = {
      title: 'Chapter 1',
      content: '<p>first</p>',
      rawContent: '<p>first</p>',
      url: doc.URL,
      confidence: 1,
      method: 'rule' as const,
    };
    mockedSectionMerger.merge.mockImplementationOnce(async (_doc, _url, options) => {
      options.onFirstPage(firstPage, { url: firstPage.url, loaded: 1 });
      throw new Error('second page failed');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const update = vi.fn();
    const launch = vi.fn(() => update);
    manager.setLaunchCallback(launch);
    await manager.manualEnable(doc);
    expect(launch).toHaveBeenNthCalledWith(1, {
      stage: 'initial',
      chapter: firstPage,
      rule: undefined,
      progress: { url: firstPage.url, loaded: 1 },
      abort: expect.any(Function),
    });
    // Without this the chapter would stay marked as merging for the rest of the session.
    expect(update).toHaveBeenCalledWith({ stage: 'cancel', reason: 'failed' });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(mockedProtection.deactivate).not.toHaveBeenCalled();
    expect(mockedRuleStorage.setSitePreference).not.toHaveBeenCalled();
  });

  it('allows a new manual attempt after a failed shared parse', async () => {
    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager();
    const doc = createDoc();
    const launch = vi.fn();
    manager.setLaunchCallback(launch);
    mockedSectionMerger.merge.mockResolvedValueOnce(null);
    await Promise.all([manager.manualEnable(doc), manager.manualEnable(doc)]);
    await manager.manualEnable(doc);
    expect(mockedSectionMerger.merge).toHaveBeenCalledTimes(2);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('manualEnable logs and swallows merge errors', async () => {
    mockedSectionMerger.merge.mockRejectedValueOnce(new Error('merge failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: false });

    const launchCallback = vi.fn();
    manager.setLaunchCallback(launchCallback);

    const doc = createDoc('https://example.com/chapter/1');
    await manager.manualEnable(doc);

    expect(errorSpy).toHaveBeenCalled();
    expect(launchCallback).not.toHaveBeenCalled();
  });

  it('deactivates protection when manual parsing fails', async () => {
    mockedSectionMerger.merge.mockResolvedValueOnce(null);

    const { AutoEnableManager } = await import('@/core/AutoEnableManager');
    const manager = new AutoEnableManager({ enableProtection: true });
    manager.setLaunchCallback(vi.fn());

    await manager.manualEnable(createDoc('https://example.com/chapter/1'));

    expect(mockedProtection.activate).toHaveBeenCalledTimes(1);
    expect(mockedProtection.deactivate).toHaveBeenCalledTimes(1);
  });
});

describe('getAutoEnableManager', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('updates options when called with options after singleton created', async () => {
    vi.clearAllMocks();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { getAutoEnableManager } = await import('@/core/AutoEnableManager');

    const options1: ProtectionOptions = { blockRedirects: false };
    const manager = getAutoEnableManager({
      enableProtection: true,
      protectionOptions: options1,
    });
    manager.setLaunchCallback(vi.fn());

    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
      url: 'https://example.com/chapter/1',
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);

    await manager.manualEnable(dom.window.document);
    expect(mockedProtection.activate).toHaveBeenLastCalledWith(options1);

    const options2: ProtectionOptions = { blockRedirects: true };
    getAutoEnableManager({ enableProtection: true, protectionOptions: options2 });
    await manager.manualEnable(dom.window.document);
    expect(mockedProtection.activate).toHaveBeenLastCalledWith(options2);

    expect(warnSpy).not.toHaveBeenCalled();
  });
});
