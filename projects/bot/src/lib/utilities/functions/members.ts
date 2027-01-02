import { isInteractionsServer } from '#utils/worker';
import { container } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';

/**
 * How many members Discord lists in one request, at most.
 */
export const MemberPageSize = 1000;

/**
 * Reads every member of a guild, and caches them. The gateway sends them in one go; the process that only answers the
 * interactions has no connection to ask on, so it lists them from the API.
 *
 * @remarks The pages are given one at a time and not kept: a big server would not fit the memory of a Worker.
 */
export async function* fetchMemberPages(guildId: string): AsyncGenerator<Array<GuildMember>> {
	const { members } = container.gatewayClient;
	if (!isInteractionsServer()) {
		yield await members.request(guildId);
		return;
	}

	let after: string | undefined;
	for (;;) {
		const page = await members.list(guildId, { limit: MemberPageSize, after });
		yield page;
		if (page.length < MemberPageSize) {
			return;
		}

		after = page.at(-1)?.id ?? undefined;
	}
}
