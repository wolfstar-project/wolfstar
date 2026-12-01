import { container } from '@wolfstar/http-framework';
import type { Snowflake } from 'discord-api-types/v10';
import type { GuildData, ReadonlyGuildData } from 'wolfstar-database';
import { hours } from 'wolfstar-shared';

/**
 * The steps of the first setup of a server, in order. They are the steps of the setup wizard of the dashboard.
 */
export const SetupSteps = ['modules', 'channels', 'roles', 'language', 'review'] as const;

export type SetupStep = (typeof SetupSteps)[number];

/**
 * The modules the setup asks about, which are the ones the dashboard's setup lists.
 */
export const SetupModules = ['modulesAutomod', 'modulesModeration', 'modulesRoles', 'modulesLogs'] as const;

export type SetupModule = (typeof SetupModules)[number];

/**
 * The modules a server that was never set up starts with switched on; the others stay a choice.
 */
export const SetupRecommendedModules: readonly SetupModule[] = ['modulesAutomod', 'modulesModeration', 'modulesLogs'];

/**
 * The event logs the one "event log" channel of the setup covers: the events most servers want first. The rest, and a
 * channel for each, are set in the settings.
 */
export const SetupEventLogKeys = [
	'logsMemberAdd',
	'logsMemberRemove',
	'logsMessageDelete',
	'logsMessageUpdate',
	'logsRoleCreate',
	'logsRoleUpdate',
	'logsRoleDelete',
	'logsChannelCreate',
	'logsChannelDelete',
	'logsServerUpdate'
] as const satisfies readonly (keyof GuildData)[];

/**
 * How long what an administrator chose waits in Redis for them to come back to the setup.
 */
const SetupDraftSeconds = hours(1) / 1000;

/**
 * What an administrator has chosen so far. Nothing is written until the last step.
 */
export interface SetupDraft {
	/** The step on screen, from 1. */
	step: number;
	modules: Record<SetupModule, boolean>;
	moderationChannel: Snowflake | null;
	automodChannel: Snowflake | null;
	eventsChannel: Snowflake | null;
	/** The event log channel the draft started with: the per-event channels of a server stay as they are unless it changes. */
	eventsSeed: Snowflake | null;
	admin: Snowflake[];
	moderator: Snowflake[];
	muted: Snowflake | null;
	/** The language the bot speaks in the server, as it is stored. */
	language: string;
}

/**
 * Starts a draft. A server that was never set up starts from the recommended modules, as the dashboard does; one that
 * runs the setup again starts from what it has now.
 *
 * @param settings - The settings of the server as they are now.
 * @param configured - Whether the server has settings stored.
 */
export function createSetupDraft(settings: ReadonlyGuildData, configured: boolean): SetupDraft {
	return {
		step: 1,
		modules: Object.fromEntries(SetupModules.map((key) => [key, configured ? settings[key] : SetupRecommendedModules.includes(key)])) as Record<
			SetupModule,
			boolean
		>,
		moderationChannel: configured ? settings.moderationChannel : null,
		automodChannel: configured ? settings.automodChannel : null,
		eventsChannel: configured ? settings.logsMemberAdd : null,
		eventsSeed: configured ? settings.logsMemberAdd : null,
		admin: configured ? [...settings.rolesAdmin] : [],
		moderator: configured ? [...settings.rolesModerator] : [],
		muted: configured ? settings.rolesMuted : null,
		language: settings.language
	};
}

/**
 * The channels the chosen modules post to, so the step asks for those only.
 */
export function getSetupChannelFields(draft: Pick<SetupDraft, 'modules'>) {
	return {
		moderation: draft.modules.modulesModeration,
		automod: draft.modules.modulesAutomod,
		events: draft.modules.modulesLogs
	};
}

/**
 * The settings a finished setup writes, the same the dashboard's setup writes. A channel is only written for a module
 * that is on, and an empty choice writes nothing, so it keeps what it has, and the event log writes its ten keys only when the channel was changed.
 */
export function getSetupChanges(draft: SetupDraft): Partial<GuildData> {
	const changes: Partial<GuildData> = { language: draft.language };

	for (const key of SetupModules) changes[key] = draft.modules[key];

	if (draft.modules.modulesModeration && draft.moderationChannel !== null) changes.moderationChannel = draft.moderationChannel;
	if (draft.modules.modulesAutomod && draft.automodChannel !== null) changes.automodChannel = draft.automodChannel;
	if (draft.modules.modulesLogs && draft.eventsChannel !== null && draft.eventsChannel !== (draft.eventsSeed ?? null)) {
		for (const key of SetupEventLogKeys) changes[key] = draft.eventsChannel;
	}
	if (draft.admin.length > 0) changes.rolesAdmin = draft.admin;
	if (draft.moderator.length > 0) changes.rolesModerator = draft.moderator;
	if (draft.muted !== null) changes.rolesMuted = draft.muted;

	return changes;
}

/**
 * Keeps a step number inside the steps there are.
 */
export function clampSetupStep(step: number): number {
	if (!Number.isFinite(step)) return 1;
	return Math.min(SetupSteps.length, Math.max(1, Math.trunc(step)));
}

function getDraftKey(guildId: Snowflake, ownerId: Snowflake) {
	return `wolfstar:setup:draft:${guildId}:${ownerId}`;
}

/**
 * Keeps a draft in Redis for {@linkcode SetupDraftSeconds}, so it is there for whichever process handles the next click.
 */
export async function saveSetupDraft(guildId: Snowflake, ownerId: Snowflake, draft: SetupDraft): Promise<void> {
	await container.redis.set(getDraftKey(guildId, ownerId), JSON.stringify(draft), 'EX', SetupDraftSeconds);
}

/**
 * Reads the draft an administrator left, `null` when it expired or there is none.
 */
export async function loadSetupDraft(guildId: Snowflake, ownerId: Snowflake): Promise<SetupDraft | null> {
	const raw = await container.redis.get(getDraftKey(guildId, ownerId));
	if (raw === null) return null;

	try {
		const draft = JSON.parse(raw) as SetupDraft;
		return { ...draft, step: clampSetupStep(draft.step) };
	} catch {
		return null;
	}
}

export async function deleteSetupDraft(guildId: Snowflake, ownerId: Snowflake): Promise<void> {
	await container.redis.del(getDraftKey(guildId, ownerId));
}
