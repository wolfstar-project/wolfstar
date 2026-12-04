import { readSettings } from '#lib/database';
import { getReportDenial, submitReport } from '#lib/moderation/reports/submit';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

vi.mock('#lib/database', async (original) => ({
	...(await original<typeof import('#lib/database')>()),
	readSettings: vi.fn()
}));

const guildId = '254360814063058944';
const reporterId = '266624760782258186';
const targetId = '242043489611808769';
const t = ((key: string) => key) as never;

function mockSettings(changes: Partial<ReadonlyGuildData>) {
	vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings(), id: guildId, reportsChannel: '1', ...changes } as ReadonlyGuildData);
}

describe('who can be reported', () => {
	beforeEach(() => {
		container.gatewayClient = { user: { id: '1' } } as never;
		mockSettings({ modulesReports: true });
	});

	test('GIVEN a bot THEN it cannot be reported', async () => {
		expect(await getReportDenial(t, guildId, reporterId, { targetId, targetBot: true })).toBe('commands/report:targetBot');
	});

	test('GIVEN a member THEN they can be reported', async () => {
		expect(await getReportDenial(t, guildId, reporterId, { targetId, targetBot: false })).toBeNull();
	});

	test('GIVEN a report kept before bots were recorded THEN it is read as a member', async () => {
		expect(await getReportDenial(t, guildId, reporterId, { targetId })).toBeNull();
	});

	test('GIVEN the bot itself THEN it keeps its own answer', async () => {
		expect(await getReportDenial(t, guildId, reporterId, { targetId: '1', targetBot: true })).toBe('commands/report:targetWolf');
	});

	test('GIVEN a bot reported from a form that was open THEN the report is refused', async () => {
		const subject = { targetId, targetTag: 'bot', targetBot: true, message: null };

		expect(await submitReport(t, guildId, reporterId, subject, 'reason')).toBe('commands/report:targetBot');
	});
});

describe('reports of a module that is off', () => {
	beforeEach(() => {
		container.gatewayClient = { user: { id: '1' } } as never;
	});

	test('GIVEN the reports module on THEN a member can report', async () => {
		mockSettings({ modulesReports: true });

		expect(await getReportDenial(t, guildId, reporterId, { targetId })).toBeNull();
	});

	test('GIVEN the reports module off THEN a member cannot report', async () => {
		mockSettings({ modulesReports: false });

		expect(await getReportDenial(t, guildId, reporterId, { targetId })).toBe('preconditions:disabledModuleReports');
	});

	test('GIVEN a form that was open when the module was turned off THEN its report is refused', async () => {
		mockSettings({ modulesReports: false });
		const subject = { targetId, targetTag: 'target', message: null };

		expect(await submitReport(t, guildId, reporterId, subject, 'reason')).toBe('preconditions:disabledModuleReports');
	});
});
