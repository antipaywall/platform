export type LicenseEvidence = {
  reference: string;
  revision: string | null;
  date: string | null;
  url: string;
  path: string | null;
  label: string;
  declared: string | null;
  excerpt: string | null;
  sha256: string | null;
};

export type LicenseComparison = {
  kind: 'github' | 'npm';
  name: string;
  checkedAt: string;
  before: LicenseEvidence | null;
  after: LicenseEvidence;
  changed: boolean | null;
  notes: string[];
};

/** Only compare declarations when we have evidence from the published archive. */
export function manifestWarning({ declared, path, label }: LicenseEvidence): string | null {
  if (!declared || !path) return null;
  const pointer = declared.match(/^SEE LICEN[CS]E IN (.+)$/i);
  if (pointer) {
    return pointer[1].replace(/^\.\//, '') === path.split('/').pop()
      ? null : 'The manifest points to a different file. Review the archive.';
  }
  if (label === 'Review needed' || declared === label) return null;
  if (label === 'MITNC-1.0' && declared === 'LicenseRef-MITNC-1.0') return null;
  return 'The manifest label differs from the file. Check both before relying on it.';
}

export class LicenseCheckError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export const stable = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
const npmName = /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/;
const githubName = /^[\da-z](?:[\da-z-]{0,37}[\da-z])?\/[\w.-]{1,100}$/i;
export type Target = { kind: 'github'; name: string } | { kind: 'npm'; name: string; version?: string };

export function licenseTarget(input: string): Target {
  const value = input.trim().replace(/\/$/, '');
  const invalid = new LicenseCheckError('Enter a GitHub owner/repository, a public npm name or an exact npm version such as react@19.0.0.', 400);
  if (!value || value.length > 300 || /^(?:gh[pours]_|github_pat_|npm_)[\da-z_]{16,}/i.test(value) || /[^\x21-\x7e]/.test(value)) throw invalid;
  const git = value.replace(/^(?:https:\/\/)?(?:www\.)?github\.com\//i, '').replace(/\.git$/, '');
  if (githubName.test(git) && !/\/\.{1,2}$/.test(git)) return { kind: 'github', name: git.toLowerCase() };
  const pkg = value.replace(/^(?:https:\/\/)?(?:www\.)?npmjs\.com\/package\//i, '').replace('/v/', '@');
  const at = pkg.lastIndexOf('@');
  const name = at > 0 ? pkg.slice(0, at) : pkg;
  const version = at > 0 ? pkg.slice(at + 1) : undefined;
  if (name.length > 214 || !npmName.test(name) || (version !== undefined && !stable.test(version))) throw invalid;
  return { kind: 'npm', name, version };
}
