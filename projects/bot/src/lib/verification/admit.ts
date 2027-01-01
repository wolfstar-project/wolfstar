import { resolveOnErrorCodes } from '#common';
import { fetchUserReportEnabled } from '#lib/database';
import { ModerationActions } from '#lib/moderation/actions/index';
import { fetchGuildT } from '#lib/moderation/common';
import { getApplicableStages } from '#lib/verification/flow';
import { cancelVerificationTimeLimit } from '#lib/verification/jobs';
import {
	describeVerificationError,
	describeVerificationMissingPermissions,
	sendVerificationLog,
	VerificationEventsRoot
} from '#lib/verification/log';
import { fetchCurrentVerificationRow, fetchVerificationGuildMember } from '#lib/verification/members';
import { getMissingVerificationPermissions, getVerificationRoleProblem, getVerificationTargetProblem } from '#lib/verification/permissions';
import { verificationErr, verificationOk } from '#lib/verification/result';
import type { VerificationResult } from '#lib/verification/result';
import { captureRefusal, findAdmissionRoleProblem, giveAdmissionRoles } from '#lib/verification/roles';
import { fetchGuildVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import type { GuildVerificationConfig } from '#lib/verification/store';
import { getModeration } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import type { Guild, GuildMember } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import { createVerificationMember, updateWaitingVerificationMember } from 'wolfstar-database';
import type { VerificationMember, VerificationStage } from 'wolfstar-database';

const Root = VerificationEventsRoot;

/**
 * What the dashboard saw of a member when a moderator asked something about them. A request is about the stay of the
 * member it was made in, and the row it was made on.
 */
export interface VerificationRequestOrigin {
	/** The row of the queue, `null` when the moderator named a member who was not in it. */
	readonly memberRowId: string | null;
	/** When it was made, in milliseconds. */
	readonly requestedAt: number;
}

interface Subject {
	readonly guild: Guild;
	readonly t: TFunction<AnyNamespace>;
	readonly config: GuildVerificationConfig;
	readonly member: GuildMember;
	/** The row of their current stay, whatever became of them. */
	readonly row: VerificationMember | null;
}

/**
 * Reads the member a moderator acts on, or why they cannot be acted on. Call it under the lock of the member.
 */
async function readSubject(guildId: Snowflake, userId: Snowflake, origin: VerificationRequestOrigin | null): Promise<VerificationResult<Subject>> {
	const guild = await container.gatewayClient.guilds.resolve(guildId);
	if (guild === null) {
		return verificationErr('UnknownGuild', 'The bot is not in the guild.');
	}

	const member = await fetchVerificationGuildMember(guildId, userId);
	if (member === null) {
		return verificationErr('NotMember', 'The member is not in the guild.');
	}

	// A member who left and joined again since is another stay, which the moderator did not see:
	if (origin !== null && member.joinedTimestamp !== null && member.joinedTimestamp > origin.requestedAt) {
		return verificationErr('NotMember', 'The member left and joined again since the request.');
	}

	const row = await fetchCurrentVerificationRow(member, userId);
	if (origin !== null && origin.memberRowId !== null && origin.memberRowId !== row?.id) {
		return verificationErr('Stale', 'The member is not where the request found them anymore.');
	}

	const [t, config] = await Promise.all([fetchGuildT(guild), fetchGuildVerificationConfig(guildId)]);
	return verificationOk({ guild, t, config, member, row });
}

/**
 * The stages a member still had to pass when a moderator lets them in.
 */
function getStagesLeft({ config, member, row }: Subject): Array<VerificationStage> {
	if (row?.status === 'Verified') {
		return [];
	}

	const flagged = row !== null && row.flag !== null;
	if (member.user?.bot && !flagged) {
		return [];
	}
	return getApplicableStages(config.stages, flagged).filter((stage) => !row?.passedStages.includes(stage.id));
}

/**
 * Takes the roles that are not there anymore out of the stages, so a deleted role keeps nobody from being let in.
 */
function forgetGoneRoles(guildId: Snowflake, stages: ReadonlyArray<VerificationStage>): Promise<Array<VerificationStage>> {
	return Promise.all(
		stages.map(async (stage) => {
			const gone = stage.roleId !== null && (await getVerificationRoleProblem(guildId, stage.roleId)) === 'unknown';
			return gone ? { ...stage, roleId: null } : stage;
		})
	);
}

/**
 * What letting a member in did.
 */
export interface VerificationLetIn {
	/** Whether anything changed: a member who was in already, with every role, is only told so. */
	readonly changed: boolean;
}

/**
 * Lets a member in by hand: they get the roles of the stages they had left, and their row is verified in the name of the
 * moderator. A member a rule flagged, or who has no row, also gets the verified role for the pending one.
 *
 * @remarks It lets in any member, the ones who never waited included, and works while the module is off. The roles go
 * first: when Discord refuses one the member still waits, and it can be asked again.
 *
 * @param guildId - The guild.
 * @param userId - The member.
 * @param moderatorId - Who lets them in.
 * @param origin - What the dashboard saw of the member, `null` for a command, which acts on them as they are now.
 */
export function letInVerificationMember(
	guildId: Snowflake,
	userId: Snowflake,
	moderatorId: Snowflake,
	origin: VerificationRequestOrigin | null = null
): Promise<VerificationResult<VerificationLetIn>> {
	return withVerificationMemberLock(guildId, userId, async () => {
		const subject = await readSubject(guildId, userId, origin);
		if (!subject.ok) {
			return subject;
		}

		const { guild, t, config, member, row } = subject.value;
		const { settings } = config;
		const stages = await forgetGoneRoles(guildId, getStagesLeft(subject.value));
		const admits = row === null || row.flag !== null;
		const problem = await findAdmissionRoleProblem(t, guildId, settings, [
			...(admits ? [settings.verificationPendingRole, settings.verificationVerifiedRole] : []),
			...stages.map((stage) => stage.roleId)
		]);
		if (problem !== null) {
			return verificationErr('RoleNotManageable', problem);
		}

		const given = await giveStageRoles(t, member, stages);
		if (!given.ok) {
			return given;
		}

		const admitted = admits ? await giveAdmissionRoles(t, member, settings) : verificationOk(false);
		if (!admitted.ok) {
			return admitted;
		}

		const changedRoles = given.value || admitted.value;
		const verified = { status: 'Verified', resolution: 'Moderator', moderatorId } as const;
		const passedStages = [...(row?.passedStages ?? []), ...stages.map((stage) => stage.id)];
		if (row?.status === 'Waiting') {
			if (!(await updateWaitingVerificationMember(container.prisma, row, { state: verified, passedStages }))) {
				return verificationErr('Stale', 'The member does not wait anymore.');
			}
			await cancelVerificationTimeLimit(row);
		} else if (changedRoles || stages.length > 0) {
			// Without a row the button would start the stages they were just let past:
			await createVerificationMember(container.prisma, {
				guildId,
				userId,
				flag: row?.flag ?? null,
				state: verified,
				passedStages,
				trust: row?.trust ?? null,
				linkedAccounts: row?.linkedAccounts ?? 0
			});
		} else {
			return verificationOk({ changed: false });
		}

		const user = member.user ?? (await member.fetchUser());
		sendVerificationLog(guild, settings.verificationLogChannel, user.toJSON(), { kind: 'VerifiedByModerator', moderatorId });
		return verificationOk({ changed: true });
	});
}

/**
 * Gives a member the roles of some stages, the ones they do not have.
 *
 * @returns Whether a role was given, or why Discord refused one: the roles given before it stay.
 */
async function giveStageRoles(
	t: TFunction<AnyNamespace>,
	member: GuildMember,
	stages: ReadonlyArray<VerificationStage>
): Promise<VerificationResult<boolean>> {
	const held = new Set(member.roles.ids);
	let given = false;
	for (const { roleId, name } of stages) {
		if (roleId === null || held.has(roleId)) {
			continue;
		}

		const refused = await captureRefusal(member.roles.add(roleId, t(`${Root}:reasonPassed`, { stage: name })));
		if (refused !== null) {
			return verificationErr('Refused', describeVerificationError(t, 'Roles', refused.error));
		}
		held.add(roleId);
		given = true;
	}
	return verificationOk(given);
}

/**
 * Kicks a member as a moderator of the dashboard asked, as a case in their name, and resolves the row of the member who
 * waits.
 *
 * @remarks The website decides who may ask (the users who can manage the guild); the bot then applies the checks of
 * the moderation commands to the target: not the moderator themselves, the owner nor the bot, and below the highest
 * role of the moderator and of the bot.
 *
 * @param guildId - The guild.
 * @param userId - The member.
 * @param moderatorId - The user of the dashboard who asked.
 * @param reason - The reason of the case.
 * @param origin - What the dashboard saw of the member.
 */
export function kickVerificationMember(
	guildId: Snowflake,
	userId: Snowflake,
	moderatorId: Snowflake,
	reason: string | null,
	origin: VerificationRequestOrigin
): Promise<VerificationResult<{ readonly caseId: number }>> {
	return withVerificationMemberLock(guildId, userId, async () => {
		const subject = await readSubject(guildId, userId, origin);
		if (!subject.ok) {
			return subject;
		}

		const { guild, t, config, member, row } = subject.value;
		const missing = await getMissingVerificationPermissions(guildId, ['kick']);
		if (missing.length > 0) {
			return verificationErr('MissingPermissions', describeVerificationMissingPermissions(t, 'Kick', missing));
		}

		// The dashboard checked that the user may manage the guild; the target is checked here, as `/kick` does:
		const problem = await getVerificationTargetProblem(t, guild, userId, moderatorId);
		if (problem !== null) {
			return verificationErr('NotAllowed', problem);
		}

		const user = member.user ?? (await member.fetchUser());
		const moderator = await resolveOnErrorCodes(container.gatewayClient.users.fetch(moderatorId), RESTJSONErrorCodes.UnknownUser);
		let caseId: number;
		// The lock holds the logs of the guild back until the case is made, so the kick is not tracked as a second one:
		const unlock = (await getModeration(guild)).createLock();
		try {
			const sendDirectMessage = await fetchUserReportEnabled(userId);
			const entry = await ModerationActions.kick.apply(guild, { user, reason, moderator: moderatorId }, { sendDirectMessage, moderator });
			caseId = entry.id;
		} catch (error) {
			return verificationErr('Refused', describeVerificationError(t, 'Kick', error));
		} finally {
			unlock();
		}

		if (row?.status === 'Waiting') {
			await updateWaitingVerificationMember(container.prisma, row, {
				state: { status: 'Kicked', resolution: 'Moderator', moderatorId, caseId }
			});
			await cancelVerificationTimeLimit(row);
		}
		sendVerificationLog(guild, config.settings.verificationLogChannel, user.toJSON(), { kind: 'KickedByModerator', moderatorId, caseId });
		return verificationOk({ caseId });
	});
}
