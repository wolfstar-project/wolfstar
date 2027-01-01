import { isInteractionsServer } from '#utils/worker';
import { container } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';

/**
 * How many members Discord lists in one request, at most.
 */
export const MemberPageSize = 1000;

/**
 * Reads every member of a guild, and caches them. The gateway sends them in one go; the process that only answers the
 * interactions has no connection to ask on, so it lists them page by page from the API.
 */
export async function fetchAllMembers(guildId: string): Promise<Array<GuildMember>> {
	const { members } = container.gatewayClient;
	if (!isInteractionsServer()) {
		return members.request(guildId);
	}

	const all: Array<GuildMember> = [];
	for (;;) {
		const page = await members.list(guildId, { limit: MemberPageSize, after: all.at(-1)?.id ?? undefined });
		all.push(...page);
		if (page.length < MemberPageSize) {
			return all;
		}
	}
}
