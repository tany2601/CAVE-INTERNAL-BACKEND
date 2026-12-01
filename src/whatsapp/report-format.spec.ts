import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WhatsappReports } from './whatsapp.reports.js';
import { cleanFormats } from './whatsapp.settings.js';

const templates = { report: 'cave_report', reportFile: 'cave_report_file' };

describe('how each report goes out', () => {
  it('cleans the saved formats; the old single "attach Excel" switch is the starting point', () => {
    expect(cleanFormats()).toEqual({ daily: 'excel', weekly: 'excel', monthly: 'excel' });
    expect(cleanFormats(undefined, false)).toEqual({ daily: 'text', weekly: 'text', monthly: 'text' });
    expect(cleanFormats({ daily: 'text', weekly: 'bogus', monthly: 'image' }, true)).toEqual({ daily: 'text', weekly: 'excel', monthly: 'excel' });
  });

  let enqueue: ReturnType<typeof vi.fn>;
  let uploadMedia: ReturnType<typeof vi.fn>;
  let generate: ReturnType<typeof vi.fn>;
  const build = (formats: any) => {
    const prisma: any = {
      branch: { findMany: vi.fn().mockResolvedValue([{ id: 'b1', name: 'CAVE Karkala' }]) },
      session: { findMany: vi.fn().mockResolvedValue([]) },
      branchTransaction: { findMany: vi.fn().mockResolvedValue([]) },
      staffPayout: { findMany: vi.fn().mockResolvedValue([]) },
      whatsappMessage: { count: vi.fn().mockResolvedValue(0) },
    };
    const client: any = { templates, isConfigured: () => true, uploadMedia };
    const outbox: any = { enqueue };
    const settings: any = { get: vi.fn().mockResolvedValue({ phones: ['919845012345'], daily: true, weekly: true, monthly: true, formats }) };
    const exporter: any = { generate };
    return new WhatsappReports(prisma, client, outbox, settings, exporter);
  };

  beforeEach(() => {
    enqueue = vi.fn().mockResolvedValue(true);
    uploadMedia = vi.fn().mockResolvedValue('doc-1');
    generate = vi.fn().mockResolvedValue({ file: Buffer.from('x'), fileName: 'r.xlsx' });
  });

  it('a report set to "message with Excel" goes out with the file and cave_report_file', async () => {
    await build({ daily: 'excel', weekly: 'text', monthly: 'text' }).sendTest('2026-12-01', '2026-12-01');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report_file', header: { id: 'doc-1', kind: 'document' } });
  });

  it('a report set to "text message" goes out as cave_report, with no file made at all', async () => {
    await build({ daily: 'text', weekly: 'excel', monthly: 'excel' }).sendTest('2026-12-01', '2026-12-01');
    expect(generate).not.toHaveBeenCalled();
    expect(uploadMedia).not.toHaveBeenCalled();
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report' });
    expect(enqueue.mock.calls[0][0].header).toBeUndefined();
  });

  it('falls back to the text report when the Excel file cannot be made or uploaded', async () => {
    uploadMedia.mockRejectedValue(new Error('upload failed'));
    await build({ daily: 'excel', weekly: 'excel', monthly: 'excel' }).sendTest('2026-12-01', '2026-12-01');
    expect(enqueue.mock.calls[0][0]).toMatchObject({ template: 'cave_report' });
    expect(enqueue.mock.calls[0][0].header).toBeUndefined();
  });
});
