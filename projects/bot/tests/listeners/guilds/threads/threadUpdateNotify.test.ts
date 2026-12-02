import { hashAuditValue } from '#lib/moderation/audit/fields';
import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { UserListener } from '#root/listeners/guilds/threads/threadUpdateNotify';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/moderation/logs/simple', () => ({ sendSimpleLog: vi.fn(async () => undefined) }));

describe('threadUpdateNotify', () => {
	const listener = Object.create(UserListener.prototype) as UserListener;

	test('GIVEN a renamed thread THEN its log waits for an entry that changed its name', async () => {
		const previous = { id: '3', guildId: '1', name: 'a', archived: false, locked: false };
		const next = { ...previous, name: 'b' };
		await listener.run(previous as never, next as never);
		expect(sendSimpleLog).toHaveBeenCalledWith('1', 'logsThreads', expect.any(Function), {
			changedBy: [{ action: AuditLogEvent.ThreadUpdate, targetId: '3', fields: ['name'], values: { name: hashAuditValue('b') } }]
		});
	});
});
