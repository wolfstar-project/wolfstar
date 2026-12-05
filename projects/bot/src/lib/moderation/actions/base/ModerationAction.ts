import { getAppealUrl, shouldLinkAppeal } from '#lib/moderation/appeals';
import { downloadCaseProof, uploadCaseProof } from '#lib/moderation/caseProof';
import { classifyDirectMessageError, type DirectMessageFailure } from '#lib/moderation/common/directMessage';
import type { TypeVariation } from '#utils/moderationConstants';
import { fetchGuildT, getTranslationKey } from '#lib/moderation/common';
import type { TranslationMappings } from '#lib/moderation/common/constants';
import type { ModerationManager } from '#lib/moderation/managers/ModerationManager';
import { seconds, years } from 'wolfstar-shared';
import { getLogPrefix, getModeration } from '#utils/functions';
import { TypeMetadata } from '#utils/moderationConstants';
import { getTypeColor } from '#lib/moderation/common/constants';
import { getCaseTypeEmojiKey, getModerationDirectMessageTitle, quoteLines } from '#lib/moderation/common/wording';
import { createTranslator } from '#lib/structures/commands/utils';
import { Emojis } from '#utils/emojis';
import { userMention } from '@discordjs/formatters';
import { DiscordAPIError } from '@discordjs/rest';
import { cutText, isNullish, isNullishOrEmpty, isNullishOrZero, type Awaitable } from '@sapphire/utilities';
import { container } from '@wolfstar/http-framework';
import type { Guild, User } from '@wolfstar/plugin-gateway';
import { ComponentType, MessageFlags, type APIAttachment, type APIComponentInContainer, type Snowflake } from 'discord-api-types/v10';

export abstract class ModerationAction<ContextType = never, Type extends TypeVariation = TypeVariation> {
	/**
	 * Represents the type of moderation action.
	 */
	public readonly type: Type;

	/**
	 * The minimum duration for the action.
	 */
	public readonly minimumDuration: number;

	/**
	 * The maximum duration for the action.
	 */
	public readonly maximumDuration: number;

	/**
	 * Whether or not the action allows undoing.
	 */
	public readonly isUndoActionAvailable: boolean;

	/**
	 * Whether or not the action requires a duration.
	 */
	public readonly durationRequired: boolean;

	/**
	 * Whether or not the action uses an external timer. This is true for
	 * actions that are not time-managed by the bot, such as timeouts.
	 *
	 * @remarks
	 *
	 * If this field is set to `true`, the action will need to be re-applied in
	 * order to update the duration.
	 */
	public readonly durationExternal: boolean;

	/**
	 * Whether or not the user can be told about the action with a direct message. When it is `false`, no direct message is
	 * sent whatever the settings of the guild, of the user and of the command say.
	 */
	public readonly isDirectMessageAvailable: boolean;

	/**
	 * The prefix used for logging moderation actions.
	 */
	protected readonly logPrefix: string;

	/**
	 * The key of the moderation action.
	 */
	protected readonly actionKey: (typeof TranslationMappings)[TypeVariation];

	public constructor(options: ModerationAction.ConstructorOptions<Type>) {
		this.type = options.type;
		this.actionKey = getTranslationKey(this.type);
		this.logPrefix = getLogPrefix(options.logPrefix);
		this.durationRequired = options.durationRequired ?? false;
		this.durationExternal = options.durationExternal ?? false;
		this.minimumDuration = options.minimumDuration ?? (this.durationRequired ? seconds(5) : 0);
		this.maximumDuration = options.maximumDuration ?? years(1);
		this.isUndoActionAvailable = options.isUndoActionAvailable;
		this.isDirectMessageAvailable = options.isDirectMessageAvailable ?? true;
	}

	/**
	 * Checks if this action is active for a given user in a guild.
	 *
	 * @param guild - The guild to check.
	 * @param userId - The ID of the user.
	 * @param context - The context for the action.
	 * @returns A boolean indicating whether the action is active.
	 */
	public isActive(guild: Guild, userId: Snowflake, context: ContextType): Awaitable<boolean>;
	public isActive() {
		return false;
	}

	/**
	 * Cancels the last moderation entry task from a user.
	 *
	 * @param options - The options to fetch the moderation entry.
	 * @returns The canceled moderation entry, or `null` if no entry was found.
	 */
	public async completeLastModerationEntryFromUser<SearchType extends TypeVariation = Type>(
		options: ModerationAction.ModerationEntryFetchOptions<SearchType>
	): Promise<ModerationManager.Entry<SearchType> | null> {
		const entry = await this.retrieveLastModerationEntryFromUser(options);
		if (isNullish(entry)) return null;

		if (!isNullishOrZero(entry.duration) && !entry.isCompleted()) {
			await (await getModeration(options.guild)).complete(entry);
		}
		return entry;
	}

	/**
	 * Retrieves the last moderation entry from a user based on the provided options.
	 *
	 * @param options - The options for fetching the moderation entry.
	 * @returns The last moderation entry from the user, or `null` if no entry is found.
	 */
	public async retrieveLastModerationEntryFromUser<SearchType extends TypeVariation = Type>(
		options: ModerationAction.ModerationEntryFetchOptions<SearchType>
	): Promise<ModerationManager.Entry<SearchType> | null> {
		// Retrieve all the entries
		const entries = await (await getModeration(options.guild)).fetch({ userId: options.userId });

		const type = options.type ?? this.type;
		const metadata = options.metadata ?? null;
		const extra = options.filter ?? (() => true);

		for (const entry of entries.values()) {
			// If the entry has been archived or has completed, skip it:
			if (entry.isArchived() || entry.isCompleted()) continue;
			// If the entry is not of the same type, skip it:
			if (entry.type !== type) continue;
			// If the entry is not of the same metadata, skip it:
			if (metadata !== null && entry.metadata !== metadata) continue;
			// If the extra check fails, skip it:
			if (!extra(entry as ModerationManager.Entry<SearchType>)) continue;

			return entry as ModerationManager.Entry<SearchType>;
		}

		return null;
	}

	/**
	 * Applies a moderation action to a user in the specified guild.
	 *
	 * @param guild - The guild to apply the moderation action at.
	 * @param options - The options for the moderation action.
	 * @param data - The options for sending the direct message.
	 * @returns A Promise that resolves to the created moderation entry.
	 */
	public async apply(guild: Guild, options: ModerationAction.PartialOptions<Type>, data: ModerationAction.Data<ContextType> = {}) {
		const moderation = await getModeration(guild);
		const entry = moderation.create(await this.resolveOptions(guild, options, data));
		container.logger.debug(`${this.logPrefix} Applying to ${entry.userId} in ${guild.id}, duration ${entry.duration}`);
		try {
			await this.handleApplyPreOnStart(guild, entry, data);
			await this.handleApplyPre(guild, entry, data);
		} catch (error) {
			container.logger.debug(`${this.logPrefix} Could not apply to ${entry.userId} in ${guild.id}: ${(error as Error).message}`);
			await this.handleApplyPreOnError(error as Error, guild, entry, data);
			throw error;
		}
		await this.sendDirectMessage(guild, entry, data);
		await this.handleApplyPost(guild, entry, data);

		const created = await moderation.insert(entry);
		container.logger.debug(`${this.logPrefix} Applied to ${entry.userId} in ${guild.id}: case ${created.id}`);
		return created;
	}

	/**
	 * Undoes a moderation action to a user in the specified guild.
	 *
	 * @param guild - The guild to apply the moderation action at.
	 * @param options - The options for the moderation action.
	 * @param data - The data for the action.
	 * @returns A promise that resolves to the created entry.
	 */
	public async undo(guild: Guild, options: ModerationAction.PartialOptions<Type>, data: ModerationAction.Data<ContextType> = {}) {
		const moderation = await getModeration(guild);
		const entry = moderation.create(await this.resolveAppealOptions(guild, options, data));
		container.logger.debug(`${this.logPrefix} Undoing for ${entry.userId} in ${guild.id}`);
		try {
			await this.handleUndoPreOnStart(guild, entry, data);
			await this.handleUndoPre(guild, entry, data);
		} catch (error) {
			container.logger.debug(`${this.logPrefix} Could not undo for ${entry.userId} in ${guild.id}: ${(error as Error).message}`);
			await this.handleUndoPreOnError(error as Error, guild, entry, data);
			throw error;
		}
		await this.sendDirectMessage(guild, entry, data);
		await this.handleUndoPost(guild, entry, data);

		const created = await moderation.insert(entry);
		container.logger.debug(`${this.logPrefix} Undone for ${entry.userId} in ${guild.id}: case ${created.id}`);
		return created;
	}

	/**
	 * Handles the pre-apply of the moderation action. Executed before the moderation entry is created and the user has
	 * been notified.
	 *
	 * @param guild - The guild to apply the moderation action at.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleApplyPre(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): Awaitable<unknown>;
	protected handleApplyPre() {}

	/**
	 * Handles a hook that is executed before the moderation action is applied at {@linkcode handleApplyPre}.
	 *
	 * @param guild - The guild at which the moderation action is being applied.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleApplyPreOnStart(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): unknown;
	protected handleApplyPreOnStart() {}

	/**
	 * Handles a hook that is executed when {@linkcode handleApplyPre} threw an error.
	 *
	 * @param guild - The guild at which the moderation action is being applied.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleApplyPreOnError(
		error: Error,
		guild: Guild,
		entry: ModerationManager.Entry<Type>,
		data: ModerationAction.Data<ContextType>
	): unknown;

	protected handleApplyPreOnError() {}

	/**
	 * Handles the post-apply of the moderation action. Executed after the moderation entry is created and the user has
	 * been notified.
	 *
	 * @param guild - The guild to apply the moderation action at.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleApplyPost(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): Awaitable<unknown>;
	protected handleApplyPost() {}

	/**
	 * Handles the pre-undo of the moderation action. Executed before the moderation entry is created and the user has
	 * been notified.
	 *
	 * @param guild - The guild to undo a moderation action at.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleUndoPre(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): Awaitable<unknown>;
	protected handleUndoPre() {}

	/**
	 * Handles a hook that is executed before the moderation action is applied at {@linkcode handleUndoPre}.
	 *
	 * @param guild - The guild at which the moderation action is being applied.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleUndoPreOnStart(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): unknown;
	protected handleUndoPreOnStart() {}

	/**
	 * Handles a hook that is executed when {@linkcode handleUndoPre} threw an error.
	 *
	 * @param guild - The guild at which the moderation action is being applied.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleUndoPreOnError(
		error: Error,
		guild: Guild,
		entry: ModerationManager.Entry<Type>,
		data: ModerationAction.Data<ContextType>
	): unknown;

	protected handleUndoPreOnError() {}

	/**
	 * Handles the post-undo of the moderation action. Executed after the moderation entry is created and the user has
	 * been notified.
	 *
	 * @param guild - The guild to undo a moderation action at.
	 * @param entry - The draft moderation action.
	 * @param data - The data for the action.
	 */
	protected handleUndoPost(guild: Guild, entry: ModerationManager.Entry<Type>, data: ModerationAction.Data<ContextType>): Awaitable<unknown>;
	protected handleUndoPost() {}

	protected async resolveOptions(
		guild: Guild,
		options: ModerationAction.PartialOptions<Type>,
		data: ModerationAction.Data<ContextType>,
		metadata: TypeMetadata = 0
	): Promise<ModerationManager.CreateData<Type>> {
		return {
			...options,
			duration: options.duration || null,
			type: this.type,
			metadata,
			extraData: options.extraData || (await this.resolveOptionsExtraData(guild, options, data))
		};
	}

	/**
	 * Resolves the extra data for the moderation action.
	 *
	 * @param guild - The guild where the moderation action occurred.
	 * @param options - The original options for the moderation action.
	 * @param data - The options for sending the direct message.
	 */
	protected resolveOptionsExtraData(
		guild: Guild,
		options: ModerationAction.PartialOptions,
		data: ModerationAction.Data<ContextType>
	): Awaitable<ModerationManager.ExtraData<Type>>;

	protected resolveOptionsExtraData() {
		return null as ModerationManager.ExtraData<Type>;
	}

	/**
	 * Resolves the options for an appeal.
	 *
	 * @param guild - The guild where the moderation action occurred.
	 * @param options - The original options for the moderation action.
	 * @param data - The data for the action.
	 */
	protected async resolveAppealOptions(guild: Guild, options: ModerationAction.PartialOptions<Type>, data: ModerationAction.Data<ContextType>) {
		return this.resolveOptions(guild, options, data, TypeMetadata.Undo);
	}

	/**
	 * Sends a direct message to the user associated with the moderation entry.
	 *
	 * @param guild - The guild where the moderation action occurred.
	 * @param entry - The moderation entry.
	 * @param data - The data for the action.
	 */
	protected async sendDirectMessage(guild: Guild, entry: ModerationManager.Entry, data: ModerationAction.Data<ContextType>) {
		if (!this.isDirectMessageAvailable || !data.sendDirectMessage) return;

		try {
			const target = await entry.fetchUser();
			const proof = await this.#readProof(entry, data);
			try {
				await target.send(await this.#buildDirectMessage(guild, entry, data, proof));
			} catch (error) {
				// A file can be what Discord refuses (too large, not valid), and the user is told about the case all the same. A
				// timeout or a server error may have delivered the first message, which a second one would repeat:
				if (proof === null || !isRefusedProof(error)) throw error;
				container.logger.debug(`${this.logPrefix} Direct message to ${entry.userId} not delivered with the proof, sending it without`);
				await target.send(await this.#buildDirectMessage(guild, entry, data, null));
			}
			container.logger.debug(`${this.logPrefix} Direct message sent to ${entry.userId}`);
		} catch (error) {
			// Whatever stops the message, the case has to be made: the user not being told is only said in the answer.
			const failure = classifyDirectMessageError(error);
			container.logger.debug(`${this.logPrefix} Direct message to ${entry.userId} not delivered (${failure}): ${(error as Error).message}`);
			if (failure === 'failed') container.logger.error(this.logPrefix, 'Could not send the direct message:', error);
			data.directMessageFailure = failure;
		}
	}

	/**
	 * Retrieves the reason for a moderation action.
	 *
	 * @param guild - The guild where the moderation action occurred.
	 * @param reason - The reason for the moderation action.
	 * @param undo - Whether the action is an undo action.
	 * @returns The reason for the moderation action.
	 */
	protected async getReason(guild: Guild, reason: string | null | undefined, undo = false) {
		const t = await fetchGuildT(guild);
		const action = t(this.actionKey);
		return isNullishOrEmpty(reason)
			? t(undo ? 'moderationActions:revokeNoReason' : 'moderationActions:applyNoReason', { action })
			: t(undo ? 'moderationActions:revokeReason' : 'moderationActions:applyReason', { action, reason });
	}

	/**
	 * The direct message the user of a case gets, as Flamey sends it: a container with the colour of the type, what was
	 * done to them and where, who did it when the server shows it, the duration, the reason, and how to appeal.
	 *
	 * @remarks The case has no number yet: the message is sent before the case is written, since a ban or a kick leaves
	 * the user with no server in common with the bot, which then cannot write to them.
	 */
	async #buildDirectMessage(
		guild: Guild,
		entry: ModerationManager.Entry,
		data: ModerationAction.Data<ContextType>,
		proof: DirectMessageProof | null
	) {
		const guildT = await fetchGuildT(guild);
		const t = createTranslator(guildT as unknown as Parameters<typeof createTranslator>[0]);
		const undo = entry.isUndo();
		const lines = [`## ${Emojis[getCaseTypeEmojiKey(entry.type)]} ${getModerationDirectMessageTitle(t, entry.type, undo, guild.name)}`];
		if (data.moderator) lines.push(t('commands/moderation:moderationDmBy', { moderator: userMention(data.moderator.id) }));

		// Only an action that can be temporary reads as permanent without a duration, the others have none:
		if (!isNullishOrZero(entry.duration)) {
			lines.push(t('commands/moderation:moderationDmDuration', { duration: t('globals:durationValue', { value: entry.duration }) }));
		} else if (this.isUndoActionAvailable && !undo) {
			lines.push(t('commands/moderation:moderationDmDuration', { duration: t('commands/moderation:moderationDmPermanent') }));
		}

		// The proof is shown between the duration and the reason, in its own part of the container:
		const parts: APIComponentInContainer[] = [];
		if (proof !== null) {
			lines.push(
				proof.file === undefined
					? t('commands/moderation:moderationDmProofLink', { url: proof.url })
					: t('commands/moderation:moderationDmProof')
			);
			parts.push({ type: ComponentType.TextDisplay, content: lines.splice(0).join('\n') });
			parts.push({
				type: ComponentType.MediaGallery,
				items: [
					{
						media: { url: proof.url },
						description: t('commands/moderation:moderationDmProofDescription'),
						spoiler: true
					}
				]
			});
		}

		lines.push(
			t('commands/moderation:moderationDmReason'),
			quoteLines(isNullishOrEmpty(entry.reason) ? t('commands/moderation:moderationDmNoReason') : cutText(entry.reason, 1500))
		);

		if (data.reinviteUrl) lines.push(t('commands/honeypot:reinviteMessage', { url: data.reinviteUrl }));
		// The case can be appealed on the website, when the guild takes appeals for its type:
		if (await shouldLinkAppeal(guild.id, entry.type, undo)) {
			lines.push(t('commands/moderation:moderationDmAppeal', { url: getAppealUrl(guild.id) }));
		}

		lines.push(`-# ${t('commands/moderation:moderationDmFooter')}`);
		parts.push({ type: ComponentType.TextDisplay, content: lines.join('\n') });
		return {
			components: [{ type: ComponentType.Container as const, accent_color: getTypeColor(entry), components: parts }],
			...(proof?.file === undefined ? {} : { files: [proof.file] }),
			flags: MessageFlags.IsComponentsV2,
			allowed_mentions: { parse: [] }
		};
	}

	/**
	 * Reads the proof the moderator gave, which the direct message shows. The case has no number yet, so the file is the
	 * one of the command: it is uploaded to the CDN when that is set up, and the message links it from there, or else it
	 * is sent with the message, since the link of a file of an interaction stops working after a while. A proof that cannot
	 * be read does not keep the message from being sent, and the answer of the command tells it as it does for the
	 * moderation log.
	 *
	 * @returns The file, `null` for an undo, which has no proof of its own, and when there is no file to show.
	 */
	async #readProof(entry: ModerationManager.Entry, data: ModerationAction.Data<ContextType>): Promise<DirectMessageProof | null> {
		if (isNullish(data.proof) || entry.isUndo()) return null;

		const download = await downloadCaseProof(data.proof);
		if (!download.ok) return null;

		const uploaded = await uploadCaseProof(download.data, data.proof.content_type?.split(';')[0]?.trim().toLowerCase());
		if (uploaded !== null) return { url: uploaded };

		const extension =
			/\.([a-z0-9]{1,5})$/i.exec(data.proof.filename)?.[1] ?? data.proof.content_type?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ?? 'bin';
		const name = `proof.${extension.toLowerCase()}`;
		return { url: `attachment://${name}`, file: { name, data: download.data, contentType: data.proof.content_type } };
	}
}

/**
 * Whether Discord refused a message because of what it carries: a request it does not accept (400) or one that is too
 * large (413), and not a failure that may have delivered it.
 */
function isRefusedProof(error: unknown) {
	return error instanceof DiscordAPIError && (error.status === 400 || error.status === 413);
}

/**
 * The proof of a case, as the direct message shows it: a link to the file on the CDN, or the file that goes with the
 * message.
 */
interface DirectMessageProof {
	url: string;
	file?: { name: string; data: Buffer; contentType: string | undefined };
}

export declare namespace ModerationAction {
	interface ConstructorOptions<Type extends TypeVariation = TypeVariation> {
		type: Type;
		logPrefix: string;
		isUndoActionAvailable: boolean;
		isDirectMessageAvailable?: boolean;
		minimumDuration?: number;
		maximumDuration?: number;
		durationRequired?: boolean;
		durationExternal?: boolean;
	}

	type Options<Type extends TypeVariation = TypeVariation> = ModerationManager.CreateData<Type>;
	type PartialOptions<Type extends TypeVariation = TypeVariation> = Omit<Options<Type>, 'type' | 'metadata'>;

	type Entry<Type extends TypeVariation = TypeVariation> = ModerationManager.Entry<Type>;

	interface Data<ContextType = never> {
		context?: ContextType;
		sendDirectMessage?: boolean;
		reinviteUrl?: string;
		moderator?: User | null;

		/**
		 * The file the moderator gave as the proof of the case, which the direct message shows.
		 */
		proof?: APIAttachment;

		/**
		 * Whether an undo takes a target that is no longer under the action as done, and finishes the case: an appeal that
		 * is approved after the ban was lifted by hand. Without it Discord's refusal stops the undo, as `/ban remove` wants.
		 */
		ignoreMissing?: boolean;

		/**
		 * The case an undo finishes, when it is not the last one of the user: the warning an appeal is about, which may not be
		 * the latest the user got by the time it is decided.
		 */
		caseId?: number;

		/**
		 * Set by the action when the user could not be sent the direct message, which the case is made without.
		 */
		directMessageFailure?: DirectMessageFailure;
	}

	interface ModerationEntryFetchOptions<Type extends TypeVariation = TypeVariation> {
		guild: Guild;
		userId: Snowflake;
		type?: Type;
		metadata?: TypeMetadata | null;
		filter?: (entry: ModerationManager.Entry<Type>) => boolean;
	}
}
