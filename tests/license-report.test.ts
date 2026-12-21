import { describe, expect, it, vi } from 'vitest';
import { demoReport, maxReportBytes, readReport, reportRows } from '../src/lib/licenseReport';

const read = (data: unknown) => readReport(new Blob([JSON.stringify(data)]));

describe('local license review', () => {
  it('accepts reports with extra metadata and keeps versions distinct', async () => {
    const report = await read({
      ...demoReport, source: 'local',
      packages: [...demoReport.packages, { ...demoReport.packages[0], version: '1.5.0' }],
    });
    expect(reportRows(report, 'all', 'parser').map(r => 'version' in r && r.version)).toEqual(['1.4.2', '1.5.0']);
    expect(reportRows(report, 'issues', '  Mitnc ')).toHaveLength(2);
    expect(reportRows(report, 'issues', 'reader')).toHaveLength(0);
    expect(reportRows(report, 'all', 'reader')).toHaveLength(1);
    expect(reportRows(report, 'changes', '1.4.1')).toEqual(demoReport.changes);
    expect(reportRows(report, 'changes', 'MITNC')).toEqual(demoReport.changes);
    expect(reportRows(report, 'issues', 'NO LICENSE')).toHaveLength(1);
  });

  it('checks size before reading and keeps parse errors private', async () => {
    const text = vi.fn();
    await expect(readReport({ size: maxReportBytes + 1, text })).rejects.toThrow(/10 MB/);
    expect(text).not.toHaveBeenCalled();
    await expect(readReport(new Blob(['private-project']))).rejects.toThrow(/^Couldn’t read this file/);
  });

  it.each([
    null, [], { ...demoReport, schemaVersion: 2 }, { ...demoReport, changes: {} },
    { ...demoReport, packages: [null] },
    { ...demoReport, packages: [{ ...demoReport.packages[0], issues: ['one', 2] }] },
    { ...demoReport, changes: [{ ...demoReport.changes[0], reasons: [null] }] },
    { ...demoReport, packages: [{ ...demoReport.packages[0], detected: {} }] },
  ])('rejects unsupported or incomplete data %#', async input => {
    await expect(read(input)).rejects.toThrow(/version 1/);
  });
});
