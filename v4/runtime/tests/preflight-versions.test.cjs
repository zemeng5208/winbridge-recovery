'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { classifyEvidence } = require('../src/worker/diagnostic-policy.cjs');

const preflight = path.join(__dirname, '..', 'engine', 'integrated-4.0.0', 'WinBridge-4.0-Preflight.ps1');
const windowsOnly = { skip: process.platform !== 'win32' };

function fixture(t) {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tempRoot, 'wb-preflight-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync(root)) === tempRoot) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const script = path.join(root, 'preflight.ps1');
  const appx = path.join(root, 'appx');
  const userProfile = path.join(root, 'u');
  const codex = path.join(userProfile, '.codex');
  const bundled = path.join(appx, 'app', 'resources', 'plugins', 'openai-bundled');
  const marketplace = path.join(codex, '.tmp', 'bundled-marketplaces', 'openai-bundled');
  const cache = path.join(codex, 'plugins', 'cache', 'openai-bundled');
  fs.mkdirSync(path.join(appx, 'app'), { recursive: true });
  fs.writeFileSync(path.join(appx, 'app', 'ChatGPT.exe'), '');
  fs.writeFileSync(script, fs.readFileSync(preflight));

  function putManifest(pluginRoot, manifest) {
    const dir = path.join(pluginRoot, '.codex-plugin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest));
  }

  function run(jsonOnly = true) {
    const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', [
      'function Get-AppxPackage { [CmdletBinding()] param([string]$Name); [pscustomobject]@{ InstallLocation = $env:WINBRIDGE_TEST_APPX; PackageFullName = "OpenAI.Codex_test"; PackageFamilyName = "OpenAI.Codex_test"; Version = [version]"2.0.0.0"; SignatureKind = "Store" } }',
      'function Get-CimInstance { throw "CIM is unavailable in this fixture" }',
      jsonOnly ? '& $env:WINBRIDGE_TEST_PREFLIGHT -JsonOnly' : '& $env:WINBRIDGE_TEST_PREFLIGHT',
      'exit $LASTEXITCODE'
    ].join('; ')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        USERPROFILE: userProfile,
        LOCALAPPDATA: path.join(root, 'local'),
        WINBRIDGE_TEST_APPX: appx,
        WINBRIDGE_TEST_PREFLIGHT: script
      },
      timeout: 20000,
      windowsHide: true
    });
    assert.ifError(result.error);
    assert.ok([0, 1].includes(result.status), result.stderr || result.stdout || String(result.status));
    assert.ok(result.stdout.trim(), result.stderr || 'Preflight did not emit a JSON report.');
    return jsonOnly ? JSON.parse(result.stdout) : result.stdout;
  }

  return { putManifest, run, bundled, marketplace, cache };
}

test('preflight shows which layer first diverges for each plugin', windowsOnly, (t) => {
  const { putManifest, run, bundled, marketplace, cache } = fixture(t);

  for (const name of ['browser', 'chrome', 'computer-use']) {
    putManifest(path.join(bundled, 'plugins', name), { name, version: '2.0.0' });
  }
  putManifest(path.join(marketplace, 'plugins', 'browser'), { name: 'browser', version: '2.0.0' });
  putManifest(path.join(cache, 'browser', '2.0.0'), { name: 'browser', version: '2.0.0' });
  putManifest(path.join(cache, 'browser', '1.0.0'), { name: 'browser', version: '1.0.0' });
  putManifest(path.join(marketplace, 'plugins', 'chrome'), { name: 'chrome', version: '2.0.0' });
  putManifest(path.join(cache, 'chrome', '2.0.0'), { name: 'chrome', version: '2.0.0' });
  putManifest(path.join(cache, 'chrome', 'latest'), { name: 'chrome', version: '1.0.0' });
  putManifest(path.join(marketplace, 'plugins', 'computer-use'), { name: 'computer-use', version: '1.0.0' });
  putManifest(path.join(cache, 'computer-use', '1.0.0'), { name: 'computer-use', version: '1.0.0' });
  putManifest(path.join(cache, 'computer-use', '.staging'), { name: 'computer-use', version: '2.0.0' });

  assert.deepEqual(run().pluginVersionConsistency, {
    browser: {
      packageVersion: '2.0.0', marketplaceVersion: '2.0.0',
      cachedVersions: ['1.0.0', '2.0.0'], latestVersion: null, firstVersionDivergence: null
    },
    chrome: {
      packageVersion: '2.0.0', marketplaceVersion: '2.0.0',
      cachedVersions: ['2.0.0'], latestVersion: '1.0.0', firstVersionDivergence: 'cache'
    },
    'computer-use': {
      packageVersion: '2.0.0', marketplaceVersion: '1.0.0',
      cachedVersions: ['1.0.0'], latestVersion: null, firstVersionDivergence: 'marketplace'
    }
  });
});

test('preflight still reports version drift when a manifest has no version field', windowsOnly, (t) => {
  const { putManifest, run, bundled, marketplace, cache } = fixture(t);

  putManifest(path.join(bundled, 'plugins', 'computer-use'), { name: 'computer-use', version: '2.0.0' });
  putManifest(path.join(marketplace, 'plugins', 'computer-use'), { name: 'computer-use' });
  putManifest(path.join(cache, 'computer-use', '2.0.0'), { name: 'computer-use' });

  putManifest(path.join(bundled, 'plugins', 'browser'), { name: 'browser', version: 2 });
  putManifest(path.join(marketplace, 'plugins', 'browser'), { name: 'browser', version: '2' });
  putManifest(path.join(cache, 'browser', '2'), { name: 'browser' });

  const { pluginVersionConsistency } = run();
  assert.deepEqual(pluginVersionConsistency.browser, {
    packageVersion: '2', marketplaceVersion: '2',
    cachedVersions: [], latestVersion: null, firstVersionDivergence: 'cache'
  });
  assert.deepEqual(pluginVersionConsistency['computer-use'], {
    packageVersion: '2.0.0', marketplaceVersion: null,
    cachedVersions: [], latestVersion: null, firstVersionDivergence: 'marketplace'
  });
});

test('matching prerelease versions do not produce repair suggestions', windowsOnly, (t) => {
  const { putManifest, run, bundled, marketplace, cache } = fixture(t);
  const version = '2.0.0-stale';
  for (const name of ['browser', 'chrome', 'computer-use']) {
    const manifest = { name, version };
    putManifest(path.join(bundled, 'plugins', name), manifest);
    putManifest(path.join(marketplace, 'plugins', name), manifest);
    putManifest(path.join(cache, name, version), manifest);
    putManifest(path.join(cache, name, 'latest'), manifest);
  }

  const issues = classifyEvidence(run(false).split(/\r?\n/));
  assert.deepEqual(issues.filter((issue) => issue.suggestionMode === 'suggest-repair'), []);
});
