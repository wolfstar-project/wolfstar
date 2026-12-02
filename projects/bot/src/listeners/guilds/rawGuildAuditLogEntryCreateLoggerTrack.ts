import { recordAuditEntry } from '#lib/moderation/audit/record';
import { getLogger } from '#utils/functions/guild';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildAuditLogsEntry } from '@wolfstar/plugin-gateway';

/**
 * Hands the audit log entries to the logger managers, which pass who did what to the listener that waits for it, and
 * keeps who made them for the logs that say `Changed by` (`recordAuditEntry`).
 */
@RegisterAsDispatchListener('guildAuditLogEntryCreate')
export class UserListener extends EventGatewayListener<'guildAuditLogEntryCreate'> {
	public override async run(entry: GuildAuditLogsEntry) {
		const guild = await this.container.gatewayClient.guilds.resolve(entry.guildId);
		if (!guild) return;

		await recordAuditEntry(await getLogger(guild), entry);
	}
}
