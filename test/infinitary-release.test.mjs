// Tests for lib/infinitary-release.mjs: a restore installs the backed-up Infinitary version or a
// newer one, never an older one (an older app refuses a newer data folder). The page excerpt is
// the real data payload of the downloads page for release 0.8.19, read on 19 Dec 2026.
// Run: node --test test/infinitary-release.test.mjs

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseDeb, compareVersions, listDebs } from '../lib/infinitary-release.mjs';

const page =
  '\\"https://downloads.getinfinitary.com/releases/v0.8.19/infinitary-0.8.19-linux-arm64.deb\\",\\"df31e93c6e07b335c844d37a1336c1aa3f064044cd2a787f4ee1c1990c58b491\\",\\"deb\\",' +
  '\\"https://downloads.getinfinitary.com/releases/v0.8.19/infinitary-0.8.19-linux-x86_64.AppImage\\",\\"229fcecd142c77fe7867aa68cbd7466cceb4806ea334751e9a80e7e7997e96bd\\",\\"appimage\\",' +
  '\\"https://downloads.getinfinitary.com/releases/v0.8.19/infinitary-0.8.19-linux-amd64.deb\\",\\"8884ba00f44db432d361c50e57fd92599630845707bdc5ce315e4d95cfa5e159\\",\\"deb\\"';
const debs = listDebs(page);
const amd64 = { version: '0.8.19', arch: 'amd64', url: 'https://downloads.getinfinitary.com/releases/v0.8.19/infinitary-0.8.19-linux-amd64.deb', sha256: '8884ba00f44db432d361c50e57fd92599630845707bdc5ce315e4d95cfa5e159' };

test('the page lists one .deb per architecture, each with its checksum, and no other package format', () => {
  assert.equal(debs.length, 2);
  assert.deepEqual(debs.find((d) => d.arch === 'amd64'), amd64);
  assert.equal(debs.find((d) => d.arch === 'arm64').sha256, 'df31e93c6e07b335c844d37a1336c1aa3f064044cd2a787f4ee1c1990c58b491');
});

test('versions compare by number, and a pre-release is older than its release', () => {
  assert.ok(compareVersions('0.8.19', '0.8.9') > 0);
  assert.ok(compareVersions('0.9.0', '0.8.19') > 0);
  assert.equal(compareVersions('0.8.19', '0.8.19'), 0);
  assert.ok(compareVersions('0.9.0-beta.1', '0.9.0') < 0);
});

test('the installed version is kept when it is the backed-up one or newer', () => {
  assert.deepEqual(chooseDeb({ pinned: '0.8.19', have: '0.8.19', arch: 'amd64', debs }), { action: 'keep', version: '0.8.19' });
  assert.equal(chooseDeb({ pinned: '0.8.12', have: '0.8.19', arch: 'amd64', debs }).action, 'keep');
});

test('an installed app is kept when the backup recorded no version', () => {
  assert.equal(chooseDeb({ pinned: undefined, have: '0.8.2', arch: 'amd64', debs }).action, 'keep');
});

test('a missing or older app gets the backed-up release when it is listed', () => {
  assert.deepEqual(chooseDeb({ pinned: '0.8.19', have: null, arch: 'amd64', debs }), { action: 'install', ...amd64 });
  assert.equal(chooseDeb({ pinned: '0.8.19', have: '0.8.2', arch: 'amd64', debs }).url, amd64.url);
});

test('a backed-up release that is no longer listed is replaced by the newer listed one, never an older one', () => {
  const newer = chooseDeb({ pinned: '0.8.12', have: null, arch: 'amd64', debs });
  assert.equal(newer.action, 'install');
  assert.equal(newer.version, '0.8.19');
  assert.match(newer.note, /no longer listed/);
  const older = chooseDeb({ pinned: '0.9.4', have: '0.8.19', arch: 'amd64', debs });
  assert.equal(older.action, 'none');
  assert.match(older.reason, /older than the backed-up 0\.9\.4/);
});

test('an architecture with no listed .deb installs nothing', () => {
  assert.equal(chooseDeb({ pinned: '0.8.19', have: null, arch: 'riscv64', debs }).action, 'none');
});
