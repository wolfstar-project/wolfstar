import { hasCompletedNativeOnboarding, startAfterNativeOnboarding } from '#lib/verification/members';
import { getLogPrefix } from '#utils/functions';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildMember } from '@wolfstar/plugin-gateway';

/**
 * Starts the `NativeOnboarding` stage of a member who just completed Discord's own onboarding of the guild (their
 * `CompletedOnboarding` flag), see `lib/verification`.
 *
 * @remarks Only an update that turns the flag on is read: the other updates of a member cost nothing. Without the
 * previous state of the member, an update with the flag is read, and starts something only for a member who waits for it.
 */
@RegisterAsDispatchListener('guildMemberUpdate')
export class UserListener extends EventGatewayListener<'guildMemberUpdate'> {
	public async run(previous: GuildMember | null, next: GuildMember) {
		if (next.id === null || !hasCompletedNativeOnboarding(next)) {
			return;
		}
		const known = previous !== null && !previous.partial;
		if (known && hasCompletedNativeOnboarding(previous)) {
			return;
		}

		try {
			await startAfterNativeOnboarding(next.guildId, next.id, known);
		} catch (error) {
			this.container.logger.error(`${getLogPrefix(this)} Could not go on with the verification of a member of ${next.guildId}:`, error);
		}
	}
}
