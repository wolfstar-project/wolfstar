import type { Snowflake } from 'discord-api-types/v10';
import type { Database } from '../../index.js';
import { formatTimestamp, parseTimestamp } from '../time.js';
import { fetchLatestVerificationMember } from './members.js';
import type { VerificationFlag } from './types.js';

/**
 * A member the bot of before the merge had wait, in the Join Guard (with its flag) or in the Onboarding (with none), and
 * the migration did not copy.
 */
export interface UncopiedVerificationMember {
	readonly guildId: Snowflake;
	readonly userId: Snowflake;
	readonly flag: VerificationFlag | null;
}

/**
 * Reads the members who started to wait in the two old modules after the migration copied them: the bot of before runs
 * until the new one is up. A member with a row at least as recent in the verification is left out, so they are read once.
 *
 * @param orm - The client to read with.
 * @param since - From when to look, in milliseconds.
 * @returns One entry for each member, the one of the Join Guard first.
 */
export async function fetchUncopiedVerificationMembers(
	orm: Pick<Database['orm'], 'public'>,
	since: number
): Promise<Array<UncopiedVerificationMember>> {
	const from = formatTimestamp(since) as never;
	const [flagged, others] = await Promise.all([
		orm.public.JoinGuardCheckpoint.where({ status: 'Waiting' })
			.where((row) => row.createdAt.gte(from))
			.all(),
		orm.public.OnboardingVerification.where({ status: 'Waiting' })
			.where((row) => row.createdAt.gte(from))
			.all()
	]);
	const candidates = [
		...flagged.map((row) => ({
			row,
			flag: {
				ruleId: row.ruleId === null ? null : String(row.ruleId),
				ruleName: row.ruleName,
				accountCreatedAt: parseTimestamp(row.accountCreatedAt),
				defaultAvatar: row.defaultAvatar,
				generatedName: row.generatedName
			}
		})),
		...others.map((row) => ({ row, flag: null }))
	];

	const members = new Map<string, UncopiedVerificationMember>();
	for (const { row, flag } of candidates) {
		const guildId = String(row.guildId);
		const userId = String(row.userId);
		const key = `${guildId}:${userId}`;
		if (members.has(key)) {
			continue;
		}

		const latest = await fetchLatestVerificationMember(orm, guildId, userId);
		if (latest === null || latest.createdAt < parseTimestamp(row.createdAt)) {
			members.set(key, { guildId, userId, flag });
		}
	}
	return [...members.values()];
}

/**
 * A stage a member passed in one of the two old modules.
 */
export interface LegacyVerificationPass {
	readonly guildId: Snowflake;
	readonly userId: Snowflake;
	/** The stage, which kept its ID, or `Trust` for the checkpoint of the Join Guard, which is the `Trust` stage now. */
	readonly stage: { readonly kind: 'Stage'; readonly id: string } | { readonly kind: 'Trust' };
	/** In milliseconds. */
	readonly passedAt: number;
}

/**
 * Reads what the members passed in the two old modules, the bot of before having let them pass after the migration
 * copied their rows.
 *
 * @param orm - The client to read with.
 * @param since - From when to look, in milliseconds.
 */
export async function fetchLegacyVerificationPasses(orm: Pick<Database['orm'], 'public'>, since: number): Promise<Array<LegacyVerificationPass>> {
	const from = formatTimestamp(since) as never;
	const [stages, checkpoints] = await Promise.all([
		orm.public.OnboardingVerification.where({ status: 'Passed' })
			.where((row) => row.resolvedAt.gte(from))
			.select('guildId', 'userId', 'stageId', 'resolvedAt')
			.all(),
		orm.public.JoinGuardCheckpoint.where({ status: 'Verified' })
			.where((row) => row.resolvedAt.gte(from))
			.select('guildId', 'userId', 'resolvedAt')
			.all()
	]);

	const toPass = (
		row: { guildId: bigint; userId: bigint; resolvedAt: (typeof stages)[number]['resolvedAt'] },
		stage: LegacyVerificationPass['stage']
	): Array<LegacyVerificationPass> =>
		row.resolvedAt === null
			? []
			: [{ guildId: String(row.guildId), userId: String(row.userId), stage, passedAt: parseTimestamp(row.resolvedAt) }];

	return [
		...checkpoints.flatMap((row) => toPass(row, { kind: 'Trust' })),
		...stages.flatMap((row) => (row.stageId === null ? [] : toPass(row, { kind: 'Stage', id: String(row.stageId) })))
	];
}
