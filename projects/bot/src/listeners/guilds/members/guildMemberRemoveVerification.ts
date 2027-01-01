import { leaveVerification } from '#lib/verification/members';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import type { GatewayGuildMemberRemoveDispatchData } from 'discord-api-types/v10';

/**
 * Marks as left a member who waited in the verification and left the guild, so the time limit of their stay never kicks
 * them, should they join again.
 */
@RegisterAsDispatchListener('guildMemberRemove')
export class UserListener extends EventGatewayListener<'guildMemberRemove'> {
	public async run(_member: GuildMember | null, data: GatewayGuildMemberRemoveDispatchData) {
		try {
			await leaveVerification(data.guild_id, data.user);
		} catch (error) {
			this.container.logger.error(`${getLogPrefix(this)} Could not mark ${data.user.id} as left in ${data.guild_id}:`, error);
		}
	}
}
