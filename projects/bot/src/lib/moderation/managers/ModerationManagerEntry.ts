import type { TypeVariation } from '#utils/moderationConstants';
import { fromModerationRow, type ModerationRecord, type ModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { getUndoTaskId, type UndoTaskName } from '#lib/moderation/common/util';
import { minutes } from 'wolfstar-shared';
import { TypeMetadata } from '#utils/moderationConstants';
import { isNullishOrZero } from '@sapphire/utilities';
import { UserError, container } from '@wolfstar/http-framework';
import type { Guild, User } from '@wolfstar/plugin-gateway';
import type { Snowflake } from 'discord-api-types/v10';
import type { ModerationCaseData } from 'wolfstar-database';

/**
 * Represents a moderation manager entry.
 */
export class ModerationManagerEntry<Type extends TypeVariation = TypeVariation> {
	/**
	 * The number of this moderation entry in its guild, `-1` while it is not stored.
	 */
	public readonly id: number;

	/**
	 * The ID of this moderation entry, which no other has: eight characters, a letter first (see `createCaseHash`).
	 * It is empty while the entry is not stored.
	 */
	public readonly hash: string;

	/**
	 * The timestamp when the moderation entry was created.
	 */
	public readonly createdAt: number;

	/**
	 * The duration of the moderation entry since the creation.
	 *
	 * @remarks
	 *
	 * The value can be updated to add or remove the duration.
	 */
	public duration!: number | null;

	/**
	 * The extra data of the moderation entry.
	 */
	public readonly extraData: ExtraDataTypes[Type];

	/**
	 * The guild where the moderation entry was created.
	 */
	public readonly guild: Guild;

	/**
	 * The ID of the moderator who created the moderation entry.
	 */
	public readonly moderatorId: Snowflake;

	/**
	 * The ID of the user who is the target of the moderation entry.
	 */
	public readonly userId: Snowflake;

	/**
	 * The reason of the action in the moderation entry.
	 *
	 * @remarks
	 *
	 * The value can be updated to add or remove the reason.
	 */
	public reason: string | null;

	/**
	 * The message the moderation entry is about, which the moderation log links to and forwards.
	 *
	 * @remarks
	 *
	 * The value can be updated to add or remove the message.
	 */
	public messageReference: ModerationManagerEntry.MessageReference | null;

	/**
	 * The type of the moderation entry.
	 */
	public readonly type: Type;

	/**
	 * The metadata of the moderation entry.
	 *
	 * @remarks
	 *
	 * The metadata is a bitfield that contains the following information:
	 * - `1 << 0`: The moderation entry is an undo action.
	 * - `1 << 1`: The moderation entry is temporary.
	 * - `1 << 3`: The moderation entry is archived.
	 * - `1 << 4`: The moderation entry is completed.
	 * - `1 << 5`: The moderation entry was made by hand in Discord, not through the bot.
	 *
	 * The value can be updated adding or removing any of the aforementioned
	 * flags.
	 */
	public metadata: TypeMetadata;

	#moderator: User | null;
	#user: User | null;
	#cacheExpiresTimeout = Date.now() + minutes(15);

	/**
	 * Constructs a new `ModerationManagerEntry` instance.
	 *
	 * @param data - The data to initialize the entry.
	 */
	public constructor(data: ModerationManagerEntry.Data<Type>) {
		this.id = data.id;
		this.hash = data.hash;
		this.createdAt = data.createdAt;
		this.extraData = data.extraData;
		this.guild = data.guild;
		this.reason = data.reason;
		this.messageReference = data.messageReference;
		this.type = data.type;
		this.metadata = data.metadata;

		this.#setDuration(data.duration);

		if (typeof data.moderator === 'string') {
			this.#moderator = null;
			this.moderatorId = data.moderator;
		} else {
			this.#moderator = data.moderator;
			this.moderatorId = data.moderator.id;
		}

		if (typeof data.user === 'string') {
			this.#user = null;
			this.userId = data.user;
		} else {
			this.#user = data.user;
			this.userId = data.user.id;
		}
	}

	/**
	 * Creates a new instance of `ModerationManagerEntry` with the same property values as the current instance.
	 */
	public clone() {
		return new ModerationManagerEntry(this.toData());
	}

	/**
	 * Updates the moderation entry with the given data.
	 *
	 * @remarks
	 *
	 * This method does not update the database, it only updates the instance
	 * with the given data, and updates the cache expiration time.
	 *
	 * @param data - The data to update the entry.
	 */
	public patch(data: ModerationManagerEntry.UpdateData) {
		if (data.duration !== undefined) this.#setDuration(data.duration);
		if (data.reason !== undefined) this.reason = data.reason;
		if (data.messageReference !== undefined) this.messageReference = data.messageReference;
		if (data.metadata !== undefined) this.metadata = data.metadata;

		this.#cacheExpiresTimeout = Date.now() + minutes(15);
	}

	/**
	 * Fetches the scheduled task for this moderation entry, the job that undoes it when its time is up.
	 *
	 * @returns The job, or `null` when there is none (or no scheduled tasks to look in).
	 */
	public async fetchTask(): Promise<ModerationManagerEntry.ScheduledTask | null> {
		// The scheduled tasks are a plugin of the client, there is none without it:
		if (!('tasks' in container)) return null;
		return (await container.tasks.get<UndoTaskName>(getUndoTaskId(this.guild.id, this.id))) ?? null;
	}

	/**
	 * The timestamp when the moderation entry expires, if any.
	 *
	 * @remarks
	 *
	 * If {@linkcode duration} is `null` or `0`, this property will be `null`.
	 */
	public get expiresTimestamp() {
		return isNullishOrZero(this.duration) ? null : this.createdAt + this.duration;
	}

	/**
	 * Whether the moderation entry is expired.
	 *
	 * @remarks
	 *
	 * If {@linkcode expiresTimestamp} is `null`, this property will always be
	 * `false`.
	 */
	public get expired() {
		const { expiresTimestamp } = this;
		return expiresTimestamp !== null && expiresTimestamp < Date.now();
	}

	/**
	 * Whether the moderation entry is cache expired, after 15 minutes.
	 *
	 * @remarks
	 *
	 * This property is used to determine if the entry should be removed from
	 * the cache, and will be updated to extend the cache life when
	 * {@linkcode patch} is called.
	 */
	public get cacheExpired() {
		return this.#cacheExpiresTimeout < Date.now();
	}

	/**
	 * Checks if the entry is an undo action.
	 */
	public isUndo() {
		return (this.metadata & TypeMetadata.Undo) === TypeMetadata.Undo;
	}

	/**
	 * Checks if the entry is temporary.
	 */
	public isTemporary() {
		return (this.metadata & TypeMetadata.Temporary) === TypeMetadata.Temporary;
	}

	/**
	 * Checks if the entry was recorded from an action made by hand in Discord, not through the bot.
	 */
	public isNative() {
		return (this.metadata & TypeMetadata.Native) === TypeMetadata.Native;
	}

	/**
	 * Checks if the entry is archived.
	 */
	public isArchived() {
		return (this.metadata & TypeMetadata.Archived) === TypeMetadata.Archived;
	}

	/**
	 * Checks if the entry is completed.
	 */
	public isCompleted() {
		return (this.metadata & TypeMetadata.Completed) === TypeMetadata.Completed;
	}

	/**
	 * Fetches the moderator who created the moderation entry.
	 */
	public async fetchModerator() {
		return (this.#moderator ??= await container.gatewayClient.users.fetch(this.moderatorId));
	}

	/**
	 * Fetches the target user of the moderation entry.
	 */
	public async fetchUser() {
		return (this.#user ??= await container.gatewayClient.users.fetch(this.userId));
	}

	/**
	 * Returns a clone of the data for this moderation manager entry.
	 */
	public toData(): ModerationManagerEntry.Data<Type> {
		return {
			id: this.id,
			hash: this.hash,
			createdAt: this.createdAt,
			duration: this.duration,
			extraData: this.extraData,
			guild: this.guild,
			moderator: this.moderatorId,
			user: this.userId,
			reason: this.reason,
			messageReference: this.messageReference,
			type: this.type,
			metadata: this.metadata
		};
	}

	public toJSON() {
		return {
			id: this.id,
			hash: this.hash,
			createdAt: this.createdAt,
			duration: this.duration,
			extraData: this.extraData,
			guildId: this.guild.id,
			moderatorId: this.moderatorId,
			userId: this.userId,
			reason: this.reason,
			messageReference: this.messageReference,
			type: this.type,
			metadata: this.metadata
		};
	}

	#setDuration(duration: bigint | number | null) {
		if (typeof duration === 'bigint') duration = Number(duration);
		if (isNullishOrZero(duration)) {
			this.duration = null;
			this.metadata &= ~TypeMetadata.Temporary;
		} else {
			this.duration = duration;
			this.metadata |= TypeMetadata.Temporary;
		}
	}

	/**
	 * Builds an entry from a row of the table.
	 *
	 * @param stored - What the case holds besides its row (`ModerationCaseData`), when it holds something.
	 */
	public static from(guild: Guild, entity: ModerationRow | ModerationRecord, stored?: Pick<ModerationCaseData, 'extraData' | 'message'> | null) {
		const record = 'action' in entity ? fromModerationRow(entity) : entity;
		if (guild.id !== record.guildId) {
			throw new UserError({ identifier: 'arguments:caseNotInThisGuild', context: { parameter: record.id } });
		}

		return new this({
			id: record.id,
			hash: record.hash,
			createdAt: record.createdAt,
			duration: record.duration,
			// The table stores neither the extra data nor the message, `ModerationCaseData` does:
			extraData: (stored?.extraData ?? null) as any,
			guild,
			moderator: record.moderatorId,
			user: record.userId,
			reason: record.reason,
			messageReference: stored?.message ?? null,
			type: record.type,
			metadata: record.metadata
		});
	}
}

export declare namespace ModerationManagerEntry {
	/**
	 * The job that undoes a moderation entry when its time is up.
	 */
	type ScheduledTask = NonNullable<Awaited<ReturnType<typeof container.tasks.get<UndoTaskName>>>>;

	/**
	 * A message of the guild a moderation entry is about.
	 */
	interface MessageReference {
		channelId: Snowflake;
		messageId: Snowflake;

		/**
		 * The copy of the message that was forwarded to the moderation log before the action was taken, which the case
		 * replies to. It is not set when the message could not be forwarded.
		 */
		forwardedId?: Snowflake;
	}

	interface Data<Type extends TypeVariation = TypeVariation> {
		id: number;
		hash: string;
		createdAt: number;
		duration: bigint | number | null;
		extraData: ExtraData<Type>;
		guild: Guild;
		moderator: User | Snowflake;
		user: User | Snowflake;
		reason: string | null;
		messageReference: MessageReference | null;
		type: Type;
		metadata: TypeMetadata;
	}

	type CreateData<Type extends TypeVariation = TypeVariation> = MakeOptional<
		Omit<Data<Type>, 'id' | 'hash' | 'guild' | 'createdAt'>,
		'duration' | 'messageReference' | 'extraData' | 'metadata' | 'moderator' | 'reason'
	>;
	type UpdateData<Type extends TypeVariation = TypeVariation> = Partial<
		Omit<Data<Type>, 'id' | 'hash' | 'createdAt' | 'extraData' | 'moderator' | 'user' | 'type' | 'guild'>
	>;

	type ExtraData<Type extends TypeVariation = TypeVariation> = ExtraDataTypes[Type];
}

type MakeOptional<Type, OptionalKeys extends keyof Type> = Omit<Type, OptionalKeys> & Partial<Pick<Type, OptionalKeys>>;

interface ExtraDataTypes {
	[TypeVariation.Ban]: Snowflake[] | null;
	[TypeVariation.Kick]: Snowflake[] | null;
	[TypeVariation.Mute]: Snowflake[];
	[TypeVariation.Softban]: Snowflake[] | null;
	[TypeVariation.VoiceKick]: null;
	[TypeVariation.VoiceMute]: null;
	[TypeVariation.Warning]: null;
	[TypeVariation.RestrictedReaction]: null;
	[TypeVariation.RestrictedEmbed]: null;
	[TypeVariation.RestrictedAttachment]: null;
	[TypeVariation.RestrictedVoice]: null;
	[TypeVariation.SetNickname]: { oldName: string | null };
	[TypeVariation.RoleAdd]: { role: Snowflake };
	[TypeVariation.RoleRemove]: { role: Snowflake };
	[TypeVariation.RestrictedEmoji]: null;
	[TypeVariation.Timeout]: null;
	[TypeVariation.Note]: null;
}
