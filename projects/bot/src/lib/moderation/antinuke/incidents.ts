import { resolveOnErrorCodes } from '#common';
import { readSettings } from '#lib/database';
import { formatAntiNukeName, renderAntiNukeIncident, type AntiNukeIncidentView } from '#lib/moderation/antinuke/render';
import { readAntiNukeConfig, resolveAntiNukePolicy } from '#lib/moderation/antinuke/store';
import { createTranslator } from '#lib/structures/commands/utils';
import { claim, claimOnce, hasAnyClaim, releaseClaim } from '#utils/claims';
import { readTimeFormat } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import { fetchT } from '@wolfstar/plugin-i18next';
import type { Guild } from '@wolfstar/plugin-gateway';
import { ComponentType, RESTJSONErrorCodes, type Snowflake } from 'discord-api-types/v10';
import {
	AntiNukeCategories,
	appendAntiNukeIncidentEntries,
	createAntiNukeIncident,
	fetchAntiNukeIncident,
	setAntiNukeIncidentMessage,
	type AntiNukeCategory,
	type AntiNukeIncident,
	type AntiNukeIncidentCreateData,
	type AntiNukeIncidentEntry
} from 'wolfstar-database';

const Root = 'events/anti-nuke';

/**
 * How long the message of an incident waits before it is edited with the actions added meanwhile, in milliseconds: the
 * actions of a nuke come by the dozen, and one edit tells them all.
 */
const EditDelay = 3000;

function getOpenIncidentKey(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory) {
	return `wolfstar:antinuke:incident:${guildId}:${executorId}:${category}`;
}

/**
 * The incidents this process opened, for when Redis is not ready.
 */
const localOpenIncidents = new Map<string, { readonly id: string; readonly expiresAt: number }>();

/**
 * Forgets the open incidents of this process whose window ended, as Redis expires its keys: an incident is only read
 * again when the same executor acts, so one who never does would stay.
 */
function sweepLocalOpenIncidents(now: number) {
	for (const [key, incident] of localOpenIncidents) {
		if (incident.expiresAt <= now) localOpenIncidents.delete(key);
	}
}

/**
 * Remembers the incident opened for who crossed the threshold of a category, for the window of its policy, so the
 * actions they keep making are added to it instead of opening another one.
 */
async function rememberOpenIncident(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory, incidentId: string, window: number) {
	const key = getOpenIncidentKey(guildId, executorId, category);
	const now = Date.now();
	sweepLocalOpenIncidents(now);
	localOpenIncidents.set(key, { id: incidentId, expiresAt: now + window * 1000 });

	const { redis } = container;
	if (redis?.status !== 'ready') return;
	try {
		await redis.set(key, incidentId, 'EX', window);
	} catch (error) {
		container.logger.error(`[AntiNuke] Could not remember incident ${incidentId} of ${guildId} in Redis:`, error);
	}
}

/**
 * The incident open for who crossed the threshold of a category, `null` when there is none.
 */
export async function readOpenAntiNukeIncident(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory): Promise<string | null> {
	const key = getOpenIncidentKey(guildId, executorId, category);
	const { redis } = container;
	if (redis?.status === 'ready') {
		try {
			const id = await redis.get(key);
			if (id !== null) return id;
		} catch (error) {
			container.logger.error(`[AntiNuke] Could not read the open incident of ${executorId} in ${guildId} in Redis:`, error);
		}
	}

	const local = localOpenIncidents.get(key);
	if (local === undefined) return null;
	if (local.expiresAt > Date.now()) return local.id;
	localOpenIncidents.delete(key);
	return null;
}

// Ends automatically if the worker dies while responding, independent of the counting window.
const PendingIncidentLifetime = 120;

function pendingIncidentKey(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory) {
	return `antinuke-pending:${guildId}:${executorId}:${category}`;
}

/** Guards role additions before punishment can produce a member update, until the incident can be queried. */
export function claimPendingAntiNukeIncident(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory): Promise<string | null> {
	return claim(pendingIncidentKey(guildId, executorId, category), PendingIncidentLifetime);
}

export function releasePendingAntiNukeIncident(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory, token: string): Promise<void> {
	return releaseClaim(pendingIncidentKey(guildId, executorId, category), token);
}

/** Whether Anti-Nuke is opening an incident for this member or already has an unresolved one. */
export async function hasUnresolvedAntiNukeIncident(guildId: Snowflake, executorId: Snowflake): Promise<boolean> {
	if (await hasAnyClaim(AntiNukeCategories.map((category) => pendingIncidentKey(guildId, executorId, category)))) return true;

	const incident = await container.prisma.orm.public.AntiNukeIncident.where({
		guildId: BigInt(guildId),
		executorId: BigInt(executorId),
		resolution: null
	}).first();
	return incident !== null;
}

/**
 * Claims the opening of an incident for who crossed the threshold of a category, for the window of its policy: the
 * actions of a nuke reach several processes at once, and only one of them punishes and reports.
 *
 * @returns The token of the claim when this process opens it, to release it with
 * {@linkcode releaseAntiNukeIncidentClaim} when no incident could be recorded; `null` when another one does.
 */
export function claimAntiNukeIncident(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory, window: number): Promise<string | null> {
	return claim(`antinuke:${guildId}:${executorId}:${category}`, window);
}

/**
 * Releases the claim of an incident that could not be recorded, so the next action of the executor tries again instead
 * of being dropped for the rest of the window.
 */
export function releaseAntiNukeIncidentClaim(guildId: Snowflake, executorId: Snowflake, category: AntiNukeCategory, token: string): Promise<void> {
	return releaseClaim(`antinuke:${guildId}:${executorId}:${category}`, token);
}

/**
 * What an incident is opened with, besides what it records.
 */
export interface AntiNukeIncidentReport {
	readonly data: AntiNukeIncidentCreateData;
	readonly bot: boolean;
}

/**
 * Records an incident, and reports it: in `anti-nuke.log-channel` with its buttons and the alert role, and to the owner
 * in a direct message while `anti-nuke.notify-owner` is on.
 *
 * @remarks The punishment is taken before this is called, so a report that fails never holds it back: what fails here
 * is only logged.
 *
 * @param guild - The guild.
 * @param report - What the incident records, and what its message needs.
 * @returns The incident, `null` when it could not be recorded.
 */
export async function openAntiNukeIncident(guild: Guild, report: AntiNukeIncidentReport): Promise<AntiNukeIncident | null> {
	const { data } = report;
	const [{ settings, policies }, guildSettings] = await Promise.all([readAntiNukeConfig(guild.id), readSettings(guild)]);
	const policy = resolveAntiNukePolicy(policies, data.category);

	let incident: AntiNukeIncident;
	try {
		incident = await createAntiNukeIncident(container.prisma, guild.id, data, guildSettings.language);
	} catch (error) {
		container.logger.error(`[AntiNuke] Could not record the incident of ${data.executorId} in ${guild.id}:`, error);
		return null;
	}

	await rememberOpenIncident(guild.id, data.executorId, data.category, incident.id, policy.window);

	const t = createTranslator(await fetchT(guild));
	const timeFormat = await readTimeFormat(guild);
	const view: Omit<AntiNukeIncidentView, 'alertRoleId' | 'buttons'> = {
		incident,
		bot: report.bot,
		count: incident.actionCount,
		window: policy.window,
		duration: policy.duration,
		timeFormat
	};

	const { api } = container.gatewayClient;
	if (settings.antiNukeLogChannel !== null) {
		try {
			const message = await api.channels.createMessage(
				settings.antiNukeLogChannel,
				renderAntiNukeIncident(t, { ...view, alertRoleId: settings.antiNukeAlertRole, buttons: true })
			);
			await setAntiNukeIncidentMessage(container.prisma, incident.id, settings.antiNukeLogChannel, message.id);
			incident = { ...incident, channelId: settings.antiNukeLogChannel, messageId: message.id };
		} catch (error) {
			container.logger.error(`[AntiNuke] Could not send incident ${incident.id} of ${guild.id} to its log channel:`, error);
		}
	} else {
		container.logger.debug(`[AntiNuke] ${guild.id}: incident ${incident.id} has no log channel to go to`);
	}

	if (settings.antiNukeNotifyOwner) await notifyOwner(guild, t, { ...view, incident, alertRoleId: null, buttons: false });
	return incident;
}

async function notifyOwner(guild: Guild, t: ReturnType<typeof createTranslator>, view: AntiNukeIncidentView) {
	const { api } = container.gatewayClient;
	try {
		const channel = await resolveOnErrorCodes(api.users.createDM(guild.ownerId), RESTJSONErrorCodes.CannotSendMessagesToThisUser);
		if (channel === null) {
			container.logger.debug(`[AntiNuke] ${guild.id}: the owner takes no direct messages from the bot`);
			return;
		}

		const body = renderAntiNukeIncident(t, view);
		const intro = { type: ComponentType.TextDisplay as const, content: t(`${Root}:directMessage`, { guild: formatAntiNukeName(guild.name) }) };
		await resolveOnErrorCodes(
			api.channels.createMessage(channel.id, { ...body, components: [intro, ...(body.components ?? [])] }),
			RESTJSONErrorCodes.CannotSendMessagesToThisUser
		);
	} catch (error) {
		container.logger.error(`[AntiNuke] Could not tell the owner of ${guild.id} about incident ${view.incident.id}:`, error);
	}
}

/**
 * Adds an action to the incident open for its executor, and edits the message of the incident a moment later, once for
 * all the actions that came meanwhile.
 *
 * @param guild - The guild.
 * @param incidentId - The incident.
 * @param action - The action, and how many actions it stands for.
 * @param bot - Whether the executor is an app.
 */
export async function appendToAntiNukeIncident(
	guild: Guild,
	incidentId: string,
	action: { readonly entry: AntiNukeIncidentEntry; readonly weight: number },
	bot: boolean
): Promise<void> {
	const incident = await appendAntiNukeIncidentEntries(container.prisma, incidentId, action.entry, action.weight);
	if (incident === null || incident.channelId === null || incident.messageId === null) return;
	if (!(await claimOnce(`antinuke-edit:${incidentId}`, Math.ceil(EditDelay / 1000)))) return;

	setTimeout(() => void refreshAntiNukeIncidentMessage(guild, incidentId, bot), EditDelay).unref();
}

/**
 * Edits the message of an incident to what the incident is now: the actions added, or how it was closed.
 *
 * @param guild - The guild.
 * @param incidentId - The incident.
 * @param bot - Whether the executor is an app, `null` to read it.
 */
export async function refreshAntiNukeIncidentMessage(guild: Guild, incidentId: string, bot: boolean | null = null): Promise<void> {
	try {
		const incident = await fetchAntiNukeIncident(container.prisma.orm, guild.id, incidentId);
		if (incident === null || incident.channelId === null || incident.messageId === null) return;

		const { settings, policies } = await readAntiNukeConfig(guild.id);
		const policy = resolveAntiNukePolicy(policies, incident.category);
		const executorBot = bot ?? (await container.gatewayClient.users.fetch(incident.executorId).catch(() => null))?.bot ?? false;
		const t = createTranslator(await fetchT(guild));
		const body = renderAntiNukeIncident(t, {
			incident,
			bot: executorBot,
			count: incident.actionCount,
			window: policy.window,
			duration: policy.duration,
			alertRoleId: settings.antiNukeAlertRole,
			buttons: true,
			timeFormat: await readTimeFormat(guild)
		});
		// The alert role was pinged when the incident was sent, an edit does not ping it again:
		await container.gatewayClient.api.channels.editMessage(incident.channelId, incident.messageId, { ...body, allowed_mentions: { parse: [] } });
	} catch (error) {
		container.logger.error(`[AntiNuke] Could not edit the message of incident ${incidentId} of ${guild.id}:`, error);
	}
}
