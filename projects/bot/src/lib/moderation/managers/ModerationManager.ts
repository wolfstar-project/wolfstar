import { readSettings } from '#lib/database/settings';
import type { GuildTextBasedChannel } from '#lib/moderation/managers/LoggerManager';
import { ModerationManagerEntry } from '#lib/moderation/managers/ModerationManagerEntry';
import { toModerationRow } from '#lib/moderation/managers/ModerationRecord';
import { broadcastShardMessage } from '#lib/sharder/messages';
import { SortedCollection } from '#lib/structures/data';
import { Events } from '#lib/types';
import { createReferPromise, floatPromise, type ReferredPromise } from '#common';
import { desc, minutes, orMix, seconds, type BooleanFn } from 'wolfstar-shared';
import { withSharedLock } from '#utils/locks';
import { TypeMetadata, TypeVariation } from '#utils/moderationConstants';
import { AsyncQueue } from '@sapphire/async-queue';
import { isNullish } from '@sapphire/utilities';
import { UserError, container } from '@wolfstar/http-framework';
import type { Guild } from '@wolfstar/plugin-gateway';
import type { Snowflake } from 'discord-api-types/v10';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	createCaseHash,
	isCaseHashClash,
	clearModerationCaseData,
	deleteModerationCaseData,
	deleteModerationCaseEdits,
	fetchModerationCaseData,
	fetchModerationCasesData,
	setModerationCaseData
} from 'wolfstar-database';

enum CacheActions {
	None,
	Insert
}

/**
 * How long a lock of a moderation action is kept in Redis at most, should the process that took it die before releasing
 * it, how long another process waits for the locks of a guild, and how often it looks.
 */
const SharedLockDuration = seconds(30);
const SharedLockWait = seconds(10);
const SharedLockInterval = 50;

/**
 * How many of the latest cases of a user are read from the database to find a recent one.
 */
const RecentCasesLimit = 5;

/**
 * How many IDs are made for a case that clashes with the ID of another one before the write is given up. A clash takes
 * one in some billions, so the second one is as good as certain.
 */
const MaximumHashAttempts = 5;

export class ModerationManager {
	/**
	 * The Guild instance that manages this manager
	 */
	public readonly guild: Guild;

	/**
	 * The cache of the moderation entries, sorted by their case ID in
	 * descending order.
	 */
	#cache = new SortedCollection<number, ModerationManagerEntry>(undefined, desc);

	/**
	 * How many times the cache was forgotten, so a read that started before the last one does not fill it again.
	 */
	#generation = 0;

	/**
	 * A queue for save tasks, prevents case_id duplication
	 */
	readonly #saveQueue = new AsyncQueue();

	/**
	 * The latest moderation case ID.
	 */
	#latest: number | null = null;

	/**
	 * The amount of moderation cases in the database.
	 */
	#count: number | null = null;

	/**
	 * The timer that sweeps this manager's entries
	 */
	#timer: NodeJS.Timeout | null = null;

	/**
	 * The promise to wait for tasks to complete
	 */
	readonly #locks: ReferredPromise<void>[] = [];

	get #table() {
		return container.prisma.orm.public.ModerationAction;
	}

	get #guildId() {
		return BigInt(this.guild.id);
	}

	public constructor(guild: Guild) {
		this.guild = guild;
	}

	/**
	 * The channel where messages have to be sent.
	 */
	public async fetchChannel() {
		const settings = await readSettings(this.guild);
		const channelId = settings.moderationChannel;
		if (isNullish(channelId)) return null;
		const channel = await container.gatewayClient.channels.cache.get(channelId);
		if (isNullish(channel) || !('send' in channel) || !('guildId' in channel) || channel.guildId !== this.guild.id) return null;
		return channel as GuildTextBasedChannel;
	}

	/**
	 * Retrieves the latest recent cached entry for a given user created in the last 30 seconds.
	 *
	 * @param userId - The ID of the user.
	 * @returns The latest recent cached entry for the user, or `null` if no entry is found.
	 */
	public getLatestRecentCachedEntryForUser(userId: string) {
		const minimumTime = Date.now() - seconds(30);
		for (const entry of this.#cache.values()) {
			if (entry.userId !== userId) continue;
			if (entry.createdAt < minimumTime) break;
			return entry;
		}

		return null;
	}

	/**
	 * Retrieves the latest recent entry for a given user created in the last 30 seconds, from the cache or, when this
	 * process has not seen it, from the database.
	 *
	 * @remarks
	 *
	 * The cache is of this process: a case made by a command on the gateway is not in the cache of the worker that
	 * handles the event it causes, but it is in the database.
	 *
	 * @param userId - The ID of the user.
	 * @returns The latest recent entry for the user, or `null` if no entry is found.
	 */
	public async fetchLatestRecentEntryForUser(userId: string) {
		const cached = this.getLatestRecentCachedEntryForUser(userId);
		if (cached !== null) return cached;

		const minimumTime = Date.now() - seconds(30);
		const entries = await this.#fetchLatestEntriesForUser(userId);
		return entries.find((entry) => entry.createdAt >= minimumTime) ?? null;
	}

	/**
	 * Checks, in the cache and in the database, if a moderation entry has been created for a given type and user within
	 * the last minute, see {@linkcode checkSimilarEntryHasBeenCreated}.
	 *
	 * @param type - The type of moderation action.
	 * @param userId - The ID of the user.
	 * @returns A boolean indicating whether a moderation entry has been created.
	 */
	public async hasSimilarEntryBeenCreated(type: TypeVariation, userId: Snowflake) {
		if (this.checkSimilarEntryHasBeenCreated(type, userId)) return true;

		const minimumTime = Date.now() - minutes(1);
		const entries = await this.#fetchLatestEntriesForUser(userId);
		return entries.some((entry) => entry.createdAt >= minimumTime && ModerationManager.#isSimilar(type, entry.type));
	}

	public create<Type extends TypeVariation = TypeVariation>(data: ModerationManager.CreateData<Type>): ModerationManager.Entry<Type> {
		return new ModerationManagerEntry({
			id: -1,
			hash: '',
			createdAt: -1,
			...data,
			duration: data.duration ?? null,
			extraData: data.extraData ?? (null as ModerationManager.ExtraData<Type>),
			guild: this.guild,
			moderator: data.moderator ?? process.env.CLIENT_ID,
			reason: data.reason ?? null,
			messageReference: data.messageReference ?? null,
			metadata: data.metadata ?? TypeMetadata.None
		});
	}

	public async insert(data: ModerationManager.Entry): Promise<ModerationManager.Entry> {
		await this.#saveQueue.wait();

		try {
			// The queue is of this process: another shard, or the API, may write a case of the guild at the same time,
			// or may have written one since the latest ID was cached. The number is taken under a shared lock, from
			// what the database has, so two cases never get the same one:
			return await withSharedLock(`moderation-cases:${this.guild.id}`, async () => {
				this.#latest = null;
				const id = (await this.getCurrentId()) + 1;
				const createdAt = Date.now();
				await this.#ensureGuild();
				for (let attempt = 1; ; attempt++) {
					const entry = new ModerationManagerEntry({ ...data.toData(), id, hash: createCaseHash(), createdAt });
					try {
						await this.#performInsert(entry);
					} catch (error) {
						// The ID is random and unique among every case: the odd clash is solved with another one.
						if (attempt < MaximumHashAttempts && isCaseHashClash(error)) continue;
						throw error;
					}

					return this.#addToCache(entry, CacheActions.Insert);
				}
			});
		} finally {
			this.#saveQueue.shift();
		}
	}

	/**
	 * Edits a moderation entry.
	 *
	 * @param entryOrId - The entry or ID of the moderation entry to edit.
	 * @param data - The updated data for the moderation entry.
	 * @returns The updated moderation entry.
	 */
	public async edit(entryOrId: ModerationManager.EntryResolvable, data: ModerationManager.UpdateData) {
		const entry = await this.#resolveEntry(entryOrId);
		return this.#performUpdate(entry, data);
	}

	/**
	 * Edits the {@linkcode ModerationManagerEntry.metadata} field from a moderation entry to set
	 * {@linkcode TypeMetadata.Archived}.
	 *
	 * @param entryOrId - The moderation entry or its ID.
	 * @returns The updated moderation entry.
	 */
	public async archive(entryOrId: ModerationManager.EntryResolvable) {
		const entry = await this.#resolveEntry(entryOrId);
		if (entry.isArchived()) return entry;
		return this.#performUpdate(entry, { metadata: entry.metadata | TypeMetadata.Archived });
	}

	/**
	 * Edits the {@linkcode ModerationManagerEntry.metadata} field from a moderation entry to set
	 * {@linkcode TypeMetadata.Completed}.
	 *
	 * @param entryOrId - The moderation entry or its ID.
	 * @returns The updated moderation entry.
	 */
	public async complete(entryOrId: ModerationManager.EntryResolvable) {
		const entry = await this.#resolveEntry(entryOrId);
		if (entry.isCompleted()) return entry;
		return this.#performUpdate(entry, { metadata: entry.metadata | TypeMetadata.Completed });
	}

	/**
	 * Deletes a moderation entry.
	 *
	 * @param entryOrId - The moderation entry or its ID to delete.
	 * @returns The deleted moderation entry.
	 */
	public async delete(entryOrId: ModerationManager.EntryResolvable) {
		const entry = await this.#resolveEntry(entryOrId);

		// Delete the task if it exists
		const task = await entry.fetchTask();
		if (task) await task.remove();

		// Delete the entry from the DB and the cache
		await this.#table.where({ id: entry.id, guildId: this.#guildId }).deleteAndCount();
		await deleteModerationCaseData(container.prisma, this.guild.id, entry.id);
		await deleteModerationCaseEdits(container.prisma, this.guild.id, entry.id);
		this.#cache.delete(entry.id);
		this.#announceChange();

		return entry;
	}

	/**
	 * Fetches a moderation entry from the cache or the database.
	 *
	 * @remarks
	 *
	 * If the entry is not found, it returns null.
	 *
	 * @param id - The ID of the moderation entry to fetch.
	 * @returns The fetched moderation entry, or `null` if it was not found.
	 */
	public async fetch(id: number): Promise<ModerationManager.Entry | null>;
	/**
	 * Fetches multiple moderation entries from the cache or the database.
	 *
	 * @param options - The options to fetch the moderation entries.
	 * @returns The fetched moderation entries, sorted by
	 * {@link ModerationManagerEntry.id} in descending order.
	 */
	public async fetch(options?: ModerationManager.FetchOptions): Promise<SortedCollection<number, ModerationManager.Entry>>;
	public async fetch(
		options: number | ModerationManager.FetchOptions = {}
	): Promise<ModerationManager.Entry | SortedCollection<number, ModerationManager.Entry> | null> {
		// Case number
		if (typeof options === 'number') {
			return this.#getSingle(options) ?? this.#cacheRead(() => this.#fetchSingle(options));
		}

		if (options.moderatorId || options.userId) {
			return this.#count === this.#cache.size //
				? this.#getMany(options)
				: this.#cacheReadMany(() => this.#fetchMany(options));
		}

		if (this.#count !== this.#cache.size) {
			return this.#cacheReadMany(() => this.#fetchAll());
		}

		return this.#cache;
	}

	/**
	 * Fetches a moderation entry of this guild by its ID, the hash, from the cache or the database.
	 *
	 * @param hash - The ID of the moderation entry, in any case.
	 * @returns The entry, or `null` when this guild has no case with it.
	 */
	public async fetchByHash(hash: string): Promise<ModerationManager.Entry | null> {
		const wanted = hash.toLowerCase();
		for (const entry of this.#cache.values()) {
			if (entry.hash === wanted) return entry;
		}

		const row = await this.#table.where({ hash: wanted, guildId: this.#guildId }).first();
		if (!row) return null;

		// The cache may hold the case of this number, read before it had the entry in it:
		return this.#getSingle(row.id) ?? this.#cacheRead(() => this.#fetchSingle(row.id));
	}

	/**
	 * Reads a moderation entry from the database again, past the cache, and caches what it read.
	 *
	 * @remarks Each process caches the entries it read, so the one in the cache may be older than an edit another
	 * process made. What writes an entry back under the lock of its case reads it with this first.
	 *
	 * @param id - The case number.
	 * @returns The entry, `null` when it does not exist anymore.
	 */
	public async refetch(id: number): Promise<ModerationManager.Entry | null> {
		const entry = await this.#cacheRead(() => this.#fetchSingle(id));
		if (entry === null) this.#cache.delete(id);
		return entry;
	}

	/**
	 * Drops the entries this process cached, and what it knows of their number: another process changed a case.
	 */
	public forget() {
		// A new collection and not an empty one: `fetch` gives it to callers that may still be reading it.
		this.#cache = new SortedCollection<number, ModerationManagerEntry>(undefined, desc);
		this.#generation++;
		this.#stopSweeping();
		this.#count = null;
		this.#latest = null;
	}

	public async getCurrentId(): Promise<number> {
		if (this.#latest === null) {
			const result = await this.#table.where({ guildId: this.#guildId }).aggregate((aggregate) => ({
				count: aggregate.count(),
				latest: aggregate.max('id')
			}));

			this.#count = result.count;
			this.#latest = result.latest ?? 0;
		}

		return this.#latest;
	}

	public createLock() {
		// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
		const lock = createReferPromise<void>();
		this.#locks.push(lock);
		const releaseShared = this.#takeSharedLock();
		floatPromise(
			lock.promise.finally(async () => {
				this.#locks.splice(this.#locks.indexOf(lock), 1);
				await releaseShared();
			})
		);

		return () => lock.resolve();
	}

	public releaseLock() {
		for (const lock of this.#locks) lock.resolve();
	}

	/**
	 * Waits for the moderation actions that are being made in the guild, by this process and by the others (the
	 * gateway makes a case that a worker reads the event of).
	 */
	public async waitLock() {
		await Promise.all(this.#locks.map((lock) => lock.promise));
		await this.#waitSharedLocks();
	}

	/**
	 * Checks if a moderation entry has been created for a given type and user
	 * within the last minute.
	 *
	 * @remarks
	 *
	 * This is useful to prevent duplicate moderation entries from being created
	 * when a user is banned, unbanned, or softbanned multiple times in a short.
	 *
	 * @param type - The type of moderation action.
	 * @param userId - The ID of the user.
	 * @returns A boolean indicating whether a moderation entry has been created.
	 */
	public checkSimilarEntryHasBeenCreated(type: TypeVariation, userId: Snowflake) {
		const minimumTime = Date.now() - minutes(1);
		for (const entry of this.#cache.values()) {
			// If it's not the same user target or if it's at least 1 minute old, skip:
			if (userId !== entry.userId || entry.createdAt < minimumTime) continue;

			if (ModerationManager.#isSimilar(type, entry.type)) return true;
		}

		// No similar entry has been created in the last minute:
		return false;
	}

	/**
	 * Whether a case of a type makes a new one of another type a duplicate: one with the same type, or a softban for a
	 * ban or an unban.
	 */
	static #isSimilar(type: TypeVariation, existing: TypeVariation) {
		return type === existing || (type === TypeVariation.Ban && existing === TypeVariation.Softban);
	}

	/**
	 * Registers the lock in Redis, where the other processes see it.
	 *
	 * @returns The function that removes it, which never throws.
	 */
	#takeSharedLock(): () => Promise<void> {
		const { redis } = container;
		if (redis?.status !== 'ready') return async () => {};

		const key = this.#sharedLockKey;
		const member = randomUUID();
		const registered = redis
			.zadd(key, Date.now() + SharedLockDuration, member)
			.then(() => true)
			.catch((error: unknown) => {
				container.logger.error(`[MODERATION] Could not register a lock of ${this.guild.id}:`, error);
				return false;
			});

		return async () => {
			if (!(await registered)) return;
			await redis
				.zrem(key, member)
				.catch((error: unknown) => container.logger.error(`[MODERATION] Could not release a lock of ${this.guild.id}:`, error));
		};
	}

	/**
	 * Waits until no process holds a lock of the guild in Redis. A lock that was not released in time (its process died)
	 * is not waited for, and neither is a Redis that does not answer.
	 */
	async #waitSharedLocks() {
		const { redis } = container;
		if (redis?.status !== 'ready') return;

		const key = this.#sharedLockKey;
		const deadline = Date.now() + SharedLockWait;
		try {
			while (true) {
				await redis.zremrangebyscore(key, '-inf', Date.now());
				if ((await redis.zcard(key)) === 0 || Date.now() >= deadline) return;
				await sleep(SharedLockInterval);
			}
		} catch (error) {
			container.logger.error(`[MODERATION] Could not wait for the locks of ${this.guild.id}:`, error);
		}
	}

	get #sharedLockKey() {
		return `wolfstar:moderation-locks:${this.guild.id}`;
	}

	/**
	 * The latest cases of a user, from the database, without caching them: they miss the data the table has no column for.
	 */
	async #fetchLatestEntriesForUser(userId: Snowflake) {
		const rows = await this.#table
			.where({ guildId: this.#guildId, targetId: BigInt(userId) })
			.orderBy((row) => row.id.desc())
			.limit(RecentCasesLimit)
			.all();
		return rows.map((row) => ModerationManagerEntry.from(this.guild, row));
	}

	#addToCache(entry: ModerationManagerEntry | null, type: CacheActions): ModerationManagerEntry;
	#addToCache(entries: ModerationManagerEntry[], type: CacheActions): SortedCollection<number, ModerationManagerEntry>;
	#addToCache(
		entries: ModerationManagerEntry | ModerationManagerEntry[] | null,
		type: CacheActions
	): SortedCollection<number, ModerationManagerEntry> | ModerationManagerEntry | null {
		if (!entries) return null;

		const parsedEntries = Array.isArray(entries) ? entries : [entries];

		for (const entry of parsedEntries) {
			this.#cache.set(entry.id, entry);
		}

		if (type === CacheActions.Insert) {
			// They are not known when another process changed a case while this one was written:
			if (this.#count !== null) this.#count += parsedEntries.length;
			if (this.#latest !== null) this.#latest += parsedEntries.length;
		}

		if (!this.#timer) {
			this.#timer = setInterval(() => {
				this.#cache.sweep((value) => value.cacheExpired);
				if (!this.#cache.size) this.#stopSweeping();
			}, seconds(30));
		}

		return Array.isArray(entries)
			? new SortedCollection(
					entries.map((entry) => [entry.id, entry]),
					desc
				)
			: entries;
	}

	#stopSweeping() {
		if (this.#timer) clearInterval(this.#timer);
		this.#timer = null;
	}

	/**
	 * Reads an entry from the database and caches it, unless the cache was forgotten meanwhile: what was read may be older
	 * than the change it was forgotten for.
	 */
	async #cacheRead(read: () => Promise<ModerationManagerEntry | null>): Promise<ModerationManagerEntry | null> {
		const generation = this.#generation;
		const entry = await read();
		return entry === null || generation !== this.#generation ? entry : this.#addToCache(entry, CacheActions.None);
	}

	/**
	 * The same for several entries, which are returned in a collection of their own.
	 */
	async #cacheReadMany(read: () => Promise<ModerationManagerEntry[]>): Promise<SortedCollection<number, ModerationManagerEntry>> {
		const generation = this.#generation;
		const entries = await read();
		if (generation === this.#generation) return this.#addToCache(entries, CacheActions.None);
		return new SortedCollection(
			entries.map((entry) => [entry.id, entry]),
			desc
		);
	}

	async #resolveEntry(entryOrId: ModerationManager.EntryResolvable) {
		if (typeof entryOrId === 'number') {
			const entry = await this.fetch(entryOrId);
			if (isNullish(entry)) {
				throw new UserError({ identifier: 'arguments:caseUnknownEntry', context: { parameter: entryOrId } });
			}

			return entry;
		}

		if (entryOrId.guild.id !== this.guild.id) {
			throw new UserError({ identifier: 'arguments:caseNotInThisGuild', context: { parameter: entryOrId.id } });
		}

		return entryOrId;
	}

	#getSingle(id: number): ModerationManagerEntry | null {
		return this.#cache.get(id) ?? null;
	}

	async #fetchSingle(id: number): Promise<ModerationManagerEntry | null> {
		const row = await this.#table.where({ id, guildId: this.#guildId }).first();
		if (!row) return null;

		return ModerationManagerEntry.from(this.guild, row, await fetchModerationCaseData(container.prisma.orm, this.guild.id, id));
	}

	#getMany(options: ModerationManager.FetchOptions): SortedCollection<number, ModerationManagerEntry> {
		const fns: BooleanFn<[ModerationManagerEntry]>[] = [];
		if (options.userId) fns.push((entry) => entry.userId === options.userId);
		if (options.moderatorId) fns.push((entry) => entry.moderatorId === options.moderatorId);

		const fn = orMix(...fns);
		return this.#cache.filter((entry) => fn(entry));
	}

	async #fetchMany(options: ModerationManager.FetchOptions): Promise<ModerationManagerEntry[]> {
		let collection = this.#table.where({ guildId: this.#guildId });
		if (options.moderatorId) collection = collection.where({ moderatorId: BigInt(options.moderatorId) });
		if (options.userId) collection = collection.where({ targetId: BigInt(options.userId) });

		const rows = await collection.all();
		const stored = await fetchModerationCasesData(container.prisma.orm, this.guild.id);
		return rows.map((row) => ModerationManagerEntry.from(this.guild, row, stored.get(row.id)));
	}

	async #fetchAll(): Promise<ModerationManagerEntry[]> {
		const rows = await this.#table.where({ guildId: this.#guildId }).all();
		const stored = await fetchModerationCasesData(container.prisma.orm, this.guild.id);
		return rows.map((row) => ModerationManagerEntry.from(this.guild, row, stored.get(row.id)));
	}

	/**
	 * Creates the `Guild` row a case references when the guild has none yet: a server that never changed a setting has
	 * no row, and its first case would be refused after the action was already taken in Discord.
	 */
	async #ensureGuild() {
		const id = this.#guildId;
		await container.prisma.orm.public.Guild.upsert({ create: { id, language: 'en-US' }, update: { id } });
	}

	async #performInsert(entry: ModerationManager.Entry) {
		await this.#table.create(toModerationRow(entry.toJSON()));
		await this.#storeCaseData(entry);
		this.#announceChange();

		container.client.emit(Events.ModerationEntryAdd, entry);
		return entry;
	}

	async #performUpdate(entry: ModerationManager.Entry, data: ModerationManager.UpdateData) {
		const count = await this.#table.where({ id: entry.id, guildId: this.#guildId }).updateAndCount(this.#toUpdateRow(entry, data));
		if (count === 0) return entry;

		const clone = entry.clone();
		entry.patch(data);
		if (data.messageReference !== undefined) await this.#storeCaseData(entry);
		this.#announceChange();
		container.client.emit(Events.ModerationEntryEdit, clone, entry);

		return entry;
	}

	/**
	 * Tells the other processes, which cache the cases they read, that one changed.
	 */
	#announceChange() {
		broadcastShardMessage({ type: 'moderationCasesUpdate', guildId: this.guild.id });
	}

	/**
	 * Stores what the table of the cases has no column for, the extra data of the entry and the message it is about, so
	 * a case read after a restart still restores the roles a mute took away and links to its message.
	 *
	 * @remarks A case is not lost for it: a failure is logged, and the entry keeps what it holds while it is cached.
	 */
	async #storeCaseData(entry: ModerationManager.Entry) {
		const reference = entry.messageReference;
		const extraData = (entry.extraData ?? null) as unknown;
		const hasExtraData = Array.isArray(extraData) ? extraData.length > 0 : extraData !== null;

		try {
			if (!hasExtraData && reference === null) {
				// The note of the moderators and the proof of the case stay, they are not of the entry:
				await clearModerationCaseData(container.prisma, this.guild.id, entry.id);
				return;
			}

			await setModerationCaseData(container.prisma, this.guild.id, entry.id, {
				extraData: hasExtraData ? extraData : null,
				message: reference === null ? null : { channelId: reference.channelId, messageId: reference.messageId }
			});
		} catch (error) {
			container.logger.error(`[MODERATION] Could not store the data of case ${entry.id} of ${this.guild.id}:`, error);
		}
	}

	/**
	 * Converts the update data into the columns of the table that changed.
	 *
	 * @remarks
	 *
	 * The duration and the metadata are encoded together with the type of the
	 * entry, which is why the entry is required.
	 */
	#toUpdateRow(entry: ModerationManager.Entry, data: ModerationManager.UpdateData) {
		const patched = entry.clone();
		patched.patch(data);

		const row = toModerationRow(patched.toJSON());
		return {
			...(data.reason === undefined ? {} : { reason: row.reason }),
			...(data.duration === undefined ? {} : { duration: row.duration }),
			...(data.metadata === undefined && data.duration === undefined ? {} : { metadata: row.metadata, action: row.action })
		};
	}
}

export declare namespace ModerationManager {
	interface FetchOptions {
		userId?: Snowflake;
		moderatorId?: Snowflake;
	}

	type Entry<Type extends TypeVariation = TypeVariation> = Readonly<ModerationManagerEntry<Type>>;
	type EntryResolvable<Type extends TypeVariation = TypeVariation> = Entry<Type> | number;

	type CreateData<Type extends TypeVariation = TypeVariation> = ModerationManagerEntry.CreateData<Type>;
	type UpdateData<Type extends TypeVariation = TypeVariation> = ModerationManagerEntry.UpdateData<Type>;

	type ExtraData<Type extends TypeVariation = TypeVariation> = ModerationManagerEntry.ExtraData<Type>;
}
