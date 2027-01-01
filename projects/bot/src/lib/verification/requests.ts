import { kickVerificationMember, letInVerificationMember } from '#lib/verification/admit';
import type { VerificationRequestOrigin } from '#lib/verification/admit';
import { canStartStage, getCurrentStage, getVerificationFailureReason, isOfCurrentStay } from '#lib/verification/flow';
import type { VerificationMeasure } from '#lib/verification/log';
import {
	failVerificationStageLocked,
	fetchVerificationGuildMember,
	hasCompletedNativeOnboarding,
	passVerificationStageLocked
} from '#lib/verification/members';
import { postVerificationMessage } from '#lib/verification/message';
import { verificationErr, verificationOk } from '#lib/verification/result';
import type { VerificationFailure, VerificationResult } from '#lib/verification/result';
import { fetchGuildVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import { leaseRequest } from '#utils/requestQueue';
import { cutText } from '@sapphire/utilities';
import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import {
	completeVerificationRequest,
	fetchPendingVerificationRequestIds,
	fetchUnprocessedVerificationRequest,
	fetchVerificationMember,
	MaximumVerificationReasonLength,
	VerificationTrustLimits
} from 'wolfstar-database';
import type { VerificationRequestRecord } from 'wolfstar-database';

/**
 * A request of the website, read from its row and checked: each kind has what it needs, and nothing else is trusted.
 */
export type VerificationRequest =
	| {
			readonly kind: 'Pass';
			readonly guildId: Snowflake;
			readonly userId: Snowflake;
			readonly rowId: string;
			readonly stageId: string;
			/** What the page measured, which makes it a `Trust` stage; `null` for a `Captcha` one. */
			readonly measure: VerificationMeasure | null;
	  }
	| {
			readonly kind: 'Verify';
			readonly guildId: Snowflake;
			readonly userId: Snowflake;
			readonly moderatorId: Snowflake;
			readonly origin: VerificationRequestOrigin;
	  }
	| {
			readonly kind: 'Kick';
			readonly guildId: Snowflake;
			readonly userId: Snowflake;
			readonly moderatorId: Snowflake;
			readonly reason: string | null;
			readonly origin: VerificationRequestOrigin;
	  }
	| { readonly kind: 'PostMessage'; readonly guildId: Snowflake; readonly channelId: Snowflake | null };

function isCount(value: number | null): value is number {
	return value !== null && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Reads a request of the website: `Trust` and `Captcha` need the member, their row and its stage, `Trust` also what the
 * page measured, `Verify` and `Kick` the member and the moderator, and `PostMessage` a channel when the guild has no
 * message yet.
 *
 * @param record - The request as it is stored.
 */
export function parseVerificationRequest(record: VerificationRequestRecord): VerificationResult<VerificationRequest> {
	const { guildId, userId, moderatorId, memberRowId, stageId } = record;
	switch (record.kind) {
		case 'Trust':
		case 'Captcha': {
			if (userId === null || memberRowId === null || stageId === null) {
				return verificationErr('InvalidRequest', 'A pass needs the member, their row and its stage.');
			}

			const pass = { kind: 'Pass', guildId, userId, rowId: memberRowId, stageId } as const;
			if (record.kind === 'Captcha') {
				return verificationOk({ ...pass, measure: null });
			}

			const { trust, linkedAccounts } = record;
			const { minimum, maximum } = VerificationTrustLimits;
			if (!isCount(trust) || trust < minimum || trust > maximum) {
				return verificationErr('InvalidRequest', `A pass needs a trust from ${minimum} to ${maximum}.`);
			}
			if (linkedAccounts !== null && !isCount(linkedAccounts)) {
				return verificationErr('InvalidRequest', 'The linked accounts are a count.');
			}
			return verificationOk({ ...pass, measure: { trust, linkedAccounts: linkedAccounts ?? 0 } });
		}
		case 'Verify':
		case 'Kick': {
			if (userId === null) {
				return verificationErr('InvalidRequest', `A ${record.kind.toLowerCase()} needs the member.`);
			}
			if (moderatorId === null) {
				return verificationErr('InvalidRequest', `A ${record.kind.toLowerCase()} needs the moderator.`);
			}

			const subject = { guildId, userId, moderatorId, origin: { memberRowId, requestedAt: record.createdAt } };
			if (record.kind === 'Verify') {
				return verificationOk({ kind: 'Verify', ...subject });
			}

			const reason = record.reason?.trim() || null;
			return verificationOk({
				kind: 'Kick',
				...subject,
				reason: reason === null ? null : cutText(reason, MaximumVerificationReasonLength)
			});
		}
		case 'PostMessage':
			return verificationOk({ kind: 'PostMessage', guildId, channelId: record.channelId });
	}
}

/**
 * Passes a member on a stage the website serves, as the button does for the others: the row the website read must still
 * wait, of the member's current stay, on that stage, in time.
 *
 * @remarks It works while the module is off, as letting a member in by hand does; their time does not run out then.
 */
function passFromWebsite(request: Extract<VerificationRequest, { kind: 'Pass' }>): Promise<VerificationResult<unknown>> {
	const { guildId, userId, rowId, stageId, measure } = request;
	return withVerificationMemberLock(guildId, userId, async () => {
		const guild = await container.gatewayClient.guilds.resolve(guildId);
		if (guild === null) {
			return verificationErr('UnknownGuild', 'The bot is not in the guild.');
		}

		const member = await fetchVerificationGuildMember(guildId, userId);
		if (member === null) {
			return verificationErr('NotMember', 'The member is not in the guild.');
		}

		const stale = verificationErr('Stale', 'The member does not wait on this stage anymore.');
		const row = await fetchVerificationMember(container.prisma.orm, rowId);
		if (row === null || row.guildId !== guildId || row.userId !== userId || row.status !== 'Waiting' || row.stageId !== stageId) {
			return stale;
		}
		// A row written before the member's current join is of a stay that ended, whose leave the bot may have missed:
		if (!isOfCurrentStay(row, member.joinedTimestamp)) {
			return stale;
		}

		const config = await fetchGuildVerificationConfig(guildId);
		const stage = getCurrentStage(config.stages, row);
		if (stage === null || stage.id !== stageId || stage.challenge !== (measure === null ? 'Captcha' : 'Trust')) {
			return stale;
		}
		if (!canStartStage(stage, hasCompletedNativeOnboarding(member))) {
			return stale;
		}

		const failure = config.settings.verificationEnabled ? getVerificationFailureReason(stage, row, Date.now()) : null;
		if (failure !== null) {
			await failVerificationStageLocked(guild, config, stage, row, failure);
			return verificationErr('Expired', 'The time of this stage ran out.');
		}

		const result = await passVerificationStageLocked(member, config, stage, row, measure);
		switch (result.kind) {
			case 'Passed':
				return verificationOk(null);
			case 'RoleRefused':
				return verificationErr('Refused', result.error);
			case 'Stale':
				return stale;
		}
	});
}

/**
 * Does what a request asks.
 */
function runVerificationRequest(request: VerificationRequest): Promise<VerificationResult<unknown>> {
	switch (request.kind) {
		case 'Pass':
			return passFromWebsite(request);
		case 'Verify':
			return letInVerificationMember(request.guildId, request.userId, request.moderatorId, request.origin);
		case 'Kick':
			return kickVerificationMember(request.guildId, request.userId, request.moderatorId, request.reason, request.origin);
		case 'PostMessage':
			return postVerificationMessage(request.guildId, request.channelId);
	}
}

/**
 * The text the `error` column of a request holds, which the website shows: `<code>: <detail>`.
 */
function formatVerificationFailure(failure: VerificationFailure): string {
	return `${failure.code}: ${failure.detail}`;
}

/**
 * What became of a request this process was given.
 */
export type VerificationRequestOutcome = 'Claimed' | 'Done' | 'Failed';

/**
 * Handles a request of the website once, whatever brought it (its notification, a sweep, another process): it is
 * leased, read again while it is not done, done, and then marked done with why it could not be, in one write.
 *
 * @remarks A request that was taken by a process that stopped before marking it is done again by a sweep: what it asks
 * is safe to do twice, since a member is passed only while their row still waits on that stage, and the others act on
 * the stay the request was made in.
 *
 * @param requestId - The ID of the request.
 * @returns `Claimed` when another handler has it, or had it done.
 */
export async function handleVerificationRequest(requestId: string): Promise<VerificationRequestOutcome> {
	const release = await leaseRequest(`wolfstar:verification:request:${requestId}`, '[Verification]');
	if (release === null) {
		return 'Claimed';
	}

	try {
		const record = await fetchUnprocessedVerificationRequest(container.prisma.orm, requestId);
		if (record === null) {
			return 'Claimed';
		}

		let result: VerificationResult<unknown>;
		try {
			const parsed = parseVerificationRequest(record);
			result = parsed.ok ? await runVerificationRequest(parsed.value) : parsed;
		} catch (error) {
			container.logger.error(`[Verification] Could not handle the request ${requestId}:`, error);
			result = verificationErr('Failed', 'Something went wrong, it was logged.');
		}

		const failure = result.ok ? null : formatVerificationFailure(result.error);
		container.logger.debug(
			`[Verification] The request ${requestId} (${record.kind}) of ${record.guildId}: ${result.ok ? 'done' : result.error.code}`
		);
		await completeVerificationRequest(container.prisma, requestId, failure);
		return result.ok ? 'Done' : 'Failed';
	} finally {
		await release();
	}
}

/**
 * How old a request nobody claimed is before a sweep takes it, in milliseconds: a newer one is left to its notification.
 */
const VerificationSweepDelay = 5000;

/**
 * How many requests a sweep takes at most.
 */
const SweepLimit = 50;

/**
 * Reads the requests a sweep takes: the ones nobody claimed for {@linkcode VerificationSweepDelay}, whose notification
 * was lost or came while the bot was not listening.
 */
export function fetchVerificationRequestsToSweep(now = Date.now()): Promise<Array<string>> {
	return fetchPendingVerificationRequestIds(container.prisma.orm, now - VerificationSweepDelay, SweepLimit);
}
