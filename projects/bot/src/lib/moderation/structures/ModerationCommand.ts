import { fetchUserReportEnabled, readSettings } from '#lib/database';
import { formatModerationResponse, getModerationResponseKey, type ModerationResponses } from '#lib/moderation/responses';
import { getAction, type ActionByType, type GetContextType } from '#lib/moderation/actions';
import { checkTargetCanBeModerated } from '#lib/moderation/common/checks';
import { replyModerationReasonAutocomplete, resolveModerationReason } from '#lib/moderation/reasons';
import { findRecentCase, renderRecentCasePrompt, savePendingRecentCaseCommand } from '#lib/moderation/structures/RecentCasePrompt';
import { getModeration } from '#utils/functions';
import { archiveMemberMessages, linkMessageHistory } from '#lib/moderation/histories';
import { renderStatus, type StatusMessage } from '#utils/status';
import { addCaseDetails, MaximumCaseStaffNoteLength } from '#lib/moderation/caseEdits';
import type { DirectMessageFailure } from '#lib/moderation/common/directMessage';
import { getCaseTypeEmojiKey, getModerationDoneSentence, quoteLines } from '#lib/moderation/common/wording';
import { Emojis } from '#utils/emojis';
import { deleteForwardedCaseMessage, forwardCaseMessage } from '#lib/moderation/common/util';
import type { ModerationAction } from '#lib/moderation/actions/base/ModerationAction';
import type { ModerationManager } from '#lib/moderation/managers/ModerationManager';
import { ModerationCommandPrompt, type RoleSetupMessage } from '#lib/moderation/structures/RoleSetupPrompt';
import { CommandPermissionLevel, getCommandPermissionDenial } from '#lib/structures/commands/permissions';
import { createTranslator, type GuildChatInputInteraction, type TranslationKey as Key, type Translator } from '#lib/structures/commands/utils';
import { TypeVariation } from '#utils/moderationConstants';
import { userMention } from '@discordjs/formatters';
import { isNullishOrZero } from '@sapphire/utilities';
import { resolveTimeSpan } from '#utils/resolvers';
import type { SlashCommandBuilder, SlashCommandOptionsOnlyBuilder, SlashCommandSubcommandBuilder } from '@discordjs/builders';
import type { Awaitable } from '@sapphire/utilities';
import { Command, UserError, container, type TransformedArguments } from '@wolfstar/http-framework';
import type { Guild, GuildMember, User } from '@wolfstar/plugin-gateway';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import {
	ApplicationIntegrationType,
	InteractionContextType,
	MessageFlags,
	PermissionFlagsBits,
	type Permissions,
	type APIAttachment,
	type Snowflake
} from 'discord-api-types/v10';

/**
 * A moderation command, which applies (or, for the `isUndoAction` ones, reverts) one of the
 * {@link ModerationActions | moderation actions} to a single user.
 *
 * A subclass is a registered slash command, so it declares its options with {@linkcode applyModerationBuilder} and its
 * piece options with `@ApplyOptions`, which goes **above** `@RegisterCommand`:
 *
 * @example
 * ```typescript
 * \@ApplyOptions<ModerationCommand.Options<TypeVariation.Kick>>({ type: TypeVariation.Kick, requiredMember: true })
 * \@RegisterCommand((builder) =>
 * 	applyModerationBuilder(builder, {
 * 		root: 'commands/moderation:kick',
 * 		type: TypeVariation.Kick,
 * 		permissions: PermissionFlagsBits.KickMembers
 * 	})
 * )
 * export class UserCommand extends ModerationCommand<TypeVariation.Kick, null> {
 * 	protected override async checkTargetCanBeModerated(interaction: ModerationCommand.Interaction, context: ModerationCommand.HandlerParameters<null>) {
 * 		const member = await super.checkTargetCanBeModerated(interaction, context);
 * 		if (!(await member?.kickable)) throw context.t('commands/moderation:kickNotKickable');
 * 		return member;
 * 	}
 * }
 * ```
 *
 * The subclasses that are registered as a subcommand of another command (`restrict attachment`) use
 * {@linkcode applyModerationSubcommandBuilder} instead, from the `RegisterAsSubcommand` decorator of
 * `@wolfstar/plugin-subcommands-advanced`.
 *
 * @remarks
 *
 * - One user is moderated per invocation.
 * - Whether the user is notified is the `dm` boolean option, and whether the moderator is shown is the `authored`
 *   boolean option.
 * - The image of the case is the optional `image` attachment.
 * - The permission level check is {@linkcode CommandPermissionLevel.Moderator}, see {@linkcode hasCommandPermissionLevel}.
 */
export abstract class ModerationCommand<Type extends TypeVariation, ValueType> extends Command<ModerationCommand.Options<Type>> {
	/**
	 * The moderation action this command applies.
	 */
	protected readonly action: ActionByType<Type>;

	/**
	 * Whether this command executes an undo action.
	 */
	protected readonly isUndoAction: boolean;

	/**
	 * The key for the action is active language key.
	 */
	protected readonly actionStatusKey: ModerationCommand.TranslationKey;

	/**
	 * Whether this command supports schedules.
	 */
	protected readonly supportsSchedule: boolean;

	/**
	 * The minimum duration for this command.
	 */
	protected readonly minimumDuration: number;

	/**
	 * The maximum duration for this command.
	 */
	protected readonly maximumDuration: number;

	/**
	 * Whether a member is required or not.
	 */
	protected readonly requiredMember: boolean;

	/**
	 * Whether a duration is required or not.
	 */
	protected readonly requiredDuration: boolean;

	public override isModerationCommand(): this is ModerationCommand<TypeVariation, unknown> {
		return true;
	}

	public constructor(context: ModerationCommand.LoaderContext, options: ModerationCommand.Options<Type>) {
		super(context, { requiredMember: false, ...options });

		this.action = getAction(options.type);
		this.isUndoAction = options.isUndoAction ?? false;
		this.actionStatusKey = options.actionStatusKey ?? (this.isUndoAction ? 'moderation:actionIsNotActive' : 'moderation:actionIsActive');
		this.supportsSchedule = this.action.isUndoActionAvailable && !this.isUndoAction;
		this.minimumDuration = this.action.minimumDuration;
		this.maximumDuration = this.action.maximumDuration;
		this.requiredMember = options.requiredMember ?? false;
		this.requiredDuration = this.action.durationRequired && !this.isUndoAction;
	}

	public override autocompleteRun(interaction: Command.AutocompleteInteraction, args: Command.AutocompleteArguments<{ reason?: string }>) {
		return replyModerationReasonAutocomplete(interaction, args);
	}

	public override async chatInputRun(interaction: ModerationCommand.Interaction, args: ModerationCommand.Arguments) {
		const denial = await getCommandPermissionDenial(interaction, CommandPermissionLevel.Moderator);
		if (denial !== null) return interaction.reply(renderStatus('error', denial));

		const settings = await this.readMessageSettings(interaction.guildId);

		// The response is public when the guild wants the moderation messages displayed, otherwise only the moderator sees it:
		const deferred = await interaction.defer(isModerationReplyPublic(settings, this.action) ? undefined : { flags: MessageFlags.Ephemeral });
		return deferred.update(await this.execute(interaction, args));
	}

	/**
	 * Runs the command and gives its answer: what it did, why it could not, or a prompt it needs answered first.
	 *
	 * @remarks It is apart from {@linkcode chatInputRun} so the command can be run again once its prompt is answered,
	 * with the options it was given, see the `roleSetup` interaction handler. The permission level is not checked here.
	 *
	 * @param interaction - The interaction to run the command for: the one of the command, or the click that answered
	 * its prompt, of which only the guild, the channel, the author and their language are read.
	 * @param args - The options of the command.
	 * @param options - How it is run: `confirmed` when the moderator already confirmed it after a recent case.
	 */
	public async execute(
		interaction: ModerationCommand.Interaction,
		args: ModerationCommand.Arguments,
		options: ModerationCommand.ExecuteOptions = {}
	): Promise<ModerationCommand.Answer> {
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const settings = await this.readMessageSettings(interaction.guildId);

		const guild = await container.gatewayClient.guilds.fetch(interaction.guildId);
		const target = await container.gatewayClient.users.fetch(args.user.id);
		const moderator = await container.gatewayClient.users.fetch(interaction.user.id);

		let answer: ModerationCommand.Answer;
		try {
			// Asked again here, since a prompt answered after the module was turned off runs the command without the
			// `commandsEnabled` precondition:
			await this.requireModerationModule(interaction.guildId);

			const parameters = this.resolveParameters(t, guild, moderator, target, args, interaction.channel.id);
			// An alias of a predefined reason is written in the case as the reason it stands for:
			parameters.reason = await resolveModerationReason(guild.id, parameters.reason);
			await this.inhibit(interaction, parameters);
			if (!options.confirmed) await this.confirmRecentCase(interaction, parameters);
			const preHandled = await this.preHandle(interaction, parameters);
			const handled = { ...parameters, preHandled, directMessageFailure: null };

			try {
				await this.checkTargetCanBeModerated(interaction, handled);

				// The message is forwarded to the moderation log before the action, which may delete it (a ban, a softban):
				const forwardedId = await forwardCaseMessage(guild, handled.messageReference);
				if (forwardedId !== null) handled.messageReference = { ...handled.messageReference!, forwardedId };

				// So are the recent messages of the member, when they are archived, for the same reason:
				const history = (args as { archive?: boolean }).archive === true ? await this.archiveMessages(guild, target, moderator) : null;

				try {
					const log = await this.handle(interaction, handled);
					if (history !== null) await linkMessageHistory(guild.id, history.id, log.id).catch(() => null);
					// The note and the proof are kept next to the case, so it has to exist first:
					const warnings = await addCaseDetails(log, { staffNote: args.note, proof: args.proof }, t);
					answer = this.formatOutput(t, settings, target, log, handled.directMessageFailure, warnings);
				} catch (error) {
					// No case was made for the copy to stand under:
					if (forwardedId !== null) await deleteForwardedCaseMessage(guild, forwardedId);
					throw error;
				}
			} catch (error) {
				answer = this.formatFailureAnswer(t, target, error);
			}

			try {
				await this.postHandle(interaction, handled);
			} catch {
				// noop
			}
		} catch (error) {
			// The command needs an answer before it can go on, such as the role a mute gives:
			if (error instanceof ModerationCommandPrompt) return error.message;
			answer = this.formatFailureAnswer(t, target, error);
		}

		return answer;
	}

	/**
	 * Saves the recent messages of the target as a message history, see the `archive` option. A history that cannot be
	 * made does not keep the action from being taken.
	 */
	protected async archiveMessages(guild: Guild, target: User, moderator: User) {
		try {
			return await archiveMemberMessages(guild, target.id, moderator.id);
		} catch (error) {
			container.logger.error('[Moderation] Could not archive the messages of a member:', error);
			return null;
		}
	}

	/**
	 * Asks the moderator to confirm the action when the member has a case made within the minutes of
	 * `moderation.confirm-recent`, since two moderators often act on one message at once.
	 *
	 * @remarks The undo of a case is never asked about: it follows the case it undoes. The command and its options wait in
	 * Redis for the answer, which the `moderationConfirm` interaction handler gives by running it again, confirmed.
	 *
	 * @throws {@linkcode ModerationCommandPrompt} With the prompt, when there is a recent case.
	 */
	protected async confirmRecentCase(interaction: ModerationCommand.Interaction, context: ModerationCommand.Parameters): Promise<void> {
		if (this.isUndoAction) return;

		const settings = await readSettings(context.guild);
		const within = settings.moderationConfirmRecentMinutes;
		if (within <= 0) return;

		const moderation = await getModeration(context.guild);
		const entries = await moderation.fetch({ userId: context.target.id });
		const recent = findRecentCase(entries.values(), within);
		if (recent === null) return;

		const action = { ownerId: interaction.user.id, promptId: interaction.id };
		await savePendingRecentCaseCommand(context.guild.id, action.ownerId, action.promptId, { command: this.name, args: { ...context.args } });
		throw new ModerationCommandPrompt(renderRecentCasePrompt(context.t, action, recent));
	}

	/**
	 * Runs before anything else is handled, it aborts the command by throwing the translated reason.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 */
	protected inhibit(interaction: ModerationCommand.Interaction, context: ModerationCommand.Parameters): Awaitable<void>;
	protected inhibit() {
		// noop
	}

	/**
	 * Handles an action before taking the moderation action.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 * @returns The value that will be set in {@linkcode ModerationCommand.HandlerParameters.preHandled}.
	 */
	protected preHandle(interaction: ModerationCommand.Interaction, context: ModerationCommand.Parameters): Awaitable<ValueType>;
	protected preHandle() {
		return null as ValueType;
	}

	/**
	 * Handles the moderation action.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 */
	protected handle(
		interaction: ModerationCommand.Interaction,
		context: ModerationCommand.HandlerParameters<ValueType>
	): Promise<ModerationManager.Entry> | ModerationManager.Entry;

	protected async handle(interaction: ModerationCommand.Interaction, context: ModerationCommand.HandlerParameters<ValueType>) {
		const dataContext = this.getHandleDataContext(interaction, context);

		const options = this.resolveOptions(interaction, context);
		const data = await this.getActionData(interaction, context, dataContext);
		const isActive = await this.isActionActive(interaction, context, dataContext);

		if (this.isUndoAction) {
			// If this command is an undo action, and the action is not active, throw an error.
			if (!isActive) {
				throw context.t(this.getActionStatusKey(context));
			}

			// @ts-expect-error mismatching types due to unions
			const entry = await this.action.undo(context.guild, options, data);
			context.directMessageFailure = data.directMessageFailure ?? null;
			return entry;
		}

		// If this command is not an undo action, and the action is active, throw an error.
		if (isActive) {
			throw context.t(this.getActionStatusKey(context));
		}

		// @ts-expect-error mismatching types due to unions
		const entry = await this.action.apply(context.guild, options, data);
		context.directMessageFailure = data.directMessageFailure ?? null;
		return entry;
	}

	/**
	 * Gets the data context required for some actions, if any.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 */
	protected getHandleDataContext(
		interaction: ModerationCommand.Interaction,
		context: ModerationCommand.HandlerParameters<ValueType>
	): GetContextType<Type>;
	protected getHandleDataContext(): GetContextType<Type> {
		return null as GetContextType<Type>;
	}

	/**
	 * Checks if the action is active.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 * @param dataContext - The data context required for some actions, if any.
	 */
	protected isActionActive(
		_interaction: ModerationCommand.Interaction,
		context: ModerationCommand.HandlerParameters<ValueType>,
		dataContext: GetContextType<Type>
	): Awaitable<boolean> {
		return this.action.isActive(context.guild, context.target.id, dataContext as never);
	}

	/**
	 * Gets the key for the action status language key.
	 *
	 * @remarks
	 *
	 * Unless overridden, this method just returns the value of {@linkcode ModerationCommand.actionStatusKey}.
	 *
	 * @param context - The context for the moderation command.
	 */
	protected getActionStatusKey(context: ModerationCommand.HandlerParameters<ValueType>): ModerationCommand.TranslationKey;
	protected getActionStatusKey(): ModerationCommand.TranslationKey {
		return this.actionStatusKey;
	}

	/**
	 * Handles an action after taking the moderation action.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 */
	protected postHandle(interaction: ModerationCommand.Interaction, context: ModerationCommand.HandlerParameters<ValueType>): unknown;
	protected postHandle() {
		return null;
	}

	/**
	 * Checks whether the target can be moderated by the author of the interaction and by the bot.
	 *
	 * @param interaction - The interaction that triggered the command.
	 * @param context - The context for the moderation command.
	 * @returns The member of the guild the target resolved to, or `null` if the target is not in the guild.
	 * @throws The translated reason why the target cannot be moderated.
	 */
	protected async checkTargetCanBeModerated(
		interaction: ModerationCommand.Interaction,
		context: ModerationCommand.HandlerParameters<ValueType>
	): Promise<GuildMember | null> {
		return checkTargetCanBeModerated({
			t: context.t,
			guild: context.guild,
			targetId: context.target.id,
			moderatorId: interaction.user.id,
			requiredMember: this.requiredMember
		});
	}

	protected async getActionData(
		interaction: ModerationCommand.Interaction,
		context: ModerationCommand.Parameters,
		actionContext?: GetContextType<Type>
	): Promise<ModerationAction.Data<GetContextType<Type>>> {
		const { args, target } = context;
		const settings = await this.readMessageSettings(interaction.guildId);
		return {
			// The `authored` option has priority over the setting, `false` hides the name and `true` shows it:
			moderator: (args.authored ?? settings.moderatorNameDisplay) ? context.moderator : null,
			sendDirectMessage:
				// `notify: false` disables
				args.notify !== false &&
				// `notify: true` and the guild setting enable
				(args.notify === true || settings.moderationDm) &&
				// user settings
				(await this.fetchUserModerationDmEnabled(target.id)),
			context: actionContext
		};
	}

	protected resolveOptions(
		_interaction: ModerationCommand.Interaction,
		context: ModerationCommand.HandlerParameters<ValueType>
	): ModerationAction.PartialOptions<Type> {
		return {
			user: context.target,
			moderator: context.moderator,
			reason: context.reason,
			messageReference: context.messageReference,
			duration: context.duration
		} as ModerationAction.PartialOptions<Type>;
	}

	/**
	 * Resolves the options of the slash command into the parameters the hooks receive.
	 *
	 * @param t - The function to translate with, in the language of the author.
	 * @param guild - The guild the command was run in.
	 * @param moderator - The author of the interaction.
	 * @param target - The user to moderate.
	 * @param args - The options of the slash command.
	 * @param channelId - The channel the command was run in, where a message given by its ID is.
	 * @throws The translated error when the `duration` or the `message` option is not valid.
	 */
	protected resolveParameters(
		t: Translator,
		guild: Guild,
		moderator: User,
		target: User,
		args: ModerationCommand.Arguments,
		channelId: Snowflake
	): ModerationCommand.Parameters {
		return {
			t,
			guild,
			moderator,
			target,
			args,
			duration: this.resolveParametersDuration(t, args),
			reason: args.reason ?? null,
			messageReference: resolveMessageReference(t, guild.id, channelId, args.message)
		};
	}

	/**
	 * Resolves the value for {@linkcode Parameters.duration}.
	 *
	 * @param t - The function to translate with, in the language of the author.
	 * @param args - The options of the slash command.
	 */
	protected resolveParametersDuration(t: Translator, args: ModerationCommand.Arguments): number | null {
		if (!this.supportsSchedule && !this.requiredDuration) return null;
		if (args.duration === undefined) return null;

		const result = resolveTimeSpan(args.duration, { minimum: this.minimumDuration, maximum: this.maximumDuration });
		if (result.isOk()) return result.unwrap();

		throw t(result.unwrapErr() as Key, {
			parameter: args.duration,
			minimum: this.minimumDuration,
			maximum: this.maximumDuration
		});
	}

	/**
	 * Whether the target accepts the direct messages about the moderation actions taken on them, the `report` column of
	 * the `User` model (see `/settings user`).
	 *
	 * @param userId - The ID of the target.
	 */
	protected fetchUserModerationDmEnabled(userId: string): Awaitable<boolean> {
		return fetchUserReportEnabled(userId);
	}

	/**
	 * Throws when the server turned the moderation module (`modules.moderation`) off.
	 */
	protected async requireModerationModule(guildId: string): Promise<void> {
		const settings = await readSettings(guildId);
		if (!settings.modulesModeration) throw new UserError({ identifier: 'preconditions:disabledModuleModeration' });
	}

	/**
	 * Reads the settings that control how the moderation commands respond.
	 *
	 * @param guildId - The ID of the guild.
	 */
	protected async readMessageSettings(guildId: string): Promise<ModerationCommand.MessageSettings> {
		const settings = await readSettings(guildId);
		return {
			moderationDm: settings.messagesModerationDm,
			reasonDisplay: settings.messagesModerationReasonDisplay,
			messageDisplay: settings.messagesModerationMessageDisplay,
			moderatorNameDisplay: settings.messagesModeratorNameDisplay,
			responses: {
				messagesResponseBan: settings.messagesResponseBan,
				messagesResponseUnban: settings.messagesResponseUnban,
				messagesResponseSoftban: settings.messagesResponseSoftban,
				messagesResponseKick: settings.messagesResponseKick,
				messagesResponseMute: settings.messagesResponseMute,
				messagesResponseUnmute: settings.messagesResponseUnmute
			}
		};
	}

	private formatOutput(
		t: Translator,
		settings: ModerationCommand.MessageSettings,
		target: User,
		log: ModerationManager.Entry,
		failure: DirectMessageFailure | null,
		warnings: readonly string[] = []
	): ModerationCommand.Answer {
		// The custom response of the action, when the server wrote one, takes the place of the sentence of the bot. A
		// reason the server hides stays hidden, whatever the response says; and only an action that can be temporary
		// (a ban, a mute) reads as permanent without a duration, the others have none.
		const key = getModerationResponseKey(this.action.type, this.isUndoAction);
		const template = key === null ? null : settings.responses[key];
		const response =
			template === null
				? null
				: formatModerationResponse(template, {
						user: target.tag,
						reason: settings.reasonDisplay ? (log.reason ?? '') : '',
						case: String(log.id),
						moderator: userMention(log.moderatorId),
						duration: !isNullishOrZero(log.duration)
							? t('globals:durationValue', { value: log.duration })
							: this.supportsSchedule
								? t('commands/moderation:moderationOutputPermanent')
								: ''
					});
		return renderModerationOutput(t, {
			id: log.id,
			type: this.action.type,
			undo: this.isUndoAction,
			userId: target.id,
			duration: log.duration,
			reason: settings.reasonDisplay ? log.reason : null,
			directMessageFailure: failure,
			response,
			warnings
		});
	}

	private formatFailureAnswer(t: Translator, target: User, error: unknown): ModerationCommand.Answer {
		return renderModerationFailure(this.formatFailure(t, target, error));
	}

	/**
	 * Why the action was not taken, as the answer says it: the command acts on one user, who the moderator just named.
	 */
	private formatFailure(t: Translator, _target: User, error: unknown) {
		return error instanceof UserError
			? t(error.identifier as Key, error.context as Record<string, unknown>)
			: String(error instanceof Error ? error.message : error);
	}
}

const MessageLinkRegExp =
	/^https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(?<guildId>\d{17,20})\/(?<channelId>\d{17,20})\/(?<messageId>\d{17,20})\/?$/;
const MessageIdRegExp = /^(?:(?<channelId>\d{17,20})-)?(?<messageId>\d{17,20})$/;

/**
 * Reads the `message` option of a moderation command: the link of a message of the guild, or its ID (which Discord
 * copies as `<channelId>-<messageId>` with shift held), in which case it is one of the channel the command was run in.
 *
 * @param guildId - The guild the command was run in, the only one a link can point to.
 * @param channelId - The channel the command was run in.
 * @param input - The option, as it was written.
 * @returns The message, `null` when the option was not given.
 * @throws The translated error when the option is neither a link nor an ID.
 */
export function resolveMessageReference(
	t: Translator,
	guildId: Snowflake,
	channelId: Snowflake,
	input: string | undefined
): ModerationManager.Entry['messageReference'] {
	const parameter = input?.trim();
	if (parameter === undefined || parameter.length === 0) return null;

	const link = MessageLinkRegExp.exec(parameter)?.groups;
	if (link !== undefined && link.guildId === guildId) return { channelId: link.channelId, messageId: link.messageId };

	const id = link === undefined ? MessageIdRegExp.exec(parameter)?.groups : undefined;
	if (id !== undefined) return { channelId: id.channelId ?? channelId, messageId: id.messageId };

	throw t('commands/shared:messageReferenceInvalid', { parameter });
}

/**
 * The options for {@linkcode applyModerationBuilder} and {@linkcode applyModerationSubcommandBuilder}.
 */
export interface ModerationBuilderOptions {
	/**
	 * The root key of the name and the description of the command, e.g. `commands/moderation:kick`, which resolves
	 * `commands/moderation:kickName` and `commands/moderation:kickDescription`.
	 */
	root: `${string}:${string}`;

	/**
	 * The type of the action, it must match the one given to the command.
	 */
	type: TypeVariation;

	/**
	 * Whether the command undoes the action, it must match the one given to the command.
	 *
	 * @default false
	 */
	isUndoAction?: boolean;

	/**
	 * Whether the command takes the `archive` option, which saves the recent messages of the member before the action,
	 * for the actions that take them out of the guild.
	 *
	 * @default false
	 */
	archive?: boolean;

	/**
	 * The permissions that are required by default to use the command, given to `setDefaultMemberPermissions`. A
	 * server can override them in `Server Settings > Integrations`.
	 *
	 * @remarks This is ignored by {@linkcode applyModerationSubcommandBuilder}, set it in the parent command.
	 */
	permissions?: Permissions | bigint | number | null;

	/**
	 * Adds the extra options that are required, after `user` (and the `duration` if it is required) and before any
	 * optional option, Discord rejects a command that has a required option after an optional one.
	 */
	requiredOptions?: (builder: ModerationBuilder) => ModerationBuilder;

	/**
	 * Adds the extra options that are optional, after `reason` and before `image`, `dm` and `authored`.
	 */
	optionalOptions?: (builder: ModerationBuilder) => ModerationBuilder;
}

/**
 * The builders that can hold the options of a moderation command.
 */
export type ModerationBuilder = SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandBuilder;

/**
 * Applies the name, the description, the scope, the default permissions and every option to the builder of a
 * moderation command, to be used in `@RegisterCommand`.
 *
 * The options are:
 *
 * | Name       | Type       | Shown when                                                  |
 * | ---------- | ---------- | ----------------------------------------------------------- |
 * | `user`     | user       | always, required                                            |
 * | `duration` | string     | the action can be scheduled, required if it needs one       |
 * | `reason`   | string     | always                                                      |
 * | `image`    | attachment | always                                                      |
 * | `dm`       | boolean    | the user can be told about the action                       |
 * | `authored` | boolean    | the user can be told about the action                       |
 *
 * Their names and descriptions are the `commands/shared:optionsUser`, `optionsDuration`, `optionsReason`,
 * `optionsMessage`, `optionsProof`, `optionsNote`, `optionsNotify` and `optionsAuthored` keys (`…Name` and `…Description`).
 *
 * @param builder - The builder to apply the data to.
 * @param options - The data to apply.
 */
export function applyModerationBuilder(builder: SlashCommandBuilder, options: ModerationBuilderOptions): SlashCommandOptionsOnlyBuilder {
	const scoped = applyLocalizedBuilder(builder, options.root)
		.setContexts(InteractionContextType.Guild)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.setDefaultMemberPermissions(options.permissions ?? PermissionFlagsBits.BanMembers);
	return applyModerationOptions(scoped, options) as SlashCommandOptionsOnlyBuilder;
}

/**
 * Applies the name, the description and every option to the builder of a moderation command registered as a subcommand,
 * to be used in `RegisterAsSubcommand` and `RegisterAsSubcommandGroup`.
 *
 * @param builder - The builder to apply the data to.
 * @param options - The data to apply, see {@linkcode applyModerationBuilder}.
 */
export function applyModerationSubcommandBuilder(
	builder: SlashCommandSubcommandBuilder,
	options: ModerationBuilderOptions
): SlashCommandSubcommandBuilder {
	return applyModerationOptions(applyLocalizedBuilder(builder, options.root), options) as SlashCommandSubcommandBuilder;
}

function applyModerationOptions(builder: ModerationBuilder, options: ModerationBuilderOptions): ModerationBuilder {
	const action = getAction(options.type);
	const isUndoAction = options.isUndoAction ?? false;
	const requiredDuration = action.durationRequired && !isUndoAction;
	const supportsSchedule = action.isUndoActionAvailable && !isUndoAction;

	// The order is the one of Flamey: who, why, how long, the proof, the note, whether to tell them; then what only some
	// commands take. A required option must come before every optional one, so a required duration stays up front:
	let result = builder.addUserOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsUser').setRequired(true));

	if (requiredDuration) {
		result = result.addStringOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsDuration').setRequired(true));
	}

	if (options.requiredOptions) result = options.requiredOptions(result);

	result = result.addStringOption((option) =>
		applyLocalizedBuilder(option, 'commands/shared:optionsReason').setMaxLength(500).setRequired(false).setAutocomplete(true)
	);

	if (supportsSchedule && !requiredDuration) {
		result = result.addStringOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsDuration').setRequired(false));
	}

	result = result.addAttachmentOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsProof').setRequired(false));
	// The reason of a note is already a note only the moderators read:
	if (action.type !== TypeVariation.Note) {
		result = result.addStringOption((option) =>
			applyLocalizedBuilder(option, 'commands/shared:optionsNote').setMaxLength(MaximumCaseStaffNoteLength).setRequired(false)
		);
	}

	// `notify` and `authored` only shape the direct message, which an action that never sends one has no use for:
	if (action.isDirectMessageAvailable) {
		result = result.addBooleanOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsNotify').setRequired(false));
	}

	if (options.optionalOptions) result = options.optionalOptions(result);

	result = result.addStringOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsMessage').setMaxLength(150).setRequired(false));

	if (options.archive) {
		result = result.addBooleanOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsArchive').setRequired(false));
	}

	if (!action.isDirectMessageAvailable) return result;
	return result.addBooleanOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsAuthored').setRequired(false));
}

/**
 * Whether the response of a moderation command is shown to the channel. An action that is never told to the
 * member (a note) is answered in private whatever the guild displays, since the response has its reason.
 *
 * @param settings - The message settings of the guild.
 * @param action - The action the command applies.
 */
export function isModerationReplyPublic(
	settings: Pick<ModerationCommand.MessageSettings, 'messageDisplay'>,
	action: { readonly isDirectMessageAvailable: boolean }
) {
	return settings.messageDisplay && action.isDirectMessageAvailable;
}

/**
 * Says why the user could not be sent the direct message of a case.
 */
function describeDirectMessageFailure(t: Translator, failure: DirectMessageFailure): string {
	switch (failure) {
		case 'closed':
			return t('commands/moderation:moderationOutputUndeliveredClosed');
		case 'noMutualGuilds':
			return t('commands/moderation:moderationOutputUndeliveredNoMutualGuilds');
		case 'failed':
			return t('commands/moderation:moderationOutputUndeliveredFailed');
	}
}

/**
 * What a moderation command answers with when it made a case, as Flamey does: the emoji of the type and a sentence
 * that says what was done to the user ("Successfully muted @user for 28d."), the reason when the server wants it
 * shown, and the case under them. It has no colour bar; it is a warning, yellow, when the user could not be sent the
 * direct message or a note or a proof could not be kept, which it says. With a custom response of the server
 * (`moderation.response-*`, already written out), the response takes the place of the sentence.
 *
 * @remarks The answer always edits the deferred response, whose visibility `chatInputRun` already chose (see
 * {@linkcode isModerationReplyPublic}), so it carries no ephemeral flag. It pings nobody.
 *
 * @param t - The function to translate with.
 * @param output - The case that was made and what went wrong around it.
 */
export function renderModerationOutput(t: Translator, output: ModerationCommand.Output): StatusMessage {
	const lines: string[] = [];
	if (output.response) {
		lines.push(output.response);
	} else {
		const sentence = getModerationDoneSentence(t, output.type, output.undo, userMention(output.userId));
		lines.push(
			isNullishOrZero(output.duration)
				? t('commands/moderation:moderationOutputSentence', { sentence })
				: t('commands/moderation:moderationOutputDuration', { sentence, duration: t('globals:durationValue', { value: output.duration }) })
		);
	}

	if (output.reason) lines.push(t('commands/moderation:moderationOutputReason', { reason: output.reason }));
	const warnings = [
		...(output.directMessageFailure ? [quoteLines(describeDirectMessageFailure(t, output.directMessageFailure))] : []),
		...(output.warnings ?? [])
	];
	lines.push(...warnings, t('commands/moderation:moderationOutputCase', { range: output.id }));

	// The undo of an action reads as the check of Flamey, the action itself as the emoji of its type:
	const emoji = output.undo ? Emojis.GreenTick : Emojis[getCaseTypeEmojiKey(output.type)];
	return warnings.length === 0
		? renderStatus('success', lines.join('\n'), { ephemeral: false, emoji, accent: false })
		: renderStatus('warning', lines.join('\n'), { ephemeral: false, emoji });
}

/**
 * What a moderation command answers with when it could not make a case: the reason, in an error status message.
 *
 * @remarks As {@linkcode renderModerationOutput}, it edits the deferred response and carries no ephemeral flag.
 *
 * @param description - The text of the failure, already translated.
 */
export function renderModerationFailure(description: string): StatusMessage {
	return renderStatus('error', description, { ephemeral: false });
}

/**
 * Whether the answer of a moderation command is the prompt it needs answered, a classic message with its own
 * components, and not a status message.
 *
 * @param answer - The answer of {@linkcode ModerationCommand.execute}.
 */
export function isModerationPromptAnswer(answer: ModerationCommand.Answer): answer is RoleSetupMessage {
	return !('flags' in answer);
}

declare module '@wolfstar/http-framework' {
	interface Command<Options extends Command.Options = Command.Options> {
		/**
		 * Whether this command applies a moderation action, see {@linkcode ModerationCommand}, which narrows it to one.
		 */
		isModerationCommand(): this is ModerationCommand<TypeVariation, unknown>;
	}
}

// Every command answers `false`, the moderation ones override it. The class is loaded with the first moderation command:
Command.prototype.isModerationCommand = function isModerationCommand() {
	return false;
} as Command['isModerationCommand'];

export declare namespace ModerationCommand {
	/**
	 * The ModerationCommand Options
	 */
	interface Options<Type extends TypeVariation> extends Command.Options {
		type: Type;
		isUndoAction?: boolean;
		actionStatusKey?: TranslationKey;
		requiredMember?: boolean;
	}

	type LoaderContext = Command.LoaderContext;

	/**
	 * A key of the generated translation typings.
	 */
	type TranslationKey = Key;

	/**
	 * The interaction of the command, which is always sent from a guild.
	 */
	type Interaction = GuildChatInputInteraction;

	interface ExecuteOptions {
		/**
		 * The moderator confirmed the action after being told about a recent case, which is not asked about again.
		 */
		confirmed?: boolean;
	}

	/**
	 * What a moderation command answers with: a status message (a success when it made a case, a warning when it could
	 * not tell the user, an error when it failed), or the prompt it needs answered, see {@linkcode RoleSetupMessage}.
	 * {@linkcode isModerationPromptAnswer} tells them apart.
	 */
	type Answer = RoleSetupMessage | StatusMessage;

	/**
	 * The options the slash command receives, see {@linkcode applyModerationBuilder}.
	 */
	interface Arguments {
		user: TransformedArguments.User;
		duration?: string;
		reason?: string;
		message?: string;
		notify?: boolean;
		authored?: boolean;
		/** The file the moderator gives as the proof of the case. */
		proof?: APIAttachment;
		/** The note only the moderators read. */
		note?: string;
	}

	/**
	 * What {@linkcode renderModerationOutput} says about a case that was made.
	 */
	interface Output {
		id: number;
		type: TypeVariation;
		/** Whether the command undid the action. */
		undo: boolean;
		userId: Snowflake;
		duration: number | null;
		/** The reason to show, `null` when the server hides it. */
		reason: string | null;
		/** Why the user could not be sent the direct message, `null` when they were or were not to be. */
		directMessageFailure?: DirectMessageFailure | null;
		/** The custom response of the server, already written out. */
		response?: string | null;
		/** What else could not be done, already translated. */
		warnings?: readonly string[];
	}

	/**
	 * The settings that control how the moderation commands respond, see {@linkcode ModerationCommand.readMessageSettings}.
	 */
	interface MessageSettings {
		moderationDm: boolean;
		reasonDisplay: boolean;
		messageDisplay: boolean;
		moderatorNameDisplay: boolean;
		/** The custom responses of the server, see `getModerationResponseKey`. */
		responses: ModerationResponses;
	}

	interface Parameters {
		/**
		 * The function to translate with, in the language of the author of the interaction.
		 */
		t: Translator;

		/**
		 * The guild the command was run in.
		 */
		guild: Guild;

		/**
		 * The author of the interaction.
		 */
		moderator: User;

		/**
		 * The user to moderate.
		 */
		target: User;

		/**
		 * The raw options of the slash command.
		 */
		args: Arguments;

		/**
		 * The resolved `duration` option, in milliseconds.
		 */
		duration: number | null;

		/**
		 * The `reason` option.
		 */
		reason: string | null;

		/**
		 * The message of the `message` option, which the moderation log links to and forwards.
		 */
		messageReference: ModerationManager.Entry['messageReference'];
	}

	interface HandlerParameters<ValueType> extends Parameters {
		preHandled: ValueType;

		/**
		 * Set by the handler when the case was made but the user could not be sent the direct message.
		 */
		directMessageFailure?: DirectMessageFailure | null;
	}

	type PostHandleParameters<ValueType> = HandlerParameters<ValueType>;
}
