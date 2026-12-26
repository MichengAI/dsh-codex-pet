import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import semver from 'semver';
import { retryStartup, finishReport } from '../scripts/e2e-runtime.mjs';
import { verifyCi } from '../scripts/verify-release-ci.mjs';
import { assertHostClosureComplete, fetchJson, isHostClosureComplete, isolatedHostInstallArgs, testHost, versionPublishedBy } from '../scripts/test-host.mjs';

test('支持版本矩阵覆盖 0.2.2-rc.1 至 0.4.x 范围，开发基线固定最新 0.4.0-alpha.2', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.engines?.dsh, '>=0.2.2-rc.1 <0.5.0-0');
  const dshPeer = pkg.peerDependencies['@deepseek-ai/dsh-host-webserver'];
  assert.equal(dshPeer, '>=0.2.2-rc.1 <0.5.0-0');
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-client-ui-primitives'], '>=0.2.2-rc.1 <0.5.0-0');
  assert.equal(pkg.peerDependencies.react, '^18.2.0 || ^19.0.0');
  assert.equal(pkg.peerDependencies['react-dom'], '^18.2.0 || ^19.0.0');
  for (const v of ['0.2.2-rc.1', '0.2.2-rc.5', '0.2.3-alpha.4', '0.2.9', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.3.0', '0.3.9', '0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-rc.1', '0.4.0', '0.4.9']) {
    assert.ok(semver.satisfies(v, dshPeer, { includePrerelease: true }), `放行 0.2.2+ 至 0.4.x 版本 ${v}`);
  }
  for (const v of ['0.1.7-rc.2', '0.2.0-alpha.1', '0.2.0-rc.1', '0.2.1-rc.1', '0.2.1-rc.5', '0.2.2-alpha.1', '0.5.0-alpha.1', '0.5.0-rc.1', '0.5.0', '1.0.0']) {
    assert.equal(semver.satisfies(v, dshPeer, { includePrerelease: true }), false, `拦截范围外版本 ${v}`);
  }
  assert.equal(pkg.peerDependencies['@deepseek-ai/cordis'], '>=4.0.2 <5.0.0');
  assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/cordis']?.optional, true);
  assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/dsh-client-ui-primitives']?.optional, true);
  assert.equal(pkg.peerDependenciesMeta?.['@deepseek-ai/dsh-host-webserver']?.optional, true);
  assert.equal(pkg.devDependencies['@deepseek-ai/dsh'], '0.4.0-alpha.2');
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis'], '4.2.2-alpha.4');
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis-plugin-group'], '1.2.2-alpha.4');
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis-plugin-include'], '1.2.2-alpha.4');
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis-plugin-loader'], '1.2.2-alpha.4');
  assert.equal(pkg.devDependencies['@deepseek-ai/cordis-plugin-timer'], '1.3.2-alpha.4');
  for (const [name, version] of Object.entries(pkg.devDependencies)) {
    if (name.startsWith('@deepseek-ai/dsh')) assert.equal(version, '0.4.0-alpha.2', name);
  }
});

test('隔离宿主只解析目标版本发布时已存在的依赖', () => {
  const publishedAt = '2026-08-19T15:41:29.655Z';
  const args = isolatedHostInstallArgs('npm-cli.js', 'D:/host', publishedAt);
  assert.ok(args.includes(`--before=${publishedAt}`), args.join(' '));
  assert.ok(args.includes('--min-release-age-exclude=@deepseek-ai/dsh*'), args.join(' '));
  assert.equal(versionPublishedBy('2026-08-19T15:41:29.655Z', publishedAt), true);
  assert.equal(versionPublishedBy('2026-09-22T15:39:05.442Z', publishedAt), false);
});

test('启动预算包含尝试耗时，只重试已识别的错误，保留最终原因', async () => {
  let time = 0, attempts = 0;
  const busy = new Error('EBUSY symlink');
  await assert.rejects(retryStartup({
    now: () => time, sleep: async ms => { time += ms; }, budget: 12000,
    start: async deadline => { assert.equal(deadline, 12000); attempts++; time += Math.min(4000, deadline - time); throw busy; },
    retryable: () => true,
  }), error => error.cause === busy);
  assert.equal(attempts, 2);
  assert.equal(time, 12000);
  attempts = 0;
  await assert.rejects(retryStartup({ start: async () => { attempts++; throw new Error('配置错误'); }, retryable: () => false }), /配置错误/);
  assert.equal(attempts, 1);
});

test('证据回收保留运行中、历史和固定证据，不跟随 junction 删除目标', () => {
  execFileSync(process.platform === 'win32' ? 'powershell.exe' : 'pwsh', ['-NoProfile', '-File', fileURLToPath(new URL('./prune-e2e.test.ps1', import.meta.url))], { windowsHide: true, timeout: 30000, stdio: 'pipe' });
});

test('启动竞争可恢复，清理错误不会覆盖原始失败与语言', async () => {
  let time = 0, attempts = 0;
  assert.equal(await retryStartup({ now: () => time, sleep: async ms => { time += ms; },
    start: async () => { if (++attempts === 1) throw new Error('busy'); return 'url'; }, retryable: () => true,
  }), 'url');
  const report = { locale: 'en-US', error: '原始失败', observations: ['重试'], cleanupErrors: [] };
  let cleaned = false;
  await finishReport(report, [async () => { throw new Error('关闭失败'); }, async () => { cleaned = true; }]);
  assert.equal(cleaned, true);
  assert.equal(report.error, '原始失败');
  assert.equal(report.locale, 'en-US');
  assert.deepEqual(report.observations, ['重试']);
  assert.match(report.cleanupErrors[0], /关闭失败/);
});

test('发布只接受相同 SHA 的 main push 完整双语成功记录', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const testedHosts = ['0.2.2-rc.1', '0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-alpha.2'];
  const run = { id: 7, head_sha: 'abc', head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', run_attempt: 2 };
  const jobs = ['test', ...testedHosts.flatMap(version => ['zh-CN', 'en-US'].map(locale => `e2e (${version}, ${locale})`))].map(name => ({ name, status: 'completed', conclusion: 'success' }));
  const api = async path => path.includes('/jobs') ? [{ jobs }] : [{ workflow_runs: [run] }];
  assert.equal(await verifyCi(api, 'owner/repo', 'abc'), 7);
  await assert.rejects(verifyCi(api, 'owner/repo', 'other'), /没有/);
  run.event = 'pull_request';
  await assert.rejects(verifyCi(api, 'owner/repo', 'abc'), /没有/);
  run.event = 'push'; jobs.pop();
  await assert.rejects(verifyCi(api, 'owner/repo', 'abc'), /en-US/);
  jobs.push({ name: `e2e (${testedHosts.at(-1)}, en-US)`, status: 'completed', conclusion: 'skipped' });
  await assert.rejects(verifyCi(api, 'owner/repo', 'abc'), /en-US/);
  await assert.rejects(verifyCi(async () => { throw new Error('API 错误'); }, 'owner/repo', 'abc'), /API 错误/);
});

test('fetchJson 仅对瞬时网络与可重试状态码重试，客户端错误立即失败', async () => {
  let calls = 0;
  const delays = [];
  const data = await fetchJson('https://registry.npmjs.org/@deepseek-ai/dsh', '读取失败', {
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('fetch failed'), { code: 'UND_ERR_SOCKET' });
      if (calls === 2) return new Response('bad gateway', { status: 502 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
    sleep: async ms => { delays.push(ms); },
  });
  assert.deepEqual(data, { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [300, 600]);

  for (const status of [401, 403, 404]) {
    let errCalls = 0;
    await assert.rejects(
      fetchJson('https://registry.npmjs.org/pkg', '读取失败', {
        fetchImpl: async () => { errCalls++; return new Response('denied', { status }); },
        sleep: async () => { throw new Error('不应等待重试'); },
      }),
      new RegExp(`读取失败：${status}$`),
    );
    assert.equal(errCalls, 1);
  }

  let parseCalls = 0;
  await assert.rejects(
    fetchJson('https://registry.npmjs.org/pkg', '读取失败', {
      fetchImpl: async () => { parseCalls++; return new Response('not-json', { status: 200 }); },
      sleep: async () => { throw new Error('JSON 解析失败不应重试'); },
    }),
    SyntaxError,
  );
  assert.equal(parseCalls, 1);

  let exhaustCalls = 0;
  await assert.rejects(
    fetchJson('https://registry.npmjs.org/pkg', '读取失败', {
      fetchImpl: async () => { exhaustCalls++; return new Response('unavailable', { status: 503 }); },
      sleep: async () => {},
      attempts: 3,
    }),
    /读取失败：503$/,
  );
  assert.equal(exhaustCalls, 3);
});

async function writeFakePackage(root, name, manifest) {
  const pkgDir = join(root, 'node_modules', ...name.split('/'));
  await mkdir(pkgDir, { recursive: true });
  const pkgJson = join(pkgDir, 'package.json');
  await writeFile(pkgJson, JSON.stringify({ name, version: '0.3.0-alpha.1', ...manifest }, null, 2));
  return pkgJson;
}

test('宿主闭包守卫检查可达依赖与深层非可选 peer，完整时本地复用否则回退', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-pet-closure-'));
  const prevVersion = process.env.DSH_PET_E2E_VERSION;
  delete process.env.DSH_PET_E2E_VERSION;
  const setupFixture = async (name, { withPeer = true, withDepA = true } = {}) => {
    const dir = join(root, name);
    const repoPkg = {
      name: `fake-${name}`,
      version: '0.0.0',
      engines: { dsh: '>=0.2.2-rc.1 <0.4.0-0' },
      devDependencies: { '@deepseek-ai/dsh': '0.3.0-alpha.1' },
    };
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify(repoPkg, null, 2));
    const dshJson = await writeFakePackage(dir, '@deepseek-ai/dsh', {
      dependencies: { '@deepseek-ai/dsh-a': '0.3.0-alpha.1', commander: '^15.0.0' },
    });
    // 非官方包不参与闭包检查，即使未导出 ./package.json 也不得误判
    await writeFakePackage(dir, 'commander', { exports: { '.': './index.js' } });
    if (withDepA) {
      await writeFakePackage(dir, '@deepseek-ai/dsh-a', {
        dependencies: { '@deepseek-ai/dsh-b': '0.3.0-alpha.1' },
      });
      await writeFakePackage(dir, '@deepseek-ai/dsh-b', {
        dependencies: { '@deepseek-ai/dsh-a': '0.3.0-alpha.1' },
        peerDependencies: {
          '@deepseek-ai/dsh-peer': '0.3.0-alpha.1',
          '@deepseek-ai/dsh-optional': '0.3.0-alpha.1',
        },
        peerDependenciesMeta: { '@deepseek-ai/dsh-optional': { optional: true } },
      });
    }
    if (withPeer) await writeFakePackage(dir, '@deepseek-ai/dsh-peer', {});
    return { dir, repoPkg, dshJson };
  };
  try {
    const complete = await setupFixture('complete');
    assert.equal(await isHostClosureComplete(complete.dshJson), true);
    assert.equal(await testHost(complete.dir, complete.repoPkg, 'npm'), complete.dshJson);

    // 1. 深层非可选 @deepseek-ai/* peer 缺失时判定不完整
    const missingPeer = await setupFixture('missing-peer', { withPeer: false });
    assert.equal(await isHostClosureComplete(missingPeer.dshJson), false);
    await assert.rejects(() => assertHostClosureComplete(missingPeer.dshJson), { code: 'MODULE_NOT_FOUND' });

    // 2. 直接依赖 @deepseek-ai/* 缺失时同样判定不完整
    const missingDep = await setupFixture('missing-dep', { withDepA: false });
    assert.equal(await isHostClosureComplete(missingDep.dshJson), false);
    await assert.rejects(() => assertHostClosureComplete(missingDep.dshJson), { code: 'MODULE_NOT_FOUND' });

    // 3. 本地宿主缺失或闭包不完整时，testHost 打印告警并回退到隔离安装路径
    const prevRoot = process.env.DSH_PET_E2E_ROOT;
    const prevWarn = console.warn;
    const prevFetch = globalThis.fetch;
    const warnings = [];
    delete process.env.DSH_PET_E2E_ROOT;
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    globalThis.fetch = async () => { throw new Error('sentinel-stop-network'); };
    try {
      await assert.rejects(() => testHost(missingPeer.dir, missingPeer.repoPkg, 'npm'), /sentinel-stop-network/);
      assert.match(warnings.at(-1) ?? '', /^本地宿主 0\.3\.0-alpha\.1 依赖闭包不完整，改用隔离安装：MODULE_NOT_FOUND$/);

      const noHostDir = join(root, 'no-host');
      await mkdir(noHostDir, { recursive: true });
      await writeFile(join(noHostDir, 'package.json'), JSON.stringify(missingPeer.repoPkg, null, 2));
      await assert.rejects(() => testHost(noHostDir, missingPeer.repoPkg, 'npm'), /sentinel-stop-network/);
      assert.match(warnings.at(-1) ?? '', /^未找到本地宿主 0\.3\.0-alpha\.1，改用隔离安装：MODULE_NOT_FOUND$/);
    } finally {
      console.warn = prevWarn;
      globalThis.fetch = prevFetch;
      if (prevRoot === undefined) delete process.env.DSH_PET_E2E_ROOT;
      else process.env.DSH_PET_E2E_ROOT = prevRoot;
    }
  } finally {
    if (prevVersion === undefined) delete process.env.DSH_PET_E2E_VERSION;
    else process.env.DSH_PET_E2E_VERSION = prevVersion;
    await rm(root, { recursive: true, force: true });
  }
});
