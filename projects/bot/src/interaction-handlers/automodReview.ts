import { fetchUserReportEnabled, readSettings } from '#lib/database';
import { getAction } from '#lib/moderation/actions';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import { AutomodReviewTimeoutDuration, decodeAutomodReviewId } from '#lib/moderation/automod/review';
import type { AutomodReviewVerb } from '#lib/moderation/automod/review';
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
type ModerationVerb = Exclude<AutomodReviewVerb, 'delete'>;

/**
 * The permission a moderator needs for each item when the server has no moderator roles: Discord does not gate the items
 * of a menu, so without roles the member needs the permission Discord asks for that action: the one of the matching command,
 * except for the timeout, which is `Moderate Members` and not the `Manage Roles` of `/mute`, since that command also mutes with a role.
 */
const VerbPermissions = {
	delete: PermissionFlagsBits.ManageMessages,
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
 * Whether who clicked may delete messages in the channel the log is about.
 *
 * @remarks The permission the handler checked is the one of the channel of the log. With moderator roles configured the
 * roles are the rule, as for `/prune`. Without them the member needs `Manage Messages` where the message is, overwrites
 * included, unless they own the server or manage it.
 */
async function canDeleteIn(interaction: ComponentInteraction, guildId: Snowflake, channelId: Snowflake): Promise<boolean> {
	const { gatewayClient } = container;
	const guild = await gatewayClient.guilds.fetch(guildId);
	if (interaction.user.id === guild.ownerId) {
		return true;
	}

	const settings = await readSettings(guildId);
	const manageGuild = (BigInt(interaction.member?.permissions ?? 0) & PermissionFlagsBits.ManageGuild) === PermissionFlagsBits.ManageGuild;
	if (settings.rolesModerator.length > 0 || manageGuild) {
		return true;
	}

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

	const member = await gatewayClient.members.fetch(guildId, interaction.user.id);
	const effective = await channel.permissionsFor(member);
	return (effective.bitField & PermissionFlagsBits.ManageMessages) === PermissionFlagsBits.ManageMessages;
}

/**
 * Handles the items of the overflow menu under the log of an auto-moderation rule, see `lib/moderation/automod/review.ts`:
 * deleting the message the log is about, and timing out, kicking or banning who sent it.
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
		// The checks and the actions may take longer than Discord waits for an answer, so only who clicked is answered, later:
		const deferred = await component.defer({ flags: MessageFlags.Ephemeral });
		const permitted =
			interaction.member !== undefined &&
			(await hasCommandPermissionLevel(
				{ guildId, member: interaction.member },
				CommandPermissionLevel.Moderator,
				VerbPermissions[action.verb]
			));
		if (!permitted) {
			return deferred.update(renderStatus('error', t('preconditions:moderator', { command: { name: this.name } })));
		}

		const [kind, text] =
			action.verb === 'delete'
				? await this.deleteMessage(component, guildId, action.channelId, action.messageId, t)
				: await this.moderate(component, guildId, action.verb, action.userId, t);
		return deferred.update(renderStatus(kind, text));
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
			if (!(await canDeleteIn(interaction, guildId, channelId))) {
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
			const { entry, directMessageFailure } = await this.applyAction(interaction, guildId, verb, targetId, t);
			const done = t('events/moderation:reviewActionDone', { case: entry.id });
			// The case is made whether or not the member could be told, which the moderator who clicked is told:
			if (directMessageFailure === null) {
				return ['success', done];
			}
			return ['warning', `${done}\n${quoteLines(describeDirectMessageFailure(t, directMessageFailure))}`];
		} catch (error) {
			// The checks and the actions throw the translated reason, or an error that holds its key:
			if (typeof error === 'string') {
				return ['error', error];
			}
			if (isUserError(error)) {
				return [
					'error',
					t(
						error.identifier as TranslationKey,
						typeof error.context === 'object' && error.context !== null ? { ...error.context } : undefined
					)
				];
			}

			this.container.logger.error('[AutoMod] Could not take a moderation action from the review menu of a log:', error);
			return ['error', t('events/moderation:reviewActionFailed')];
		}
	}

	/**
	 * Runs the checks of the moderation commands and applies the action.
	 *
	 * @throws The translated reason the action cannot be taken.
	 */
	private async applyAction(interaction: ComponentInteraction, guildId: Snowflake, verb: ModerationVerb, targetId: Snowflake, t: Translator) {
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
		const reason = (await fetchGuildTranslator(guildId))('events/moderation:reviewReason');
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
