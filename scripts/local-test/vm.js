'use strict';
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');

function requireGuest() {
  if (
    process.platform !== 'linux' ||
    execFileSync('systemd-detect-virt', ['--vm'], { encoding: 'utf8' }).trim() === 'none'
  ) {
    throw Error('Auto PiP browser tests require a Linux VM. Run npm test from the Mac.');
  }
}
module.exports = { requireGuest };

if (require.main === module) {
  const tasks = {
    fixtures: 'playwright test --config=playwright.local.config.js',
    sites: 'node scripts/local-test/run-sites.js',
    cpu: 'node scripts/local-test/run-cpu.js',
    helium: 'AUTO_PIP_REAL_SITES=1 AUTO_PIP_LOCAL_BROWSER=helium node scripts/local-test/run-sites.js',
  };
  const task = process.argv[2] || 'fixtures';
  if (!Object.hasOwn(tasks, task)) throw Error('Unknown VM test');
  const vm = process.env.AUTO_PIP_VM || 'Ubuntu 24.04.3 ARM64';
  const ctl = (...args) => execFileSync('prlctl', args, { encoding: 'utf8' });
  if (/stopped/.test(ctl('status', vm))) ctl('start', vm);
  // Guest Tools becomes available after the VM reports itself as running.
  const deadline = Date.now() + 90000;
  for (;;) {
    try {
      if (ctl('exec', vm, 'echo ready').trim() === 'ready') break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    if (Date.now() >= deadline) throw Error('Parallels Tools did not start');
    execFileSync('sleep', ['2']);
  }
  const root = path.resolve(__dirname, '../..');
  const files = [
    'manifest.json',
    'main.js',
    'options.html',
    'options.js',
    'PRIVACY.md',
    'assets',
    'background',
    'scripts',
    'tests',
    'package.json',
    'package-lock.json',
    'playwright.local.config.js',
    '.github/workflows/release.yml',
  ];
  const data = execFileSync(
    'tar',
    ['--no-xattrs', '--no-mac-metadata', '--exclude=.DS_Store', '-czf', '-', ...files],
    { cwd: root, maxBuffer: 16 * 1024 * 1024 },
  );
  const key = randomBytes(24).toString('hex');
  const host = '10.211.55.2';
  let delivered = false;
  const server = http.createServer((req, res) => {
    if (req.url !== '/' + key) return res.writeHead(404).end();
    delivered = true;
    res.end(data);
  });
  server.listen(0, host, () => {
    const command = [
      'set -euo pipefail',
      'export PATH="$HOME/.local/share/auto-pip-node/bin:$PATH"',
      'work=$(mktemp -d)',
      'trap "rm -rf -- $work" EXIT',
      'cd "$work"',
      'curl -fsS http://' + host + ':' + server.address().port + '/' + key + ' | tar xz',
      'git init -q',
      'npm ci --ignore-scripts --no-audit --no-fund',
      'if [ "$(uname -m)" = aarch64 ]; then export PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-arm64; fi',
      'browser="$HOME/.cache/auto-pip-1234/chrome-linux/chrome"',
      'if [ ! -x "$browser" ] && [ "$(uname -m)" = aarch64 ]; then mkdir -p "$(dirname "$(dirname "$browser")")"; curl --retry 2 -fsSL https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/1234/chromium-linux-arm64.zip -o browser.zip; unzip -qo browser.zip -d "$(dirname "$(dirname "$browser")")"; fi',
      'if [ -x "$browser" ]; then export AUTO_PIP_LOCAL_EXECUTABLE="$browser"; else npx --no-install playwright install chromium --no-shell; fi',
      'export PATH="$PWD/node_modules/.bin:$PATH"',
      'AUTO_PIP_REAL_SITES=' +
        (process.env.AUTO_PIP_REAL_SITES === '1' ? '1' : '0') +
        ' xvfb-run -a bash -c "openbox >/dev/null 2>&1 & ' + tasks[task] + '"',
    ]
      .join('; ')
      .replaceAll("'", "'\"'\"'");
    function launch(attempt) {
      const child = spawn(
        'prlctl',
        [
          'exec',
          vm,
          'timeout',
          '600',
          'runuser',
          '-u',
          'parallels',
          '--',
          '/bin/bash',
          '-c',
          "'" + command + "'",
        ],
        { stdio: 'inherit' },
      );
      child.on('close', (code) => {
        if (code && !delivered && attempt < 3) return setTimeout(() => launch(attempt + 1), 2000);
        server.close();
        process.exitCode = delivered ? (code ?? 1) : 1;
      });
    }
    launch(1);
  });
}
