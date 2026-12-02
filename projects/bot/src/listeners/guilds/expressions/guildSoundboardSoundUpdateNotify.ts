import { getChangedValues, getUpdateAuditKeys } from '#lib/moderation/audit/fields';
import { sendSimpleLog } from '#lib/moderation/logs/simple';
import { AuditLogEvent } from 'discord-api-types/v10';
import { Colors } from '#utils/constants';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { SoundboardSound } from '@wolfstar/plugin-gateway';

@RegisterAsDispatchListener('guildSoundboardSoundUpdate')
export class UserListener extends EventGatewayListener<'guildSoundboardSoundUpdate'> {
	public async run(previous: SoundboardSound | null, next: SoundboardSound) {
		if (!next.guildId || previous === null || previous.name === next.name) return;

		await sendSimpleLog(
			next.guildId,
			'logsExpressions',
			(t) => ({
				color: Colors.Yellow,
				author: `${next.name} (${next.soundId})`,
				lines: [t('events/guilds-logs:fieldRenamed', { previous: previous.name, next: next.name })],
				footer: t('events/guilds-logs:soundUpdate')
			}),
			// The log shows a rename and nothing else: an entry of another change (its volume) is not of this one.
			{ changedBy: getUpdateAuditKeys(AuditLogEvent.SoundboardSoundUpdate, next.soundId, getChangedValues(previous, next, [['name', 'name']])) }
		);
	}
}
