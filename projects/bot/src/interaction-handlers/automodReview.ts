import { fetchUserReportEnabled, readSettings } from '#lib/database';
import { getAction } from '#lib/moderation/actions';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import {
	AutomodReviewSpamWindow,
	AutomodReviewTimeoutDuration,
	decodeAutomodReviewId,
	dismissAutomodReviewLog
} from '#lib/moderation/automod/review';
import type { AutomodReviewVerb } from '#lib/moderation/automod/review';
import { deleteMemberMessagesSince } from '#lib/moderation/cleanup/members';
import { checkTargetCanBeModerated } from '#lib/moderation/common/checks';
import { describeDirectMessageFailure, quoteLines } from '#lib/moderation/common/wording';
import { deleteMarkedMessage } from '#lib/moderation/logs/ownDeletes';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { createTranslator } from '#lib/structures/commands/utils';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { resolveOnErrorCodes } from '#common';
import { getModeration } from '#utils/functions';
import { TypeVariation } from '#utils/moderationConstants';
import { renderStatus } from '#utils/status';
import type { StatusKind } from '#utils/status';
import { userMention } from '@discordjs/formatters';
import { ApplyOptions } from '@wolfstar/decorators';
import { InteractionHandler, container, isUserError } from '@wolfstar/http-framework';
import type { MessageComponentMenuActionItemInteraction } from '@wolfstar/http-framework';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { isThreadChannel } from '@wolfstar/http-framework-utilities/gateway';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';

type ComponentInteraction = MessageComponentMenuActionItemInteraction;
type ModerationVerb = Exclude<AutomodReviewVerb, 'delete' | 'spam' | 'dismiss'>;

/**
 * The reasons of the cases the items make: the actions of the member group, and the timeout of the `spam` item.
 */
type ReasonKey = 'events/moderation:reviewReason' | 'events/moderation:reviewSpamReason';

/**
 * The permission a moderator needs for each item when the server has no moderator roles: Discord does not gate the items
 * of a menu, so without roles the member needs the permission Discord asks for that action: the one of the matching command,
 * except for the timeout, which is `Moderate Members` and not the `Manage Roles` of `/mute`, since that command also mutes with a role.
 */
const VerbPermissions = {
	delete: PermissionFlagsBits.ManageMessages,
	// The item deletes their messages and times them out, so it asks for both:
	spam: PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ModerateMembers,
	// Closing a log acts on nobody, so it asks for what reviewing the message does:
	dismiss: PermissionFlagsBits.ManageMessages,
	timeout: PermissionFlagsBits.ModerateMembers,
	kick: PermissionFlagsBits.KickMembers,
	ban: PermissionFlagsBits.BanMembers
} as const satisfies Record<AutomodReviewVerb, bigint>;

const ModerationTypes = {
	timeout: TypeVariation.Timeout,
	kick: TypeVariation.Kick,
	ban: TypeVariation.Ban
} as const satisfies Record<ModerationVerb, TypeVariation>;

async function assertCanBeActedOn(t: Translator, member: GuildMember, verb: ModerationVerb): Promise<void> {
	if (verb === 'timeout' && !(await member.moderatable)) {
		throw t('commands/moderation:timeoutNotModeratable');
	}
	if (verb === 'kick' && !(await member.kickable)) {
		throw t('commands/moderation:kickNotKickable');
	}
	if (verb === 'ban' && !(await member.bannable)) {
		throw t('commands/moderation:banNotBannable');
	}
}

/**
 * Where who clicked may delete messages.
 *
 * @remarks With moderator roles configured the roles are the rule, as for `/prune`, and so is owning or managing the
 * server. Without them the member needs `Manage Messages` in the channel, overwrites included.
 * @returns Whether they may delete in a channel.
 */
async function resolveDeleteAccess(interaction: ComponentInteraction, guildId: Snowflake): Promise<(channelId: Snowflake) => Promise<boolean>> {
	const { gatewayClient } = container;
	const guild = await gatewayClient.guilds.fetch(guildId);
	if (interaction.user.id === guild.ownerId) {
		return async () => true;
	}

	const settings = await readSettings(guildId);
	const manageGuild = (BigInt(interaction.member?.permissions ?? 0) & PermissionFlagsBits.ManageGuild) === PermissionFlagsBits.ManageGuild;
	if (settings.rolesModerator.length > 0 || manageGuild) {
		return async () => true;
	}

	const member = await gatewayClient.members.fetch(guildId, interaction.user.id);
	return async (channelId) => {
		// A channel that is gone is for Discord to answer:
		const fetched = await resolveOnErrorCodes(gatewayClient.channels.fetch(channelId), RESTJSONErrorCodes.UnknownChannel);
		if (fetched === null || fetched === undefined) {
			return true;
		}

		// The permissions of a thread are the ones of the channel it is in, and a channel that cannot be read is not allowed:
		const channel = isThreadChannel(fetched) ? await gatewayClient.channels.fetch(fetched.parentId ?? '').catch(() => null) : fetched;
		if (channel === null || !('permissionsFor' in channel) || channel.guildId !== guildId) {
			return false;
		}

		const effective = await channel.permissionsFor(member);
		return (effective.bitField & PermissionFlagsBits.ManageMessages) === PermissionFlagsBits.ManageMessages;
	};
}

/**
 * Handles the items of the overflow menu under the log of an auto-moderation rule, see `lib/moderation/automod/review.ts`:
 * deleting the message the log is about, marking who sent it as a spammer, closing the log, and timing out, kicking or
 * banning who sent it.
 *
 * @remarks The member needs the moderator level every time, and the actions go through the same checks and the same
 * `ModerationAction` as the moderation commands, so they are logged as cases. The answer is only seen by who clicked.
 */
@ApplyOptions<InteractionHandler.Options>({ preconditions: ['commandsEnabled'] })
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const { guildId } = interaction;
		const action = decodeAutomodReviewId(content);
		if (action === null || guildId === undefined || !interaction.isMenuActionItem()) {
			return interaction.reply(renderStatus('error', getDefaultExpiredReply()));
		}

		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const component: ComponentInteraction = interaction;
		// Closing the log edits the log itself, where every other item answers only who clicked:
		if (action.verb === 'dismiss') {
			return this.dismiss(component, guildId, t);
		}

		// The checks and the actions may take longer than Discord waits for an answer, so only who clicked is answered, later:
		const deferred = await component.defer({ flags: MessageFlags.Ephemeral });
		if (!(await this.isPermitted(component, guildId, action.verb))) {
			return deferred.update(renderStatus('error', t('preconditions:moderator', { command: { name: this.name } })));
		}

		const [kind, text] =
			action.verb === 'delete'
				? await this.deleteMessage(component, guildId, action.channelId, action.messageId, t)
				: action.verb === 'spam'
					? await this.markAsSpam(component, guildId, action.channelId, action.userId, t)
					: await this.moderate(component, guildId, action.verb, action.userId, t);
		return deferred.update(renderStatus(kind, text));
	}

	/**
	 * Whether who clicked has the moderator level, or the permission of the item when the server has no moderator roles.
	 */
	private async isPermitted(interaction: ComponentInteraction, guildId: Snowflake, verb: AutomodReviewVerb): Promise<boolean> {
		return (
			interaction.member !== undefined &&
			hasCommandPermissionLevel({ guildId, member: interaction.member }, CommandPermissionLevel.Moderator, VerbPermissions[verb])
		);
	}

	/**
	 * Closes the log: the message it is about stays, the menu goes, and a line under the log says who closed it.
	 */
	private async dismiss(interaction: ComponentInteraction, guildId: Snowflake, t: Translator) {
		const deferred = await interaction.deferUpdate();
		if (!(await this.isPermitted(interaction, guildId, 'dismiss'))) {
			return interaction.followup(renderStatus('error', t('preconditions:moderator', { command: { name: this.name } })));
		}

		const guildT = await fetchGuildTranslator(guildId);
		const note = guildT('events/moderation:reviewDismissed', { moderator: userMention(interaction.user.id) });
		const components = dismissAutomodReviewLog(interaction.message.components ?? [], note);
		// Another moderator closed it first, and their line stays:
		if (components === null) {
			return interaction.followup(renderStatus('info', t('events/moderation:reviewAlreadyDismissed')));
		}
		return deferred.update({ components, flags: MessageFlags.IsComponentsV2, allowed_mentions: { parse: [] } });
	}

	/**
	 * Deletes the message the log is about.
	 */
	private async deleteMessage(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		channelId: Snowflake,
		messageId: Snowflake,
		t: Translator
	): Promise<[StatusKind, string]> {
		try {
			const canDeleteIn = await resolveDeleteAccess(interaction, guildId);
			if (!(await canDeleteIn(channelId))) {
				return ['error', t('events/moderation:reviewDeleteNotAllowed')];
			}

			// A message that is already gone is what the moderator wanted:
			await resolveOnErrorCodes(
				deleteMarkedMessage(channelId, messageId, { kind: 'automodReview', moderatorId: interaction.user.id }),
				RESTJSONErrorCodes.UnknownMessage,
				RESTJSONErrorCodes.UnknownChannel
			);
		} catch (error) {
			this.container.logger.error('[AutoMod] Could not delete a message from the review menu of a log:', error);
			return ['error', t('events/moderation:reviewDeleteFailed')];
		}

		return ['success', t('events/moderation:reviewDeleteDone')];
	}

	/**
	 * Deletes what who sent the message wrote in the last hour, in every channel the bot reads and who clicked may delete
	 * in, and times them out. The timeout comes first, so they stop writing while their messages go; the messages go even
	 * when it cannot be taken (the member is already timed out, or cannot be), but never for a member the moderation
	 * commands refuse to act on.
	 */
	private async markAsSpam(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		channelId: Snowflake,
		targetId: Snowflake,
		t: Translator
	): Promise<[StatusKind, string]> {
		let canDeleteIn: (channelId: Snowflake) => Promise<boolean>;
		try {
			canDeleteIn = await resolveDeleteAccess(interaction, guildId);
			if (!(await canDeleteIn(channelId))) {
				return ['error', t('events/moderation:reviewDeleteNotAllowed')];
			}
		} catch (error) {
			this.container.logger.error('[AutoMod] Could not read the channel of a log marked as spam:', error);
			return ['error', t('events/moderation:reviewDeleteFailed')];
		}

		// The owner, the bot, who clicked and a member ranked at or above either keep their messages, as the commands refuse them:
		try {
			const guild = await this.container.gatewayClient.guilds.fetch(guildId);
			await checkTargetCanBeModerated({ t, guild, targetId, moderatorId: interaction.user.id, requiredMember: false });
		} catch (error) {
			return ['error', this.describeActionError(error, t)];
		}

		const timeout = await this.applyAction(interaction, guildId, 'timeout', targetId, t, 'events/moderation:reviewSpamReason').then(
			({ entry }) => ({ caseId: entry.id, error: null }),
			(error: unknown) => ({ caseId: null, error: this.describeActionError(error, t) })
		);

		let count: number;
		try {
			const guild = await this.container.gatewayClient.guilds.fetch(guildId);
			const deleter = { userId: interaction.user.id, source: { kind: 'automodReview', moderatorId: interaction.user.id } } as const;
			count = await deleteMemberMessagesSince(guild, targetId, Date.now() - AutomodReviewSpamWindow, deleter, '[AutoMod]', canDeleteIn);
		} catch (error) {
			this.container.logger.error('[AutoMod] Could not delete the messages of a member marked as spam:', error);
			return ['error', t('events/moderation:reviewSpamDeleteFailed')];
		}

		if (timeout.caseId !== null) {
			return ['success', t('events/moderation:reviewSpamDone', { count, case: timeout.caseId })];
		}
		return ['warning', t('events/moderation:reviewSpamNoTimeout', { count, reason: timeout.error })];
	}

	/**
	 * Times out, kicks or bans who sent the message, running the checks of the moderation commands first.
	 */
	private async moderate(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		verb: ModerationVerb,
		targetId: Snowflake,
		t: Translator
	): Promise<[StatusKind, string]> {
		try {
			const { entry, directMessageFailure } = await this.applyAction(interaction, guildId, verb, targetId, t, 'events/moderation:reviewReason');
			const done = t('events/moderation:reviewActionDone', { case: entry.id });
			// The case is made whether or not the member could be told, which the moderator who clicked is told:
			if (directMessageFailure === null) {
				return ['success', done];
			}
			return ['warning', `${done}\n${quoteLines(describeDirectMessageFailure(t, directMessageFailure))}`];
		} catch (error) {
			return ['error', this.describeActionError(error, t)];
		}
	}

	/**
	 * Why an action could not be taken: the checks and the actions throw the translated reason, or an error that holds its
	 * key. Anything else is logged and told as a failure.
	 */
	private describeActionError(error: unknown, t: Translator): string {
		if (typeof error === 'string') {
			return error;
		}
		if (isUserError(error)) {
			return t(
				error.identifier as TranslationKey,
				typeof error.context === 'object' && error.context !== null ? { ...error.context } : undefined
			);
		}

		this.container.logger.error('[AutoMod] Could not take a moderation action from the review menu of a log:', error);
		return t('events/moderation:reviewActionFailed');
	}

	/**
	 * Runs the checks of the moderation commands and applies the action.
	 *
	 * @throws The translated reason the action cannot be taken.
	 */
	private async applyAction(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		verb: ModerationVerb,
		targetId: Snowflake,
		t: Translator,
		reasonKey: ReasonKey
	) {
		const { gatewayClient } = container;
		const moderationAction = getAction(ModerationTypes[verb]);

		const guild = await gatewayClient.guilds.fetch(guildId);
		const member = await checkTargetCanBeModerated({ t, guild, targetId, moderatorId: interaction.user.id, requiredMember: verb !== 'ban' });
		// The commands refuse here too, and the member is told about the action before it is taken, so it must be possible:
		if (member) {
			await assertCanBeActedOn(t, member, verb);
		}
		if (await moderationAction.isActive(guild, targetId, undefined as never)) {
			throw t('moderation:actionIsActive');
		}

		const [target, moderator] = await Promise.all([gatewayClient.users.fetch(targetId), gatewayClient.users.fetch(interaction.user.id)]);
		const settings = await readSettings(guildId);
		const data: ModerationAction.Data = {
			moderator: settings.messagesModeratorNameDisplay ? moderator : null,
			sendDirectMessage: settings.messagesModerationDm && (await fetchUserReportEnabled(target.id))
		};
		const reason = (await fetchGuildTranslator(guildId))(reasonKey);
		const duration = verb === 'timeout' ? AutomodReviewTimeoutDuration : null;
		// The commands hold the moderation lock while a kick or a ban removes the member, so the log of the removal is not
		// sent as well as the case:
		const needsLock =
			(verb === 'kick' && settings.logsMemberRemove) || (verb === 'ban' && (settings.moderationTrackBans || settings.logsMemberRemove));
		const unlock = needsLock ? (await getModeration(guild)).createLock() : null;
		let entry;
		try {
			entry = await moderationAction.apply(guild, { user: target, moderator, reason, duration }, data);
		} finally {
			unlock?.();
		}
		return { entry, directMessageFailure: data.directMessageFailure ?? null };
	}
}
