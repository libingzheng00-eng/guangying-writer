/** Preserve complete advisory evidence; do not auto-fix or treat omit=dev as app safety. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
assert.equal(process.argv.length, 3, 'Usage: node scripts/dependency-audit.cjs <new-output.json>');
const destination = path.resolve(process.argv[2]);
assert.ok(!fs.existsSync(destination), 'Do not overwrite an earlier audit');
const result = spawnSync('npm', ['audit', '--json'], {
  cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
  // npm.cmd requires cmd.exe on Windows. Both executable and arguments are fixed,
  // and no user path/content is interpolated into this command.
  shell: process.platform === 'win32', windowsHide: true,
});
if (result.error) throw result.error;
assert.ok(result.status === 0 || result.status === 1, 'Dependency audit failed to execute');
const report = JSON.parse(result.stdout);
assert.ok(!report.error && report.metadata?.vulnerabilities && report.vulnerabilities, 'Audit did not return a complete advisory report');
fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
// No exception is needed at present. A new advisory must be fixed by upgrading; if that is
// impossible, review it in docs/features/SECURITY_UPGRADE.md before adding an exception here.
assert.deepEqual(Object.keys(report.vulnerabilities), [], 'Unreviewed affected dependencies');
assert.equal(report.metadata.vulnerabilities.total, 0);
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
assert.equal(lock.packages['node_modules/electron'].version, '44.13.3');
assert.equal(lock.packages['node_modules/parse5'].version, '8.1.1');
console.log('Dependency audit preserved:', JSON.stringify(report.metadata.vulnerabilities));
