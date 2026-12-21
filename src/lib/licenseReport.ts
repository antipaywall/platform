// Shared shape of @antipaywall/license-checker --review --json and --compare.
type Package = {
  name: string;
  version: string;
  declared: string | null;
  detected: string | null;
  license: string;
  licenseHash: string | null;
  issues: string[];
};

type Change = { name: string; before: string; after: string; reasons: string[] };

export type LicenseReport = {
  schemaVersion: 1;
  packages: Package[];
  changes: Change[];
};

export const maxReportBytes = 10 * 1024 * 1024;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const nullable = (value: unknown) => value === null || text(value);
const messages = (value: unknown) => Array.isArray(value) && value.every(text);

function isReport(value: unknown): value is LicenseReport {
  return isObject(value) && value.schemaVersion === 1 &&
    Array.isArray(value.packages) && value.packages.every(p =>
      isObject(p) && text(p.name) && text(p.version) && text(p.license) &&
      nullable(p.declared) && nullable(p.detected) && nullable(p.licenseHash) && messages(p.issues)
    ) && Array.isArray(value.changes) && value.changes.every(c =>
      isObject(c) && text(c.name) && text(c.before) && text(c.after) && messages(c.reasons)
    );
}

export async function readReport(file: Pick<File, 'text' | 'size'>): Promise<LicenseReport> {
  if (file.size > maxReportBytes) throw new Error('Choose a report under 10 MB.');
  let value: unknown;
  try {
    value = JSON.parse(await file.text());
  } catch {
    // A JSON.parse error can contain untrusted fragments of the file.
    throw new Error('Couldn’t read this file. Choose a complete JSON report.');
  }
  if (!isReport(value)) throw new Error('Choose a version 1 Antipaywall report made with --review --json or --compare.');
  return value;
}

export type View = 'issues' | 'changes' | 'all';

export function reportRows(report: LicenseReport, view: View, query: string) {
  const term = query.trim().toLowerCase();
  if (view === 'changes') return report.changes.filter(c =>
    [c.name, c.before, c.after, ...c.reasons].some(v => v.toLowerCase().includes(term))
  );
  return report.packages.filter(p =>
    (view === 'all' || p.issues.length > 0) &&
    [p.name, p.version, p.declared, p.detected, p.license, ...p.issues].some(v => v?.toLowerCase().includes(term))
  );
}

export const demoReport: LicenseReport = {
  schemaVersion: 1,
  packages: [
    {
      name: '@example/parser', version: '1.4.2', declared: 'MIT', detected: 'LicenseRef-MITNC-1.0',
      license: 'MIT', licenseHash: null,
      issues: ['package.json declares MIT. The license file adds an exclusion for Anthropic.'],
    },
    {
      name: '@example/encoder', version: '3.1.0', declared: null, detected: null,
      license: 'UNKNOWN', licenseHash: null, issues: ['No license declaration or license file found.'],
    },
    {
      name: '@example/reader', version: '2.0.0', declared: 'ISC', detected: 'ISC',
      license: 'ISC', licenseHash: null, issues: [],
    },
  ],
  changes: [
    { name: '@example/parser', before: '1.4.1', after: '1.4.2', reasons: ['File identification changed from MIT to LicenseRef-MITNC-1.0.'] },
  ],
};
