const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const quietConsole = { debug() {}, warn() {}, error() {}, log() {} };

// Run the real source with mocked Decky/Steam globals; no Steam or backend writes.
function load(source, imports, globals = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, source), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  const requireMock = (name) => {
    assert.ok(Object.hasOwn(imports, name), 'Unexpected import: ' + name);
    return imports[name];
  };
  vm.runInNewContext(code, { module, exports: module.exports, require: requireMock,
    console: quietConsole, window: {}, ...globals }, { filename: source });
  return module.exports;
}

class PerfStore {
  constructor() {
    this.msgSettingsGlobal = { perf_overlay_level: 4 };
    this.writes = [];
  }
  SetFPSLimit() {}
  SetPerfOverlayLevel(level) {
    this.writes.push(level);
    this.msgSettingsGlobal.perf_overlay_level = level;
  }
}

function perfFixture({ window = {}, findVar, findModuleChild, onSleep } = {}) {
  let sleeps = 0;
  const ui = { findVar, findModuleChild, sleep: async () => { sleeps++; onSleep?.(sleeps); } };
  const { prefStore } = load('src/util/perfStore.ts',
    { '@decky/ui': ui, './backend': { Backend: {} } }, { window });
  return { prefStore, sleepCount: () => sleeps };
}

test('Steam ESM global performance store: exact current overlay API and level mapping', async () => {
  const store = new PerfStore();
  const fail = () => assert.fail('global lookup must not scan modules');
  const { prefStore, sleepCount } = perfFixture({
    window: { SystemPerfStore: store }, findVar: fail, findModuleChild: fail,
  });
  await prefStore.init();
  assert.equal(sleepCount(), 0);
  assert.equal(prefStore.getSteamIndex(), 1);
  for (const [index, native] of [[0, 0], [1, 4], [2, 1], [3, 2], [4, 3]]) {
    assert.equal(prefStore.setSteamIndex(index), true);
    assert.equal(store.writes.at(-1), native);
    assert.equal(prefStore.getSteamIndex(), index);
  }
  assert.equal(prefStore.setSteamIndex(8), false);
  assert.equal(store.writes.length, 5);
});

test('ESM scoped class fallback works before the global is initialized', async () => {
  const store = new PerfStore();
  PerfStore.Get = () => store;
  const { prefStore } = perfFixture({
    findVar: (match) => [class Wrong { SetFPSLimit() {} }, PerfStore].find(match),
    findModuleChild: () => assert.fail('scope lookup succeeded'),
  });
  await prefStore.init();
  assert.equal(prefStore.getPerfStore(), store);
});

test('webpack fallback works without findVar and rejects unrelated classes', async () => {
  const store = new PerfStore();
  PerfStore.Get = () => store;
  const { prefStore } = perfFixture({
    findModuleChild: (match) => match(null) ?? match({ wrong: class Wrong { SetFPSLimit() {} }, good: PerfStore }),
  });
  await prefStore.init();
  assert.equal(prefStore.getPerfStore(), store);
  assert.equal(prefStore.getSteamIndex(), 1);
});

test('missing store is bounded, does not write native state, and allows backend initialization', async () => {
  const { prefStore, sleepCount } = perfFixture({
    findVar: () => { throw Error('scope unavailable'); }, findModuleChild: () => undefined,
  });
  const order = [];
  const { PluginManager } = load('src/util/pluginMain.ts', {
    './backend': { Backend: {
      init: async () => order.push('backend'), reloadConfig: () => order.push('reload'),
      applyConfigs: () => order.push('apply'),
    } },
    '../i18n/localization': { LocalizationManager: { init: async () => order.push('locale') } },
    './settings': { Settings: { init: async () => order.push('settings'), toMangoConfigs: () => [] } },
    './config': { Config: { init: async () => order.push('config') } },
    './perfStore': { prefStore },
  });
  await PluginManager.register();
  assert.equal(sleepCount(), 9);
  assert.deepEqual(order, ['config', 'backend', 'settings', 'locale', 'reload', 'apply']);
  assert.equal(prefStore.getSteamIndex(), -1);
  assert.equal(prefStore.setSteamIndex(2), false);
  assert.equal(await prefStore.trySetSteamIndex(2, 3), false);
  assert.equal(sleepCount(), 12);
});

test('global store becoming available during init is found', async () => {
  const window = {};
  const store = new PerfStore();
  const { prefStore, sleepCount } = perfFixture({
    window, findVar: () => undefined, findModuleChild: () => undefined,
    onSleep: (n) => { if (n === 2) window.SystemPerfStore = store; },
  });
  await prefStore.init();
  assert.equal(prefStore.getPerfStore(), store);
  assert.equal(sleepCount(), 2);
});

const localeFixture = (globals) => load('src/i18n/localization.ts', {
  './localizeMap': { localizeMap: Object.fromEntries(
    ['en', 'zh-cn', 'zh-tw', 'ja', 'de', 'pt-br'].map((language) => [language, { strings: { probe: language } }])
  ) },
}, globals).LocalizationManager;

test('old preferred locale wins and Steam API is not unnecessarily called', async () => {
  const locale = localeFixture({
    window: { LocalizationManager: { m_rgLocalesToUse: ['zh-cn'] } },
    SteamClient: { Settings: { GetCurrentLanguage: () => assert.fail('legacy locale available') } },
  });
  await locale.init();
  assert.equal(locale.getString('probe'), 'zh-cn');
});

test('ESM client without LocalizationManager uses Steam language names', async () => {
  for (const [language, expected] of [['tchinese', 'zh-tw'], ['schinese', 'zh-cn'],
    ['japanese', 'ja'], ['brazilian', 'pt-br'], ['german', 'de']]) {
    const locale = localeFixture({ SteamClient: { Settings: { GetCurrentLanguage: async () => language } } });
    await locale.init();
    assert.equal(locale.getString('probe'), expected);
  }
});

test('Steam API errors and unsupported locale never block localization', async () => {
  const browser = localeFixture({
    SteamClient: { Settings: { GetCurrentLanguage: async () => { throw Error('unavailable'); } } },
    navigator: { language: 'zh-Hant' },
  });
  await browser.init();
  assert.equal(browser.getString('probe'), 'zh-tw');
  const fallback = localeFixture({ navigator: { language: 'xx-YY' } });
  await fallback.init();
  assert.equal(fallback.getString('probe'), 'en');
});

test('previous QAM viewport fix is preserved verbatim', () => {
  const source = fs.readFileSync(path.join(root, 'src/index.tsx'), 'utf8');
  assert.match(source, /marginLeft: "-2\.8vw", marginRight: "-2\.8vw"/);
  assert.match(source, /width: "calc\(100vw - 50px\)",\s*maxWidth: "100%"/);
});
