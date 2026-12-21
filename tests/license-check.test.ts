import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { APIContext } from 'astro';
import { Header } from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLicense, licenseTemplate } from '../src/lib/licenseCheck';
import { licenseTarget, manifestWarning } from '../src/lib/licenseTarget';
import { GET } from '../src/pages/api/license-check';

const mit = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
const oldSha = 'a'.repeat(40);
const newSha = 'b'.repeat(40);
const notFound = () => new Response(null, { status: 404 });
const data = (body: unknown) => Response.json(body);
const request = (get: (url: string) => Response) => vi.fn<typeof fetch>(async url => get(String(url)));
const commit = (sha: string) => data([{ sha, commit: { committer: { date: '2026-12-03T04:05:06Z' } } }]);
function file(text: string, spdx = 'MIT') {
  const bytes = Buffer.from(text);
  return data({ content: bytes.toString('base64'), encoding: 'base64', path: 'LICENSE.md', size: bytes.byteLength, license: { spdx_id: spdx } });
}

describe('license targets', () => {
  it('recognizes only public identifiers and canonical URLs', () => {
    expect(licenseTarget('https://github.com/Org/Repo.git/')).toEqual({ kind: 'github', name: 'org/repo' });
    expect(licenseTarget('org/.github')).toEqual({ kind: 'github', name: 'org/.github' });
    expect(licenseTarget('my-package')).toEqual({ kind: 'npm', name: 'my-package' });
    expect(licenseTarget('@scope/pkg@1.0.0')).toEqual(licenseTarget('https://www.npmjs.com/package/@scope/pkg/v/1.0.0'));
    expect(licenseTarget('@scope/pkg')).toEqual({ kind: 'npm', name: '@scope/pkg' });
  });
  it.each(['', 'https://example.com/repo', 'npm:repo', 'https://github.com@elsewhere.example/a/b',
    'a/b/c', '../foo', 'org/..', 'org/%2e', 'org/repo#fork', 'foo?bar', 'repo@*', 'repo@1.2.3-alpha',
    'ghp_0123456789abcdeffeed', 'a\\b', 'foo\nbar', 'x'.repeat(215)])('rejects invalid input %j', value => {
    expect(() => licenseTarget(value)).toThrow(/Enter a GitHub/);
  });
});

describe('file matching', () => {
  it('uses complete template text rather than a substring or a label', () => {
    expect(licenseTemplate(mit)).toBe('MIT');
    expect(licenseTemplate(mit.replaceAll('\n', '\r\n'))).toBe('MIT');
    for (const sample of [mit + '\nExcept Anthropic', mit + '\nNew restriction', mit.replace('contributors', 'contributors except Company X'), mit.slice(0, 200),
      'MIT*', 'LicenseRef-MITNC-1.0', 'MIT + NO CLAUDE', mit.replace('MIT License', 'ISC License')]) {
      expect(licenseTemplate(sample)).toBe('Review needed');
    }
  });
});

describe('public GitHub comparison', () => {
  it('resolves tag and default commits before fetching either file and reports changes even for identical detector labels', async () => {
    const load = request(url => {
      const path = url.slice('https://api.github.com/repos/owner/repo/'.length);
      switch (path) {
        case 'commits?per_page=1': return commit(newSha);
        case 'releases/latest': return data({ tag_name: 'build/v1', published_at: '2026-10-20T04:00:00Z' });
        case 'commits?per_page=1&sha=refs%2Ftags%2Fbuild%2Fv1': return commit(oldSha);
        case 'license?ref=' + oldSha: return file(mit);
        case 'license?ref=' + newSha: return file(mit + '\nNew terms');
        default: return notFound();
      }
    });
    const result = await checkLicense(licenseTarget('owner/repo'), load);
    expect(result.before).toMatchObject({ reference: 'build/v1', label: 'MIT', date: '2026-10-20T04:00:00.000Z',
      revision: oldSha, url: 'https://github.com/owner/repo/blob/' + oldSha + '/LICENSE.md' });
    expect(result.after).toMatchObject({ reference: 'HEAD', revision: newSha, declared: 'MIT', label: 'Review needed',
      date: '2026-12-03T04:05:06.000Z', path: 'LICENSE.md' });
    expect(result.changed).toBe(true);
    for (const [url, init] of load.mock.calls) {
      expect(String(url).startsWith('https://api.github.com/repos/owner/repo/')).toBe(true);
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
    }
  });
  it('distinguishes missing release, missing file, missing project and throttling', async () => {
    const target = licenseTarget('owner/project');
    const missing = await checkLicense(target, request(url => url.includes('/commits?') ? commit(newSha) : notFound()));
    expect(missing).toMatchObject({ before: null, after: { sha256: null, label: 'Review needed' }, changed: null });
    expect(missing.notes.join(' ')).toMatch(/license file/);
    await expect(checkLicense(target, request(notFound))).rejects.toMatchObject({ status: 404 });
    await expect(checkLicense(target, request(() => new Response(null, { status: 403 })))).rejects.toMatchObject({ status: 429 });
  });
});

// Use genuine tar headers, compressed in memory. No package manager or registry in tests.
function archive(entries: [string, string][], prefix = 'package') {
  const blocks = entries.flatMap(([name, text]) => {
    const body = Buffer.from(text);
    const header = new Header({ path: prefix + '/' + name, size: body.length, type: 'File' });
    const block = Buffer.alloc(512);
    header.encode(block);
    return [block, body, Buffer.alloc((512 - body.length % 512) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const name = '@scope/example';
const target = licenseTarget(name);
const packageFile = (version: string, license = 'MIT'): [string, string] => ['package.json', JSON.stringify({ name, version, license })];
function registry(versions: Record<string, Buffer>, latest: string) {
  return request(url => {
    if (url === 'https://registry.npmjs.org/@scope%2fexample') {
      return data({
        name, 'dist-tags': { latest }, time: { [latest]: '2026-12-20T05:00:00Z' },
        versions: Object.fromEntries(Object.entries(versions).map(([v, bytes]) => [v, {
          dist: { tarball: 'https://elsewhere.example/' + v, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') },
        }])),
      });
    }
    const match = url.match(/^https:\/\/registry\.npmjs\.org\/@scope\/example\/-\/example-([\d.]+)\.tgz$/);
    return match && versions[match[1]] ? new Response(Uint8Array.from(versions[match[1]])) : notFound();
  });
}

describe('npm archive comparison', () => {
  it('reads the shipped files at the selected and previous numerical versions, skipping prereleases and ignoring supplied URLs', async () => {
    const load = registry({
      '1.0.8': archive([packageFile('1.0.8')]),
      '1.0.9': archive([packageFile('1.0.9'), ['LICENSE', mit]]),
      '1.0.10-alpha': archive([]),
      '1.0.10': archive([packageFile('1.0.10', 'LicenseRef-MITNC-1.0'), ['LICENSE.md', mit + '\nExcluded Party']]),
      '1.0.11': archive([]),
    }, '1.0.11');
    const r = await checkLicense(licenseTarget(name + '@1.0.10'), load);
    expect(r.before).toMatchObject({ reference: '1.0.9', label: 'MIT', path: 'package/LICENSE' });
    expect(r.after).toMatchObject({ reference: '1.0.10', declared: 'LicenseRef-MITNC-1.0', label: 'Review needed', path: 'package/LICENSE.md' });
    expect(r.changed).toBe(true);
    expect(r.notes.join(' ')).toMatch(/package.json/);
    expect(load.mock.calls).toHaveLength(3);
    expect(load.mock.calls.every(([url]) => String(url).startsWith('https://registry.npmjs.org/'))).toBe(true);
  });

  it('reads archives named for the package and retries large indexes using compact metadata', async () => {
    const load = registry({ '1.0.0': archive([packageFile('1.0.0'), ['LICENSE', mit]], 'example') }, '1.0.0');
    const large = vi.fn<typeof fetch>(async (url, options) => {
      const compact = new Headers(options?.headers).get('accept') === 'application/vnd.npm.install-v1+json';
      if (!compact && !String(url).endsWith('.tgz')) return new Response(null, { headers: { 'content-length': '10000000' } });
      return load(url);
    });
    const r = await checkLicense(target, large);
    expect(r.after.label).toBe('MIT');
    expect(r.after.path).toBe('example/LICENSE');
    expect(large).toHaveBeenCalledTimes(3);
  });

  it('distinguishes declarations and actual bytes', async () => {
    const r = await checkLicense(target, registry({
      '1.0.0': archive([packageFile('1.0.0'), ['LICENSE', mit]]),
      '1.0.1': archive([packageFile('1.0.1', 'Apache-2.0'), ['LICENSE', mit]]),
    }, '1.0.1'));
    expect(r.changed).toBe(false);
    expect(r.after.label).toBe('MIT');
    expect(r.notes.join(' ')).toMatch(/manifest label differs/);
    expect(manifestWarning(r.after)).toMatch(/differs/);
    expect(manifestWarning(r.before!)).toBeNull();
    expect(manifestWarning({ ...r.after, declared: 'LicenseRef-MIT' })).toMatch(/differs/);
    expect(manifestWarning({ ...r.after, declared: 'LicenseRef-MITNC-1.0', label: 'MITNC-1.0' })).toBeNull();
    expect(manifestWarning({ ...r.after, label: 'Review needed' })).toBeNull();
  });

  it('resolves a file pointer separately from a declaration', async () => {
    const r = await checkLicense(target, registry({
      '1.0.0': archive([packageFile('1.0.0', 'SEE LICENSE IN ./LICENSE'), ['LICENSE', mit]]),
      '1.0.1': archive([packageFile('1.0.1', 'SEE LICENSE IN LICENSE.md'), ['LICENSE', mit]]),
    }, '1.0.1'));
    expect(manifestWarning(r.before!)).toBeNull();
    expect(manifestWarning(r.after)).toMatch(/different file/);
    expect(r.notes.join(' ')).toMatch(/different file/);
  });

  it('does not treat a declaration, a nested license or multiple files as conclusive', async () => {
    const r = await checkLicense(target, registry({
      '1.0.0': archive([packageFile('1.0.0'), ['dependency/LICENSE', mit]]),
      '1.0.1': archive([packageFile('1.0.1'), ['LICENSE', mit], ['LICENCE.txt', 'Some terms']]),
    }, '1.0.1'));
    expect(r.changed).toBeNull();
    expect(r.after.sha256).toBeNull();
    expect(r.before?.path).toBeNull();
    expect(r.notes.join(' ')).toMatch(/Several/);
  });
  it('rejects inconsistent, corrupted, oversized and duplicate files', async () => {
    const invalid = [
      archive([packageFile('1.0.0'), ['LICENSE', mit], ['LICENSE', mit]]),
      archive([packageFile('9.0.0')]), archive([packageFile('1.0.0'), ['LICENSE', 'x'.repeat(256 * 1024 + 1)]]),
      Buffer.from('not an archive'), gzipSync(Buffer.alloc(24 * 1024 * 1024 + 1)),
    ];
    for (const bytes of invalid) {
      await expect(checkLicense(target, registry({ '1.0.0': bytes }, '1.0.0'))).rejects.toThrow();
    }
    const bad = registry({ '1.0.0': archive([packageFile('1.0.0')]) }, '1.0.0');
    const wrapper = vi.fn<typeof fetch>(async url => String(url).endsWith('.tgz') ? new Response('tampered') : bad(url));
    await expect(checkLicense(target, wrapper)).rejects.toThrow(/could not be verified/);
    await expect(checkLicense(target, request(() => new Response(null, { headers: { 'content-length': '99999999' } })))).rejects.toMatchObject({ status: 422 });
  });
});

describe('license endpoint', () => {
  afterEach(() => vi.unstubAllGlobals());
  function get(q: string, crossSite = false) {
    const url = new URL('https://www.antipaywall.org/api/license-check');
    url.searchParams.set('q', q);
    const req = new Request(url, { headers: { 'sec-fetch-site': crossSite ? 'cross-site' : 'same-origin' } });
    return GET({ request: req, url, clientAddress: '192.0.2.10' } as APIContext);
  }
  it('validates before fetching, shares in-flight and cached results, and limits uncached work', async () => {
    const load = registry({ '1.0.0': archive([packageFile('1.0.0'), ['LICENSE', mit]]) }, '1.0.0');
    vi.stubGlobal('fetch', load);
    expect((await get('https://example.com/foo')).status).toBe(400);
    expect((await get(name, true)).status).toBe(403);
    expect(load).not.toHaveBeenCalled();
    const responses = await Promise.all([get(name), get(name)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect(await (await get(name)).json()).toMatchObject({ name, before: null, after: { label: 'MIT' } });
    expect(load).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i++) expect((await get('missing' + i)).status).toBe(404);
    expect((await get('another')).status).toBe(429);
  });
});
