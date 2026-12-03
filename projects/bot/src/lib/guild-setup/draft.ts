import { randomUUID } from 'node:crypto';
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
	/**
	 * Tells this draft from the ones before it. The Finish button carries it, so a panel left from a draft that was
	 * finished or cancelled cannot write the choices of the one that followed.
	 */
	id: string;
	/** The step on screen, from 1. */
	step: number;
	modules: Record<SetupModule, boolean>;
	moderationChannel: Snowflake | null;
	automodChannel: Snowflake | null;
	eventsChannel: Snowflake | null;
	admin: Snowflake[];
	moderator: Snowflake[];
	muted: Snowflake | null;
	/** The language the bot speaks in the server, as it is stored. */
	language: string;
	/**
	 * What a server that was set up already had when the draft started, `null` for one that never was. Finish writes only
	 * what differs from it, so a draft that waits up to an hour does not put back what another administrator changed since.
	 */
	seed: SetupChoices | null;
}

/**
 * The choices of a draft, without its id, the step and the seed.
 */
export type SetupChoices = Omit<SetupDraft, 'id' | 'step' | 'seed'>;

/**
 * Starts a draft. A server that was never set up starts from the recommended modules, as the dashboard does; one that
 * runs the setup again starts from what it has now.
 *
 * @param settings - The settings of the server as they are now.
 * @param configured - Whether the server has settings stored.
 */
export function createSetupDraft(settings: ReadonlyGuildData, configured: boolean): SetupDraft {
	const choices: SetupChoices = {
		modules: Object.fromEntries(SetupModules.map((key) => [key, configured ? settings[key] : SetupRecommendedModules.includes(key)])) as Record<
			SetupModule,
			boolean
		>,
		moderationChannel: configured ? settings.moderationChannel : null,
		automodChannel: configured ? settings.automodChannel : null,
		eventsChannel: configured ? settings.logsMemberAdd : null,
		admin: configured ? [...settings.rolesAdmin] : [],
		moderator: configured ? [...settings.rolesModerator] : [],
		muted: configured ? settings.rolesMuted : null,
		language: settings.language
	};

	return { id: randomUUID().slice(0, 8), step: 1, ...choices, seed: configured ? structuredClone(choices) : null };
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
 * Whether the setup changes the event log channel of a server that has one, which is what writes the ten keys of the
 * events: the per-event channels of a server stay as they are unless it does.
 */
export function isEventsChannelChanged(draft: SetupDraft): boolean {
	return draft.eventsChannel !== null && draft.eventsChannel !== (draft.seed?.eventsChannel ?? null);
}

/**
 * Whether the setup changes the moderation or the auto-moderation log channel of a server, the only case it writes it.
 */
export function isLogChannelChanged(draft: SetupDraft, field: 'moderationChannel' | 'automodChannel'): boolean {
	return draft[field] !== null && draft[field] !== (draft.seed?.[field] ?? null);
}

function isSameList(a: readonly Snowflake[], b: readonly Snowflake[]): boolean {
	return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The settings a finished setup writes, the same the dashboard's setup writes. A server that was never set up gets every
 * choice. A channel is only written for a module that is on, and an empty choice writes nothing, so it keeps what it has.
 * A server that was set up gets only what the setup changed since it started, so what another administrator changed in
 * the meantime is not put back.
 */
export function getSetupChanges(draft: SetupDraft): Partial<GuildData> {
	const seed = draft.seed ?? null;
	const changes: Partial<GuildData> = {};

	if (seed === null || draft.language !== seed.language) changes.language = draft.language;
	for (const key of SetupModules) {
		if (seed === null || draft.modules[key] !== seed.modules[key]) changes[key] = draft.modules[key];
	}

	if (draft.modules.modulesModeration && isLogChannelChanged(draft, 'moderationChannel') && draft.moderationChannel !== null) {
		changes.moderationChannel = draft.moderationChannel;
	}
	if (draft.modules.modulesAutomod && isLogChannelChanged(draft, 'automodChannel') && draft.automodChannel !== null) {
		changes.automodChannel = draft.automodChannel;
	}
	if (draft.modules.modulesLogs && isEventsChannelChanged(draft) && draft.eventsChannel !== null) {
		for (const key of SetupEventLogKeys) changes[key] = draft.eventsChannel;
	}
	if (draft.admin.length > 0 && (seed === null || !isSameList(draft.admin, seed.admin))) changes.rolesAdmin = draft.admin;
	if (draft.moderator.length > 0 && (seed === null || !isSameList(draft.moderator, seed.moderator))) changes.rolesModerator = draft.moderator;
	if (draft.muted !== null && draft.muted !== seed?.muted) changes.rolesMuted = draft.muted;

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
