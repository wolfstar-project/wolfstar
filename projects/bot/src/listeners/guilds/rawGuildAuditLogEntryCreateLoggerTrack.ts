import { trackAntiNukeAuditEntry } from '#lib/moderation/antinuke/track';
import { recordAuditEntry } from '#lib/moderation/audit/record';
import { getLogger } from '#utils/functions/guild';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';

/**
 * Hands the audit log entries to the logger managers, which pass who did what to the listener that waits for it, keeps
 * who made them for the logs that say `Changed by` (`recordAuditEntry`), and counts them for the Anti-Nuke
 * (`trackAntiNukeAuditEntry`, which never throws).
 */
@RegisterAsDispatchListener('guildAuditLogEntryCreate')
export class UserListener extends EventGatewayListener<'guildAuditLogEntryCreate'> {
	public override async run(entry: GuildAuditLogsEntry) {
		const guild = await this.container.gatewayClient.guilds.resolve(entry.guildId);
		if (!guild) return;

		const logger = await getLogger(guild);
		await Promise.all([recordAuditEntry(logger, entry), trackAntiNukeAuditEntry(guild, entry)]);
	}
}
