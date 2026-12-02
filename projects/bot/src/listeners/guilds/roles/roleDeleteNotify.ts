import { readSettings } from '#lib/database';
import { createTranslator } from '#lib/structures/commands/utils';
import { Colors } from '#utils/constants';
import { getChangedByLine } from '#lib/moderation/audit/executors';
import { getLogger } from '#utils/functions';
import { AuditLogEvent } from 'discord-api-types/v10';
import { EmbedBuilder } from '@discordjs/builders';
import { fetchT } from '@wolfstar/plugin-i18next';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { Role } from '@wolfstar/plugin-gateway';

@RegisterAsDispatchListener('guildRoleDelete')
export class UserListener extends EventGatewayListener<'guildRoleDelete'> {
	public async run(role: Role | null) {
		// When the event came: the entry of the audit log that explains it is not much older.
		const receivedAt = Date.now();
		// The role was not cached, its name is unknown:
		if (role === null) return;

		const settings = await readSettings(role);
		const logger = await getLogger(role);
		await logger.send({
			key: 'logsRoleDelete',
			channelId: settings.logsRoleDelete,
			makeMessage: async () => {
				const t = createTranslator(await fetchT(logger.guild));
				// Who did it, when the audit log says so:
				const changedBy = await getChangedByLine(t, logger, [{ action: AuditLogEvent.RoleDelete, targetId: role.id }], { since: receivedAt });

				return new EmbedBuilder()
					.setColor(Colors.Red)
					.setAuthor({ name: `${role.name} (${role.id})`, iconURL: logger.guild.iconURL({ size: 64, extension: 'png' }) ?? undefined })
					.setDescription(changedBy)
					.setFooter({ text: t('events/guilds-logs:roleDelete') })
					.setTimestamp();
			}
		});
	}
}
