import { dropGuildCaches, forgetGuild, forgetGuildLogWebhooks } from '#lib/guild-cleanup/forget';
import { assertConfirmed, GuildCleanupConfirmationKey, GuildDataRetention, parseConfirmedBefore, planGuildCleanup } from '#lib/guild-cleanup/plan';
import { DiscordAPIError } from '@discordjs/rest';
import { container } from '@wolfstar/http-framework';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import {
	deleteGuildData,
	fetchGuildData,
	fetchGuildRemovals,
	fetchStoredGuildIds,
	forgetGuildRemoval,
	recordMissedGuildRemoval
} from 'wolfstar-database';

// Adapted from `src/tasks/guildCleanup.ts` of Skyra (https://github.com/skyra-project/skyra), Copyright 2019 Skyra
// Project, licensed under the Apache License, Version 2.0. Changed for the gateway, the tasks and the database of WolfStar.

const header = '[GuildCleanup]';

/**
 * How many guilds Discord returns at most in a page of the guilds of the bot.
 */
const GuildPageSize = 200;

/**
 * How many guilds can fail in a run before it stops. When everything fails, asking for every other guild helps nobody,
 * and Discord blocks who makes too many invalid requests.
 */
const FailureLimit = 100;

/**
 * The codes Discord answers with for a guild the bot is not in.
 */
const RemovedCodes: ReadonlyArray<number | string> = [RESTJSONErrorCodes.UnknownGuild, RESTJSONErrorCodes.MissingAccess];

/**
 * Deletes the data of the guilds the bot was removed from at least 30 days ago.
 *
 * @remarks
 *
 * The removals are recorded by the `guildDelete` listener. This also records the ones nobody saw, whose 30 days start
 * here, and forgets the ones of the guilds the bot is in again. A guild counts as removed only when it is missing from
 * both the list Discord returns and the gateway cache, which keeps the guilds that are unavailable. Discord is asked
 * about each guild again while its data is deleted, the last time right before that is final.
 *
 * @throws When Discord does not return the guilds of the bot, when too many guilds are due and nobody confirmed them, or
 * when too many fail. Nothing is deleted in the first two cases.
 */
export async function runGuildCleanup(now = Date.now()): Promise<void> {
	const { logger, prisma } = container;

	// The database is read first: a guild that joins meanwhile is in the list and not among the stored ones.
	const removals = await fetchGuildRemovals(prisma.orm);
	const storedGuildIds = await fetchStoredGuildIds(prisma);
	const presentGuildIds = await fetchPresentGuildIds([...storedGuildIds, ...removals.map((removal) => removal.guildId)]);
	const { returned, missed, due } = planGuildCleanup({ removals, storedGuildIds, presentGuildIds }, now);

	for (const guildId of returned) {
		await forgetGuildRemoval(prisma.orm, guildId);
	}
	for (const guildId of missed) {
		await recordMissedGuildRemoval(prisma.orm, guildId, now);
	}
	logger.info(`${header} ${returned.length} guilds are back, ${missed.length} removals were found out, the data of ${due.length} guilds is due`);

	assertConfirmed(due, parseConfirmedBefore(process.env[GuildCleanupConfirmationKey], now));

	let failed = 0;
	for (const { guildId } of due) {
		try {
			await cleanGuild(guildId, now - GuildDataRetention);
		} catch (error) {
			logger.error(`${header} Could not delete the data of the guild ${guildId}, the next run tries again:`, error);
			if (++failed === FailureLimit) {
				throw new Error(`The cleanup of the guilds stopped after ${failed} failures.`, { cause: error });
			}
		}
	}
}

/**
 * The bot turned out to be in a guild whose data was about to be deleted. Thrown in the transaction, it undoes it.
 */
class GuildReturnedError extends Error {}

async function cleanGuild(guildId: Snowflake, before: number): Promise<void> {
	const { logger, prisma } = container;

	try {
		await deleteRemovedGuild(guildId, before);
	} catch (error) {
		if (!(error instanceof GuildReturnedError)) {
			throw error;
		}
		await forgetGuildRemoval(prisma.orm, guildId);
		logger.info(`${header} Kept the data of the guild ${guildId}: the bot is in it`);
	}
}

/**
 * @throws A {@link GuildReturnedError} when the bot is in the guild, whose data stays.
 */
async function deleteRemovedGuild(guildId: Snowflake, before: number): Promise<void> {
	const { logger, prisma } = container;

	await assertRemovedFromGuild(guildId);

	// What is kept out of the database goes before the deletion is final: when it fails the data and the removal stay, and
	// the next run finds everything it needs to finish. The webhooks ask Discord, so they are not deleted while the
	// transaction waits; the bot makes them again if the guild turns out to be kept.
	const settings = await fetchGuildData(prisma.orm, guildId);
	await forgetGuildLogWebhooks(guildId, settings);
	const deleted = await deleteGuildData(prisma, guildId, before, async (data) => {
		// The `guildCreate` listener waits for this transaction to forget the removal, so a bot that is invited back
		// meanwhile is only found out here. The first check is before Redis is touched, so nothing of the guild is lost, and
		// the second one is for the time the jobs take:
		await assertRemovedFromGuild(guildId);
		await forgetGuild(guildId, data);
		await assertRemovedFromGuild(guildId);
	});
	if (!deleted) {
		logger.info(`${header} Kept the data of the guild ${guildId}: its removal is no longer recorded, or started over`);
		return;
	}

	logger.info(`${header} Deleted the data of the guild ${guildId}`);
	dropGuildCaches(guildId);
}

/**
 * Asks Discord to make sure that the bot is no longer in a guild.
 *
 * @remarks Reading a guild takes no permission, only being in it, so `Missing Access` says the bot is not. The guilds that
 * are asked about are already missing from the list of Discord and from the gateway cache.
 *
 * @throws A {@link GuildReturnedError} when the bot is in it, and the error of Discord for any answer but one of
 * {@link RemovedCodes}, since it does not say.
 */
async function assertRemovedFromGuild(guildId: Snowflake): Promise<void> {
	try {
		await container.gatewayClient.api.guilds.get(guildId);
	} catch (error) {
		if (error instanceof DiscordAPIError && RemovedCodes.includes(error.code)) {
			return;
		}
		throw error;
	}
	throw new GuildReturnedError(`The bot is in the guild ${guildId}.`);
}

/**
 * Reads the guilds the bot is in from Discord, and which of the candidates it does not list the gateway still knows.
 */
async function fetchPresentGuildIds(candidates: ReadonlyArray<Snowflake>): Promise<Set<Snowflake>> {
	const { gatewayClient } = container;
	const present = new Set<Snowflake>();

	let after: Snowflake | undefined;
	while (true) {
		const page = await gatewayClient.api.users.getGuilds({ limit: GuildPageSize, after });
		for (const guild of page) {
			present.add(guild.id);
		}
		// A short page is not taken for the last one, an empty one is:
		const last = page.at(-1);
		if (last === undefined) {
			break;
		}
		after = last.id;
	}

	for (const guildId of candidates) {
		if (!present.has(guildId) && (await gatewayClient.guilds.cache.has(guildId))) {
			present.add(guildId);
		}
	}

	return present;
}
