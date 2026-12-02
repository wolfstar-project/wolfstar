import { hashAuditValue } from '#lib/moderation/audit/fields';
import { rememberAuditExecutor } from '#lib/moderation/audit/executors';
import { recordAuditEntry } from '#lib/moderation/audit/record';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/moderation/audit/executors', () => ({ rememberAuditExecutor: vi.fn(async () => undefined) }));

describe('recordAuditEntry', () => {
	const guildId = '254360814063058944';

	function createLogger() {
		const manager = () => ({ setFromAuditLogs: vi.fn() });
		return {
			guild: { id: guildId },
			ban: manager(),
			unban: manager(),
			kick: manager(),
			nickname: manager(),
			timeout: manager(),
			roleUpdate: manager(),
			prune: manager()
		};
	}

	function entry(data: {
		action: AuditLogEvent;
		executorId?: string | null;
		targetId?: string | null;
		reason?: string | null;
		changes?: unknown[];
	}) {
		return { id: '1', guildId, executorId: '7', targetId: '1', reason: null, changes: [], createdTimestamp: 1_000, ...data } as never;
	}

	// The clock of the process, far from the time the ID of the entry says (1 000), as a host clock that drifted or a
	// worker that replays late would be:
	const now = 5_000_000;
	beforeEach(() => {
		vi.mocked(rememberAuditExecutor).mockClear();
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(now);
	});
	afterEach(() => vi.useRealTimers());

	test('GIVEN an entry with no executor THEN nothing is handed over', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MemberBanAdd, executorId: null }));
		expect(logger.ban.setFromAuditLogs).not.toHaveBeenCalled();
		expect(rememberAuditExecutor).not.toHaveBeenCalled();
	});

	test('GIVEN a ban THEN the ban manager gets it as before', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MemberBanAdd, reason: 'r' }));
		expect(logger.ban.setFromAuditLogs).toHaveBeenCalledWith('1', { userId: '7', reason: 'r' });
		expect(rememberAuditExecutor).not.toHaveBeenCalled();
	});

	test('GIVEN a channel delete with no manager THEN the executor is remembered under the channel, with when the bot learned of it', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.ChannelDelete }));
		expect(rememberAuditExecutor).toHaveBeenCalledWith(guildId, [{ action: AuditLogEvent.ChannelDelete, targetId: '1' }], '7', now, '1', {});
	});

	test('GIVEN a channel update THEN the fields it changed are kept with its executor', async () => {
		const logger = createLogger();
		await recordAuditEntry(
			logger as never,
			entry({
				action: AuditLogEvent.ChannelUpdate,
				changes: [
					{ key: 'name', old: 'a', new: 'b' },
					{ key: 'topic', new: 'c' }
				]
			})
		);
		expect(rememberAuditExecutor).toHaveBeenCalledWith(guildId, [{ action: AuditLogEvent.ChannelUpdate, targetId: '1' }], '7', now, '1', {
			name: hashAuditValue('b'),
			topic: hashAuditValue('c')
		});
	});

	test('GIVEN a member prune, which has no target THEN it does not throw', async () => {
		const logger = createLogger();
		await expect(recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MemberPrune, targetId: null }))).resolves.toBeUndefined();
	});

	test('GIVEN a ban with no target THEN the manager is not called', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MemberBanAdd, targetId: null }));
		expect(logger.ban.setFromAuditLogs).not.toHaveBeenCalled();
	});

	test('GIVEN a member update that changed the nickname THEN the nickname manager gets it', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MemberUpdate, changes: [{ key: 'nick', old: 'a', new: 'b' }] }));
		expect(logger.nickname.setFromAuditLogs).toHaveBeenCalledWith('1', { userId: '7', reason: null });
		expect(logger.timeout.setFromAuditLogs).not.toHaveBeenCalled();
	});

	test('GIVEN a bulk deletion THEN the prune manager gets who did it', async () => {
		const logger = createLogger();
		await recordAuditEntry(logger as never, entry({ action: AuditLogEvent.MessageBulkDelete, targetId: '9' }));
		expect(logger.prune.setFromAuditLogs).toHaveBeenCalledWith('9', { userId: '7' });
	});
});
