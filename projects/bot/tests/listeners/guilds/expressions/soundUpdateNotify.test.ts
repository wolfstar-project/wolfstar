import { hashAuditValue } from '#lib/moderation/audit/fields';
import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { UserListener } from '#root/listeners/guilds/expressions/guildSoundboardSoundUpdateNotify';
import { AuditLogEvent } from 'discord-api-types/v10';

vi.mock('#lib/moderation/logs/simple', () => ({ sendSimpleLog: vi.fn(async () => undefined) }));

describe('guildSoundboardSoundUpdateNotify', () => {
	const listener = Object.create(UserListener.prototype) as UserListener;

	test('GIVEN a renamed sound THEN its log waits only for an entry that changed its name', async () => {
		const previous = { soundId: '3', guildId: '1', name: 'a', volume: 1 };
		const next = { ...previous, name: 'b' };
		await listener.run(previous as never, next as never);
		expect(sendSimpleLog).toHaveBeenCalledWith('1', 'logsExpressions', expect.any(Function), {
			changedBy: [{ action: AuditLogEvent.SoundboardSoundUpdate, targetId: '3', fields: ['name'], values: { name: hashAuditValue('b') } }]
		});
	});
});
