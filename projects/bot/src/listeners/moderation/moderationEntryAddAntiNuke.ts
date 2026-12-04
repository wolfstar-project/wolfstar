import type { ModerationManager } from '#lib/moderation';
import { trackAntiNukeCase } from '#lib/moderation/antinuke/track';
import { Events } from '#lib/types';
import { TypeVariation } from '#utils/moderationConstants';
import { ApplyOptions } from '@wolfstar/decorators';
import { Listener } from '@wolfstar/http-framework';

/**
 * Counts for the Anti-Nuke the bans and the kicks a moderator asks the bot for: the audit log names the bot, whose own
 * actions are never counted, so the case is what tells who asked for them. A ban that is also tracked from the audit
 * log (`moderation.track-bans`) is one action, counted by its target.
 */
@ApplyOptions<Listener.Options>({ emitter: 'client', event: Events.ModerationEntryAdd })
export class UserListener extends Listener {
	public async run(entry: ModerationManager.Entry) {
		if (entry.isUndo() || entry.moderatorId === process.env.CLIENT_ID) return;

		const kind =
			entry.type === TypeVariation.Kick ? 'kick' : entry.type === TypeVariation.Ban || entry.type === TypeVariation.Softban ? 'ban' : null;
		if (kind === null) return;

		await trackAntiNukeCase(entry.guild, entry.moderatorId, entry.userId, kind);
	}
}
