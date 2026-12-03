import {
	clampSetupStep,
	createSetupDraft,
	deleteSetupDraft,
	getSetupChannelFields,
	getSetupChanges,
	loadSetupDraft,
	saveSetupDraft,
	SetupEventLogKeys,
	type SetupDraft
} from '#lib/guild-setup/draft';
import { decodeGuildSetupId, encodeGuildSetupId } from '#lib/guild-setup/ids';
import { getLanguageOptions, renderSetupAnnouncement, renderSetupStep, type SetupContext } from '#lib/guild-setup/render';
import type { Translator } from '#lib/structures/commands/utils';
import { ContainerBuilder } from '@discordjs/builders';
import { container } from '@wolfstar/http-framework';
import { ComponentType, type APIContainerComponent } from 'discord-api-types/v10';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

const Guild = '268792781713965056';
const Owner = '268792781713965057';
const Channel = '268792781713965058';
const RoleA = '268792781713965059';
const RoleB = '268792781713965060';
const t: Translator = (key) => key;

function settings(overrides: Partial<ReadonlyGuildData> = {}): ReadonlyGuildData {
	return { ...getDefaultGuildSettings(), id: Guild, ...overrides } as ReadonlyGuildData;
}

function draft(overrides: Partial<SetupDraft> = {}): SetupDraft {
	return { ...createSetupDraft(settings(), false), ...overrides };
}

function context(value: SetupDraft): SetupContext {
	return { t, ownerId: Owner, guildName: 'Wolves', draft: value, languages: ['en-US', 'es-ES', 'it'] };
}

/** Every component of the rendered step, in order, with the containers and sections opened. */
function flatten(value: unknown): { type: ComponentType; custom_id?: string; content?: string; disabled?: boolean }[] {
	if (Array.isArray(value)) return value.flatMap(flatten);
	if (typeof value !== 'object' || value === null) return [];
	const component = value as { components?: unknown; accessory?: unknown };
	return [value as never, ...flatten(component.components), ...flatten(component.accessory)];
}

function render(value: SetupDraft) {
	return flatten(renderSetupStep(context(value)).components);
}

function ids(value: SetupDraft) {
	return render(value)
		.filter((component) => component.custom_id !== undefined)
		.map((component) => decodeGuildSetupId(component.custom_id!.split('.').slice(1))!);
}

describe('the draft', () => {
	test('GIVEN a server that was never set up THEN it starts from the recommended modules and nothing else', () => {
		const created = createSetupDraft(settings({ modulesRoles: true }), false);
		expect(created.modules).toEqual({ modulesAutomod: true, modulesModeration: true, modulesRoles: false, modulesLogs: true });
		expect(created.moderationChannel).toBeNull();
		expect(created.admin).toEqual([]);
		expect(created.step).toBe(1);
	});

	test('GIVEN a server with settings THEN it starts from what the server has', () => {
		const created = createSetupDraft(
			settings({
				modulesAutomod: false,
				modulesRoles: true,
				moderationChannel: Channel,
				logsMemberAdd: Channel,
				rolesAdmin: [RoleA],
				rolesMuted: RoleB,
				language: 'es-ES'
			}),
			true
		);
		expect(created.modules.modulesAutomod).toBe(false);
		expect(created.modules.modulesRoles).toBe(true);
		expect(created.moderationChannel).toBe(Channel);
		expect(created.eventsChannel).toBe(Channel);
		expect(created.admin).toEqual([RoleA]);
		expect(created.muted).toBe(RoleB);
		expect(created.language).toBe('es-ES');
	});

	test('GIVEN a step out of range THEN it is kept inside the steps', () => {
		expect(clampSetupStep(0)).toBe(1);
		expect(clampSetupStep(99)).toBe(5);
		expect(clampSetupStep(2.9)).toBe(2);
		expect(clampSetupStep(Number.NaN)).toBe(1);
	});

	test('GIVEN the modules THEN only the channels of the ones that are on are asked', () => {
		const fields = getSetupChannelFields(
			draft({ modules: { modulesAutomod: false, modulesModeration: true, modulesRoles: false, modulesLogs: false } })
		);
		expect(fields).toEqual({ moderation: true, automod: false, events: false });
	});
});

describe('what a finished setup writes', () => {
	test('GIVEN nothing chosen THEN only the language and the modules are written', () => {
		expect(getSetupChanges(draft())).toEqual({
			language: 'en-US',
			modulesAutomod: true,
			modulesModeration: true,
			modulesRoles: false,
			modulesLogs: true
		});
	});

	test('GIVEN channels and roles THEN they are written, and the event log covers every event of the setup', () => {
		const changes = getSetupChanges(
			draft({ moderationChannel: Channel, automodChannel: Channel, eventsChannel: Channel, admin: [RoleA], moderator: [RoleB], muted: RoleA })
		);
		expect(changes.moderationChannel).toBe(Channel);
		expect(changes.automodChannel).toBe(Channel);
		expect(changes.rolesAdmin).toEqual([RoleA]);
		expect(changes.rolesModerator).toEqual([RoleB]);
		expect(changes.rolesMuted).toBe(RoleA);
		for (const key of SetupEventLogKeys) expect(changes[key]).toBe(Channel);
	});

	test('GIVEN a server with per-event channels THEN going through the setup leaves them, and a new event channel replaces them all', () => {
		const configured = createSetupDraft(settings({ logsMemberAdd: Channel, logsRoleUpdate: RoleA }), true);
		const untouched = getSetupChanges(configured);
		for (const key of SetupEventLogKeys) expect(untouched).not.toHaveProperty(key);

		const changed = getSetupChanges({ ...configured, eventsChannel: RoleB });
		for (const key of SetupEventLogKeys) expect(changed[key]).toBe(RoleB);
	});

	test('GIVEN a choice cleared on a server that had one THEN nothing is written, and the review says unchanged', () => {
		const configured = createSetupDraft(settings({ moderationChannel: Channel, rolesAdmin: [RoleA] }), true);
		const cleared = { ...configured, moderationChannel: null, admin: [] };
		expect(getSetupChanges(cleared)).not.toHaveProperty('moderationChannel');
		expect(getSetupChanges(cleared)).not.toHaveProperty('rolesAdmin');
		expect(
			JSON.stringify(
				flatten(
					renderSetupStep({ ...context({ ...cleared, step: 5 }), t: (key, options) => `${key} ${JSON.stringify(options)}` }).components
				).map((component) => component.content)
			)
		).toContain('commands/setup:unchanged');
	});

	test('GIVEN a server that was set up THEN a draft nobody changed writes nothing, and one that changed a choice writes only that', () => {
		const configured = createSetupDraft(
			settings({ language: 'es-ES', moderationChannel: Channel, rolesAdmin: [RoleA], rolesModerator: [RoleB], rolesMuted: RoleA }),
			true
		);
		expect(getSetupChanges(configured)).toEqual({});

		const edited = {
			...configured,
			language: 'it',
			admin: [RoleB],
			modules: { ...configured.modules, modulesRoles: !configured.modules.modulesRoles }
		};
		expect(getSetupChanges(edited)).toEqual({ language: 'it', rolesAdmin: [RoleB], modulesRoles: edited.modules.modulesRoles });
	});

	test('GIVEN the roles of a server in another order THEN they are the same choice', () => {
		const configured = createSetupDraft(settings({ rolesAdmin: [RoleA, RoleB] }), true);
		expect(getSetupChanges({ ...configured, admin: [RoleB, RoleA] })).not.toHaveProperty('rolesAdmin');
	});

	test('GIVEN a draft kept before it had a seed THEN it is written as a server that was never set up', () => {
		const { seed: _seed, ...old } = draft({ muted: RoleA });
		expect(getSetupChanges(old as never)).toMatchObject({ rolesMuted: RoleA, language: 'en-US' });
	});

	test('GIVEN a channel of a module that is off THEN it is not written', () => {
		const changes = getSetupChanges(
			draft({
				modules: { modulesAutomod: false, modulesModeration: false, modulesRoles: false, modulesLogs: false },
				moderationChannel: Channel,
				automodChannel: Channel,
				eventsChannel: Channel
			})
		);
		expect(changes).not.toHaveProperty('moderationChannel');
		expect(changes).not.toHaveProperty('automodChannel');
		expect(changes).not.toHaveProperty('logsMemberAdd');
	});
});

describe('the roles step', () => {
	test('GIVEN the most roles a server can keep THEN the menu holds all of them as its defaults', () => {
		const roles = Array.from({ length: 25 }, (_, index) => `${268792781713965100n + BigInt(index)}`);
		const menu = render({ ...draft({ admin: roles }), step: 3 }).find(
			(component) => component.custom_id?.includes('roles') && component.custom_id.includes('admin')
		) as { max_values?: number; default_values?: unknown[] } | undefined;
		expect(menu?.max_values).toBe(25);
		expect(menu?.default_values).toHaveLength(25);
	});
});

describe('the custom IDs', () => {
	test('GIVEN an action THEN it comes back the way it went in', () => {
		const customId = encodeGuildSetupId({ sessionId: Owner, verb: 'toggle', extra: 'modulesAutomod' });
		expect(decodeGuildSetupId(customId.split('.').slice(1))).toEqual({ sessionId: Owner, verb: 'toggle', extra: 'modulesAutomod' });
		expect(decodeGuildSetupId(encodeGuildSetupId({ sessionId: Owner, verb: 'refresh', extra: '' }).split('.').slice(1))).toEqual({
			sessionId: Owner,
			verb: 'refresh',
			extra: ''
		});
	});

	test('GIVEN a verb the setup does not know THEN the ID is refused', () => {
		expect(decodeGuildSetupId([Owner, 'explode'])).toBeNull();
		expect(decodeGuildSetupId(null)).toBeNull();
	});
});

describe('the message the bot posts when it joins', () => {
	test('GIVEN a server THEN the button starts the setup of that server', () => {
		const [container] = renderSetupAnnouncement(t, Guild).components as [APIContainerComponent];
		const button = flatten(container).find((component) => component.custom_id !== undefined)!;
		expect(decodeGuildSetupId(button.custom_id!.split('.').slice(1))).toEqual({ sessionId: Guild, verb: 'start', extra: '' });
	});
});

describe('the steps', () => {
	test.each([1, 2, 3, 4, 5])('GIVEN section %i THEN Discord accepts the component structure within its limit', (step) => {
		const message = renderSetupStep(context(draft({ step })));
		for (const component of message.components as APIContainerComponent[]) {
			expect(() => new ContainerBuilder(component).toJSON()).not.toThrow();
		}
		expect(flatten(message.components).length).toBeLessThanOrEqual(40);
	});

	test('GIVEN modules THEN every module has a switch and Review opens the summary', () => {
		const actions = ids(draft());
		expect(actions.filter((action) => action.verb === 'toggle').map((action) => action.extra)).toEqual([
			'modulesAutomod',
			'modulesModeration',
			'modulesRoles',
			'modulesLogs'
		]);
		expect(actions.find((action) => action.verb === 'goto')?.extra).toBe('5');
		expect(actions.some((action) => action.verb === 'finish')).toBe(false);
	});

	test.each([1, 2, 3, 4, 5])('GIVEN section %i THEN the menu shows all sections and selects the current one', (step) => {
		const menu = render(draft({ step })).find((component) => component.custom_id?.endsWith('.section')) as
			| { options: { value: string; default?: boolean }[] }
			| undefined;
		expect(menu?.options.map((option) => option.value)).toEqual(['modules', 'channels', 'roles', 'language', 'review']);
		expect(menu?.options.filter((option) => option.default).map((option) => option.value)).toEqual([
			['modules', 'channels', 'roles', 'language', 'review'][step - 1]
		]);
	});

	test('GIVEN the channels step THEN a menu is shown for each module that is on', () => {
		const channels = ids(draft({ step: 2 })).filter((action) => action.verb === 'channel');
		expect(channels.map((action) => action.extra)).toEqual(['moderation', 'automod', 'events']);

		const some = draft({ step: 2, modules: { modulesAutomod: false, modulesModeration: true, modulesRoles: false, modulesLogs: false } });
		expect(
			ids(some)
				.filter((action) => action.verb === 'channel')
				.map((action) => action.extra)
		).toEqual(['moderation']);
	});

	test('GIVEN a channel chosen THEN its menu shows it', () => {
		const step = renderSetupStep(context(draft({ step: 2, moderationChannel: Channel })));
		const rows = flatten(step.components).length;
		expect(rows).toBeGreaterThan(0);
		expect(JSON.stringify(step)).toContain(`"default_values":[{"id":"${Channel}","type":"channel"}]`);
	});

	test('GIVEN the roles step THEN there are menus for the administrator, moderator and muted roles', () => {
		expect(
			ids(draft({ step: 3 }))
				.filter((action) => action.verb === 'roles')
				.map((action) => action.extra)
		).toEqual(['admin', 'moderator', 'muted']);
	});

	test('GIVEN the language step THEN the language of the server is first and chosen', () => {
		expect(getLanguageOptions(['en-US', 'es-ES', 'it'], 'it')).toEqual(['it', 'en-US', 'es-ES']);
		expect(
			getLanguageOptions(
				Array.from({ length: 40 }, (_, index) => `l${index}`),
				'l39'
			)
		).toHaveLength(25);
		expect(ids(draft({ step: 4 })).some((action) => action.verb === 'language')).toBe(true);
	});

	test('GIVEN the review THEN each summary opens its section and Finish saves the current draft', () => {
		const review = draft({ step: 5 });
		const actions = ids(review);
		expect(actions.filter((action) => action.verb === 'goto').map((action) => action.extra)).toEqual(['1', '2', '3', '4']);
		expect(actions.find((action) => action.verb === 'finish')?.extra).toBe(review.id);
	});

	test('GIVEN a notice THEN it is the first line of the step', () => {
		const step = renderSetupStep({ ...context(draft({ step: 2 })), notice: 'nope' });
		const [first] = (step.components![0] as APIContainerComponent).components;
		expect((first as { content: string }).content).toContain('nope');
	});
});

describe('the draft in Redis', () => {
	const store = new Map<string, { value: string; ttl: number }>();
	let previous: unknown;

	beforeAll(() => {
		previous = (container as any).redis;
		(container as any).redis = {
			set: async (key: string, value: string, _ex: string, ttl: number) => void store.set(key, { value, ttl }),
			get: async (key: string) => store.get(key)?.value ?? null,
			del: async (key: string) => void store.delete(key)
		};
	});

	afterAll(() => {
		(container as any).redis = previous;
	});

	test('GIVEN a saved draft THEN the next click finds it, for an hour, and it is gone once deleted', async () => {
		await saveSetupDraft(Guild, Owner, draft({ step: 3, muted: RoleA }));
		expect([...store.values()][0]!.ttl).toBe(3600);
		expect(await loadSetupDraft(Guild, Owner)).toMatchObject({ step: 3, muted: RoleA });

		await deleteSetupDraft(Guild, Owner);
		expect(await loadSetupDraft(Guild, Owner)).toBeNull();
	});

	test('GIVEN what is not a draft THEN nothing is loaded', async () => {
		store.set(`wolfstar:setup:draft:${Guild}:${Owner}`, { value: '{', ttl: 1 });
		expect(await loadSetupDraft(Guild, Owner)).toBeNull();
	});
});
