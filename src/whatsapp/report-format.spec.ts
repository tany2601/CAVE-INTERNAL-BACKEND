import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WhatsappReports } from './whatsapp.reports.js';
import { cleanRecipients, legacyRecipients, ReportRecipient } from './whatsapp.settings.js';

const templates = { report: 'cave_report', reportFile: 'cave_report_file' };

const R = (phone: string, o: Partial<ReportRecipient> = {}): ReportRecipient => ({ phone, daily: true, weekly: true, monthly: true, excel: true, ...o });

describe('what each number gets', () => {
  it('keeps what each number was set to, and drops bad or repeated numbers', () => {
    const out = cleanRecipients([{ phone: '98450 12345', excel: false, weekly: false }, { phone: '9845012345' }, { phone: 'abc' }]);
    expect(out).toEqual([{ phone: '919845012345', daily: true, weekly: false, monthly: true, excel: false }]);
  });

  it('old settings: every number gets every report, with Excel if any report had it', () => {
    expect(legacyRecipients({ phones: ['919845012345'], formats: { daily: 'text', weekly: 'excel', monthly: 'text' } })).toEqual([R('919845012345')]);
    expect(legacyRecipients({ phones: ['919845012345'], formats: { daily: 'text', weekly: 'text', monthly: 'text' } })).toEqual([R('919845012345', { excel: false })]);
    expect(legacyRecipients({ phones: ['919845012345'], excel: false })).toEqual([R('919845012345', { excel: false })]);
  });

  let enqueue: ReturnType<typeof vi.fn>;
  let uploadMedia: ReturnType<typeof vi.fn>;
  let generate: ReturnType<typeof vi.fn>;
  const build = (recipients: ReportRecipient[], formats = { daily: 'excel', weekly: 'excel', monthly: 'excel' }) => {
    const prisma: any = {
      branch: { findMany: vi.fn().mockResolvedValue([{ id: 'b1', name: 'CAVE Karkala' }]) },
      session: { findMany: vi.fn().mockResolvedValue([]) },
      branchTransaction: { findMany: vi.fn().mockResolvedValue([]) },
      staffPayout: { findMany: vi.fn().mockResolvedValue([]) },
      whatsappMessage: { count: vi.fn().mockResolvedValue(0) },
    };
    const client: any = { templates, isConfigured: () => true, uploadMedia };
    const outbox: any = { enqueue };
    const settings: any = { get: vi.fn().mockResolvedValue({ recipients, daily: true, weekly: true, monthly: true, formats }) };
    const exporter: any = { generate };
    return new WhatsappReports(prisma, client, outbox, settings, exporter);
  };

  beforeEach(() => {
    enqueue = vi.fn().mockResolvedValue(true);
    uploadMedia = vi.fn().mockResolvedValue('doc-1');
    generate = vi.fn().mockResolvedValue({ file: Buffer.from('x'), fileName: 'r.xlsx' });
  });

  it('a number that wants Excel gets the file and cave_report_file', async () => {
    await build([R('919845012345')]).sendTest('2026-12-01', '2026-12-01');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report_file', header: { id: 'doc-1', kind: 'document' } });
  });

  it('text-only numbers get cave_report; no file is made when nobody wants one', async () => {
    await build([R('919845012345', { excel: false })]).sendTest('2026-12-01', '2026-12-01');
    expect(generate).not.toHaveBeenCalled();
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report' });
    expect(enqueue.mock.calls[0][0].header).toBeUndefined();
  });

  it('one report, two numbers: the file is made once and only the number that wants it gets it', async () => {
    await build([R('919845012345'), R('919900011111', { excel: false })]).sendTest('2026-12-01', '2026-12-01');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0]).toMatchObject({ to: '919845012345', template: 'cave_report_file' });
    expect(enqueue.mock.calls[1][0]).toMatchObject({ to: '919900011111', template: 'cave_report' });
    expect(enqueue.mock.calls[1][0].header).toBeUndefined();
  });

  it('a report set to text goes as text to everyone, even numbers that like Excel', async () => {
    await build([R('919845012345')], { daily: 'text', weekly: 'excel', monthly: 'excel' }).sendTest('2026-12-01', '2026-12-01');
    expect(generate).not.toHaveBeenCalled();
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report' });
  });

  it('falls back to the text report when the Excel file cannot be made or uploaded', async () => {
    uploadMedia.mockRejectedValue(new Error('upload failed'));
    await build([R('919845012345')]).sendTest('2026-12-01', '2026-12-01');
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report' });
    expect(enqueue.mock.calls[0][0].header).toBeUndefined();
  });
});
