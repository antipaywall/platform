import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { Parser } from 'tar';

import { stable, LicenseCheckError, type Target, type LicenseEvidence, type LicenseComparison } from './licenseTarget';
export { licenseTarget, LicenseCheckError, type LicenseComparison, type LicenseEvidence } from './licenseTarget';

const MiB = 1024 * 1024;
const maxFile = 256 * 1024;
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const review = 'Review needed';

// SHA-256 of complete texts from https://github.com/spdx/license-list-data/tree/main/text
// and the-shop/mitnc at c60939f0d38bcd3368c16680de33d2cf96adb87a. Normalize as below.
// A changed clause, additional condition, or unrecognized text stays open for review.
const templates = new Map([
  ['fe2a9817987f862eaced948f0468c7f51d2fedfc48c5c505b246a49a3870e9a5', 'MIT'],
  ['bc8d0643b011cede4a1d27c413a438071597829b7492bf761d0a4c99ba44c8e9', 'MITNC-1.0'],
  ['0ffddef9e48f8a09aed5caf2d44f7ba1c1be2d9b8e0a6f693b1635b2d5566645', 'Apache-2.0'],
  // The Apache 2.0 appendix also circulates with {yyyy} and {name} placeholders.
  ['958e28cd3f37c23ec02881fe20cb82d4151668349e1c7beb2daea4ce2640dcf0', 'Apache-2.0'],
  ['4829cc8e654be69dd1edcebedbda21758a239c230e38f532d6bf4b0adc1a0427', 'ISC'],
  ['971850f7f84e5dc88bd6b52e0d0c1fbffdaec4eae2fd311b1511d42bf7855c51', 'BSD-2-Clause'],
  ['70435d703f5e4bdca9a1fa6b9291501b0dd850d2ad5457b491ce936217b1e063', 'BSD-3-Clause'],
  ['e8ba82e63ba908724aaee6043943c5a2629b9ebf1af581ea0eea19a713123685', 'MPL-2.0'],
  ['2069c208cba553e43cd0b730df8a0c10bf1b1101b96f661e2f1307c73b9722e3', 'Unlicense'],
]);

export function licenseTemplate(text: string): string {
  // Ignore one conventional leading copyright credit and optional generic title,
  // never remove lines in the grant. Check the entire remaining text.
  if (/^Copyright [^\n]*\b(?:except|excluding|exclude|forbidden|non-commercial|restricted|subject to)\b/im.test(text)) return review;
  const heading = text.trim().match(/^(?:The )?(MIT|ISC|BSD [23]-Clause) License\r?\n/i);
  const normalized = text.trim().replace(/\r\n/g, '\n')
    .replace(/^(?:(?:The )?MIT License|ISC License|BSD [23]-Clause License)\n+/i, '')
    .replace(/^(MIT \+ NO CLAUDE License \(MITNC-1\.0\)\nSPDX-License-Identifier: LicenseRef-MITNC-1\.0\n+)?Copyright [^\n]+\n+(?=Permission |Redistribution )/, '$1')
    .replace(/\s+/g, ' ').trim();
  const label = templates.get(sha256(normalized));
  if (heading && heading[1].toUpperCase().replace(' ', '-') !== label?.toUpperCase()) return review;
  if (label !== 'MITNC-1.0' && /\b(?:MITNC|Anthropic|Excluded Party|LicenseRef|No Claude)\b/i.test(text)) return review;
  return label ?? review;
}

function inspect(bytes: Buffer | null, meta: Omit<LicenseEvidence, 'label' | 'excerpt' | 'sha256'>): LicenseEvidence {
  const text = bytes?.toString('utf8') ?? '';
  const snippet = text.replace(/\s+/g, ' ').trim();
  return {
    ...meta, label: licenseTemplate(text),
    excerpt: snippet ? snippet.slice(0, 240) + (snippet.length > 240 ? '…' : '') : null,
    sha256: bytes ? sha256(bytes) : null,
  };
}

function iso(value: unknown) {
  return typeof value === 'string' && !isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function declaration(value: unknown) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 180) : null;
}

type Read = (url: string, max: number, compact?: boolean) => Promise<Buffer | null>;

function reader(request: typeof fetch, signal: AbortSignal): Read {
  return async (url, max, compact) => {
    // URLs are constructed exclusively from the two origins and validated identifiers.
    // Never follow an external link supplied by an npm manifest or GitHub response.
    const res = await request(url, {
      signal, redirect: 'error', credentials: 'omit',
      headers: { 'user-agent': 'Antipaywall-License-Check', accept: compact ? 'application/vnd.npm.install-v1+json' : '*/*' },
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 404) return null;
      if (res.status === 403 || res.status === 429) {
        const service = url.startsWith('https://api.github.com/') ? 'GitHub' : 'npm';
        throw new LicenseCheckError(`${service} is limiting public requests. Please try again later.`, 429);
      }
      throw new LicenseCheckError('The public source could not return these files. Please try again later.');
    }
    if (Number(res.headers.get('content-length')) > max) {
      await res.body?.cancel();
      throw new LicenseCheckError('This package or response exceeds the size limit. Check the original files directly.', 422);
    }
    if (!res.body) throw new LicenseCheckError('The source returned an empty response.');
    const stream = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await stream.cancel();
        throw new LicenseCheckError('This package or response exceeds the size limit. Check the original files directly.', 422);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  };
}

async function json<T>(read: Read, url: string, max = MiB, compact = false): Promise<T | null> {
  const bytes = await read(url, max, compact);
  return bytes ? JSON.parse(bytes.toString('utf8')) : null;
}

async function github(name: string, read: Read, notes: string[]) {
  const api = 'https://api.github.com/repos/' + name;
  type Commit = { sha: string; commit: { committer?: { date?: string } } };
  type Release = { tag_name: string; published_at: string };
  type File = { path: string; encoding: string; content: string; size: number; license?: { spdx_id?: string } };
  async function revision(tag?: string) {
    const query = tag ? '&sha=' + encodeURIComponent('refs/tags/' + tag) : '';
    const commits = await json<Commit[]>(read, api + '/commits?per_page=1' + query);
    const commit = commits?.[0];
    if (!commit || !/^[a-f0-9]{40}$/.test(commit.sha)) {
      if (tag) throw new LicenseCheckError('GitHub could not resolve the latest release tag to a commit.', 422);
      throw new LicenseCheckError('No public GitHub repository with commits was found at that address.', 404);
    }
    return commit;
  }
  async function file(commit: Commit, reference: string, date: string | null) {
    const data = await json<File>(read, api + '/license?ref=' + commit.sha);
    const root = `https://github.com/${name}`;
    const meta = { reference, date, revision: commit.sha };
    if (!data) {
      notes.push(`${reference} · GitHub did not return a license file. Check the repository for other terms.`);
      return inspect(null, { ...meta, url: root + '/tree/' + commit.sha, path: null, declared: null });
    }
    if (typeof data.path !== 'string' || !/^[\w. -]{1,160}$/.test(data.path) || /^\.{1,2}$/.test(data.path)
        || data.encoding !== 'base64' || typeof data.content !== 'string' || data.size > maxFile) {
      throw new LicenseCheckError('The license is too large or in an unsupported location. Read it on GitHub.', 422);
    }
    const bytes = Buffer.from(data.content, 'base64');
    if (bytes.length !== data.size) throw new LicenseCheckError('GitHub returned an incomplete file.');
    return inspect(bytes, {
      ...meta, path: data.path, declared: declaration(data.license?.spdx_id),
      url: `${root}/blob/${commit.sha}/${encodeURIComponent(data.path)}`,
    });
  }
  const [head, release] = await Promise.all([
    revision(), json<Release>(read, api + '/releases/latest'),
  ]);
  const after = await file(head, 'HEAD', iso(head.commit?.committer?.date));
  if (!release) {
    notes.push('GitHub lists no published release to compare with the default branch.');
    return { before: null, after };
  }
  const tag = release.tag_name;
  if (typeof tag !== 'string' || !tag || tag.length > 200) throw new LicenseCheckError('Could not read the GitHub release tag.');
  const published = await revision(tag);
  const date = iso(release.published_at);
  const before = published.sha === head.sha
    ? { ...after, date, reference: tag }
    : await file(published, tag, date);
  return { before, after };
}

const unzip = promisify(gunzip);
const archiveError = () => new LicenseCheckError('This archive is too large or has an unsupported layout. Check it directly on npm.', 422);

// No installation, scripts or filesystem extraction. Reject ambiguous entries and
// cap raw bytes before tar parsing, even when an archive understates its size.
async function npmFiles(gzip: Buffer, name: string) {
  try {
    const bytes = await unzip(gzip, { maxOutputLength: 24 * MiB });
    // tar also recognizes compression internally. Do not allow a second layer.
    if (bytes.length < 512 || (bytes[0] === 0x1f && bytes[1] === 0x8b)) throw archiveError();
    const files = new Map<string, Buffer>();
    let root = '';
    await new Promise<void>((resolve, reject) => {
      let count = 0;
      const parser = new Parser({
        strict: true, zstd: false, brotli: false, maxMetaEntrySize: 16 * 1024,
        filter(path) {
          if (++count > 12_000) throw archiveError();
          return /^[\w.-]+\/(?:package\.json|(?:licen[cs]e|copying|unlicense)(?:[._-][\w.-]+)?)$/i.test(path);
        },
        onReadEntry(entry) {
          if (entry.type !== 'File' || entry.size > maxFile || files.size >= 8) throw archiveError();
          // Most npm archives use package/. Some (notably @types/node) use the basename.
          const [folder, key] = entry.path.split('/');
          if ((folder !== 'package' && folder !== name.split('/').pop()) || (root && root !== folder)) throw archiveError();
          root = folder;
          if (files.has(key)) throw archiveError();
          const chunks: Buffer[] = [];
          entry.on('data', (chunk: Buffer) => chunks.push(chunk));
          entry.on('end', () => files.set(key, Buffer.concat(chunks)));
          entry.resume();
        },
      });
      parser.on('error', reject);
      parser.on('end', resolve);
      parser.end(bytes);
    });
    return { files, root };
  } catch {
    throw archiveError();
  }
}

function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

async function npm(name: string, version: string | undefined, read: Read, notes: string[]) {
  const registry = 'https://registry.npmjs.org/';
  type Metadata = {
    name: string;
    'dist-tags': { latest?: string };
    versions: Record<string, { dist?: { integrity?: string } }>;
    time?: Record<string, string>;
  };
  const indexUrl = registry + name.replace('/', '%2f');
  // The compact packument omits timestamps but still carries archive integrity.
  const metadata = await json<Metadata>(read, indexUrl, 8 * MiB).catch(error => {
    if (!(error instanceof LicenseCheckError) || error.status !== 422) throw error;
    return json<Metadata>(read, indexUrl, 8 * MiB, true);
  });
  if (!metadata || metadata.name !== name || !metadata.versions) {
    throw new LicenseCheckError('That public npm package was not found. Check the name and scope.', 404);
  }
  const { versions: releases, time } = metadata;
  const versions = Object.keys(releases).filter(v => stable.test(v)).sort(compareVersions);
  const selected = version ?? metadata['dist-tags']?.latest;
  if (!selected || typeof selected !== 'string' || !stable.test(selected)) {
    throw new LicenseCheckError('Specify a stable npm version using three numbers, for example react@19.0.0.', 422);
  }
  const index = versions.indexOf(selected);
  if (index < 0) throw new LicenseCheckError('That version is not listed for this npm package.', 404);

  async function file(reference: string) {
    const integrity = releases[reference]?.dist?.integrity;
    if (typeof integrity !== 'string' || !integrity.startsWith('sha512-')) {
      throw new LicenseCheckError('npm did not provide a SHA-512 integrity value for this archive. Check the release manually.', 422);
    }
    const url = `${registry}${name}/-/${name.split('/').pop()}-${reference}.tgz`;
    const archive = await read(url, 6 * MiB);
    if (!archive || 'sha512-' + createHash('sha512').update(archive).digest('base64') !== integrity) {
      throw new LicenseCheckError('The archive could not be verified against npm. Please check this release manually.');
    }
    const { files, root } = await npmFiles(archive, name);
    const manifest = files.get('package.json');
    if (!manifest) throw archiveError();
    const pkg = JSON.parse(manifest.toString('utf8'));
    if (pkg?.name !== name || pkg.version !== reference) throw new LicenseCheckError('The archive and npm version disagree. Check the original release.');
    files.delete('package.json');
    const declared = declaration(pkg.license);
    const meta = { reference, url, declared, date: iso(time?.[reference]), revision: null };
    if (files.size !== 1) {
      notes.push(`${reference} · ${files.size ? 'Several possible license files' : 'No recognized root license file'} in this package. Review the archive.`);
      return inspect(null, { ...meta, path: null });
    }
    const [path, content] = [...files][0];
    const pointer = declared?.match(/^SEE LICEN[CS]E IN (.+)$/i);
    if (pointer && pointer[1] !== path) {
      notes.push(`${reference} · The manifest points to a different file. Review the archive.`);
    }
    return inspect(content, { ...meta, path: root + '/' + path });
  }

  const after = await file(selected);
  const before = index ? await file(versions[index - 1]) : null;
  if (!before) notes.push('npm lists no earlier stable version by version number.');
  return { before, after };
}

export async function checkLicense(target: Target, request: typeof fetch = fetch): Promise<LicenseComparison> {
  const notes: string[] = [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  const read = reader(request, controller.signal);
  try {
    const { name, kind } = target;
    const { before, after } = target.kind === 'github'
      ? await github(name, read, notes)
      : await npm(name, target.version, read, notes);
    for (const row of [before, after]) {
      if (!row?.sha256) continue;
      const { label, declared, reference } = row;
      if (label === review) {
        notes.push(`${reference} · The file did not match a complete known template. Read the original terms.`);
      } else if (label === 'MITNC-1.0') {
        notes.push(`${reference} · MITNC restricts Anthropic. Treat this as a custom license even if another tool reports MIT.`);
      }
      if (declared && declared !== 'NOASSERTION' && !/^SEE LICEN[CS]E IN /i.test(declared)
        && declared !== label && declared !== 'LicenseRef-' + label && label !== review) {
        notes.push(`${reference} · The ${kind === 'github' ? 'GitHub' : 'manifest'} label differs from the file. Check both before relying on it.`);
      }
    }
    const changed = before?.sha256 && after.sha256 ? before.sha256 !== after.sha256 : null;
    if (changed && before?.label === after.label) notes.push('The file bytes changed. Formatting or author credits can cause a difference.');
    if (before && before.declared !== after.declared && kind === 'npm') notes.push('The two package.json files declare different licenses or file references.');
    return { name, kind, before, after, changed, notes, checkedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof LicenseCheckError) throw error;
    if (controller.signal.aborted) throw new LicenseCheckError('The lookup timed out. Please try again later.', 504);
    throw new LicenseCheckError('The source could not be read. Check the name or try again later.');
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
