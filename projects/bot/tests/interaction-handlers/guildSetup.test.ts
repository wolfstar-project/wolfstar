import { applySetup, findSetupChannelProblem } from '#lib/guild-setup/apply';
import { removeSetupCommand } from '#lib/guild-setup/command';
import { loadSetupDraft, saveSetupDraft } from '#lib/guild-setup/draft';
import { encodeGuildSetupId, type GuildSetupVerb } from '#lib/guild-setup/ids';
import { canManageServerSettingsFrom } from '#lib/structures/commands/permissions';
import { UserInteractionHandler } from '#root/interaction-handlers/guildSetup';
import { container } from '@wolfstar/http-framework';
import { MessageFlags } from 'discord-api-types/v10';
import { getDefaultGuildSettings } from 'wolfstar-database';
import { withSharedLock } from '#utils/locks';
import { messageText } from '../mocks/status';

vi.mock('#lib/database', () => ({
	readSettings: vi.fn(async () => ({ ...getDefaultGuildSettings(), id: '254360814063058944' })),
	hasGuildSettings: vi.fn(async () => false)
}));
vi.mock('#lib/guild-setup/command', () => ({ removeSetupCommand: vi.fn(async () => true) }));
vi.mock('#utils/locks', async (importOriginal) => {
	const original = await importOriginal<typeof import('#utils/locks')>();
	return { ...original, withSharedLock: vi.fn(original.withSharedLock) };
});
vi.mock('#lib/guild-setup/apply', () => ({
	applySetup: vi.fn(async () => null),
	findSetupChannelProblem: vi.fn(async () => null)
}));
vi.mock('#lib/structures/commands/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/structures/commands/permissions')>()),
	canManageServerSettingsFrom: vi.fn()
}));
vi.mock('@wolfstar/plugin-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key)
}));

const guildId = '254360814063058944';
const ownerId = '266624760782258186';
const channelId = '266624760782258187';

function click(verb: GuildSetupVerb, extra = '', options: { userId?: string; sessionId?: string; values?: string[]; resolved?: unknown } = {}) {
	const userId = options.userId ?? ownerId;
	const answers: [string, unknown][] = [];
	const interaction = {
		guildId,
		user: { id: userId },
		member: { user: { id: userId }, roles: [], permissions: '0' },
		data: { values: options.values ?? [], resolved: options.resolved },
		reply: async (data: unknown) => void answers.push(['reply', data]),
		update: async (data: unknown) => void answers.push(['update', data]),
		defer: async (data: unknown) => {
			answers.push(['defer', data]);
			return { update: async (reply: unknown) => void answers.push(['edit', reply]) };
		},
		deferUpdate: async () => {
			answers.push(['defer', null]);
			return { update: async (data: unknown) => void answers.push(['edit', data]) };
		}
	};
	const content = encodeGuildSetupId({ sessionId: options.sessionId ?? ownerId, verb, extra })
		.split('.')
		.slice(1);
	return { interaction: interaction as never, content, answers };
}

describe('guildSetup interaction handler', () => {
	const create = () =>
		new UserInteractionHandler(
			{ name: 'guildSetup', path: '/interaction-handlers/guildSetup.ts', root: '/', store: { name: 'interaction-handlers' } } as never,
			{}
		);

	const stored = new Map<string, string>();
	let previous: Record<string, unknown>;

	beforeAll(() => {
		previous = { redis: (container as any).redis, gatewayClient: (container as any).gatewayClient, i18n: (container as any).i18n };
		Object.assign(container, {
			redis: {
				set: async (key: string, value: string) => void stored.set(key, value),
				get: async (key: string) => stored.get(key) ?? null,
				del: async (key: string) => void stored.delete(key)
			},
			gatewayClient: { guilds: { fetch: async () => ({ name: 'Wolves' }) } },
			i18n: {
				languages: new Map([
					['en-US', {}],
					['es-ES', {}]
				])
			}
		});
	});

	afterAll(() => {
		Object.assign(container, previous);
	});

	beforeEach(() => {
		stored.clear();
		vi.mocked(canManageServerSettingsFrom).mockReset().mockResolvedValue(true);
		vi.mocked(applySetup).mockReset().mockResolvedValue(null);
		vi.mocked(withSharedLock).mockClear();
		vi.mocked(findSetupChannelProblem).mockReset().mockResolvedValue(null);
		vi.mocked(removeSetupCommand).mockClear();
	});

	async function start() {
		const first = click('start', '', { sessionId: guildId });
		await create().run(first.interaction, first.content);
		return first;
	}

	test('GIVEN the button of the message the bot posted THEN the administrator gets a private first step', async () => {
		const { answers } = await start();
		expect(answers.map(([kind]) => kind)).toEqual(['defer', 'edit']);
		expect(answers[0]![1]).toEqual({ flags: MessageFlags.Ephemeral });
		expect(JSON.stringify(answers[1]![1])).toContain('"flags":32832');
		expect((await loadSetupDraft(guildId, ownerId))!.step).toBe(1);
	});

	test('GIVEN the button THEN the draft is opened under the lock the edits take', async () => {
		await start();
		expect(vi.mocked(withSharedLock).mock.calls.map(([key]) => key)).toEqual([`guild-setup:${guildId}:${ownerId}`]);
	});

	test('GIVEN a member who cannot manage the settings THEN they are told so and nothing is kept', async () => {
		vi.mocked(canManageServerSettingsFrom).mockResolvedValue(false);
		const { answers } = await start();
		expect(messageText(answers[0]![1])).toContain('commands/setup:notManager');
		expect(stored.size).toBe(0);
	});

	test('GIVEN another administrator THEN the setup is refused', async () => {
		await start();
		const other = click('refresh', '', { userId: '1', sessionId: ownerId });
		await create().run(other.interaction, other.content);
		expect(messageText(other.answers[0]![1])).toContain('commands/setup:wrongUser');
	});

	test('GIVEN a setup that expired THEN the click says so', async () => {
		const { interaction, content, answers } = click('refresh');
		await create().run(interaction, content);
		expect(answers.map(([kind]) => kind)).toEqual(['defer', 'edit']);
		expect(messageText(answers[1]![1])).toContain('commands/setup:expired');
	});

	test('GIVEN the section menu THEN sections open in any order and keep the choices without writing settings', async () => {
		await start();
		const toggle = click('toggle', 'modulesRoles');
		await create().run(toggle.interaction, toggle.content);
		for (const [section, step] of [
			['review', 5],
			['roles', 3],
			['channels', 2],
			['language', 4],
			['modules', 1]
		] as const) {
			const { interaction, content } = click('section', '', { values: [section] });
			await create().run(interaction, content);
			expect(await loadSetupDraft(guildId, ownerId)).toMatchObject({ step, modules: { modulesRoles: true } });
		}
		expect(applySetup).not.toHaveBeenCalled();
	});

	test('GIVEN Refresh THEN the same draft and section are shown without writing settings', async () => {
		await start();
		const draft = (await loadSetupDraft(guildId, ownerId))!;
		await saveSetupDraft(guildId, ownerId, { ...draft, step: 3, admin: [ownerId] });
		const refresh = click('refresh');
		await create().run(refresh.interaction, refresh.content);
		expect(await loadSetupDraft(guildId, ownerId)).toMatchObject({ id: draft.id, step: 3, admin: [ownerId] });
		expect(refresh.answers.map(([kind]) => kind)).toEqual(['defer', 'edit']);
		expect(applySetup).not.toHaveBeenCalled();
	});

	test('GIVEN an unknown section THEN the draft stays unchanged and nothing is saved', async () => {
		await start();
		const draft = await loadSetupDraft(guildId, ownerId);
		const invalid = click('section', '', { values: ['unknown'] });
		await create().run(invalid.interaction, invalid.content);
		expect(await loadSetupDraft(guildId, ownerId)).toEqual(draft);
		expect(applySetup).not.toHaveBeenCalled();
	});

	test('GIVEN a channel picked and then cleared THEN the draft follows', async () => {
		await start();
		const pick = click('channel', 'moderation', { values: [channelId] });
		await create().run(pick.interaction, pick.content);
		expect((await loadSetupDraft(guildId, ownerId))!.moderationChannel).toBe(channelId);

		const clear = click('channel', 'moderation');
		await create().run(clear.interaction, clear.content);
		expect((await loadSetupDraft(guildId, ownerId))!.moderationChannel).toBeNull();
	});

	test('GIVEN @everyone or a managed role as the muted role THEN it is refused with a notice', async () => {
		await start();
		const everyone = click('roles', 'muted', { values: [guildId] });
		await create().run(everyone.interaction, everyone.content);
		expect(messageText(everyone.answers[1]![1])).toContain('commands/setup:roleInvalid');

		const managed = click('roles', 'muted', { values: [channelId], resolved: { roles: { [channelId]: { managed: true } } } });
		await create().run(managed.interaction, managed.content);
		expect(messageText(managed.answers[1]![1])).toContain('commands/setup:roleInvalid');
		expect((await loadSetupDraft(guildId, ownerId))!.muted).toBeNull();
	});

	test('GIVEN a language the bot does not have THEN it is ignored', async () => {
		await start();
		const bad = click('language', '', { values: ['xx'] });
		await create().run(bad.interaction, bad.content);
		const good = click('language', '', { values: ['es-ES'] });
		await create().run(good.interaction, good.content);
		expect((await loadSetupDraft(guildId, ownerId))!.language).toBe('es-ES');
	});

	test('GIVEN Finish THEN the settings are written once, as the administrator, and the draft is gone', async () => {
		await start();
		for (const [verb, extra, values] of [
			['section', '', ['roles']],
			['roles', 'moderator', [ownerId]],
			['section', '', ['modules']],
			['toggle', 'modulesRoles', []],
			['goto', '5', []]
		] as const) {
			const edit = click(verb, extra, { values: [...values] });
			await create().run(edit.interaction, edit.content);
		}
		expect(applySetup).not.toHaveBeenCalled();
		const finish = click('finish', (await loadSetupDraft(guildId, ownerId))!.id);
		await create().run(finish.interaction, finish.content);

		expect(applySetup).toHaveBeenCalledTimes(1);
		expect(vi.mocked(applySetup).mock.calls[0]![0]).toMatchObject({ guildId, userId: ownerId });
		expect(vi.mocked(applySetup).mock.calls[0]![1]).toMatchObject({ step: 5, moderator: [ownerId], modules: { modulesRoles: true } });
		expect(finish.answers.map(([kind]) => kind)).toEqual(['defer', 'edit']);
		expect(messageText(finish.answers[1]![1])).toContain('commands/setup:done');
		expect(await loadSetupDraft(guildId, ownerId)).toBeNull();
		expect(removeSetupCommand).toHaveBeenCalledWith(guildId);
	});

	test('GIVEN a channel the bot cannot post in THEN nothing is saved and the channels step says which', async () => {
		await start();
		vi.mocked(findSetupChannelProblem).mockResolvedValue({ channelId, problem: { code: 'MissingPermissions', missing: ['SendMessages'] } });
		const finish = click('finish', (await loadSetupDraft(guildId, ownerId))!.id);
		await create().run(finish.interaction, finish.content);

		expect(applySetup).not.toHaveBeenCalled();
		expect(messageText(finish.answers[1]![1])).toContain('commands/setup:channelMissingPermissions');
		expect(removeSetupCommand).not.toHaveBeenCalled();
		expect((await loadSetupDraft(guildId, ownerId))!.step).toBe(2);
	});

	test('GIVEN the Finish of a panel from an earlier draft THEN nothing is written', async () => {
		await start();
		const stale = click('finish', 'older');
		await create().run(stale.interaction, stale.content);

		expect(applySetup).not.toHaveBeenCalled();
		expect(messageText(stale.answers[1]![1])).toContain('commands/setup:expired');
		expect(await loadSetupDraft(guildId, ownerId)).not.toBeNull();
	});

	test('GIVEN administrator roles the dashboard would refuse THEN nothing is saved and the roles step says why', async () => {
		await start();
		vi.mocked(applySetup).mockResolvedValue('not-administrator');
		const finish = click('finish', (await loadSetupDraft(guildId, ownerId))!.id);
		await create().run(finish.interaction, finish.content);

		expect(applySetup).toHaveBeenCalledTimes(1);
		expect(messageText(finish.answers[1]![1])).toContain('commands/setup:accessNotAdministrator');
		expect((await loadSetupDraft(guildId, ownerId))!.step).toBe(3);

		vi.mocked(applySetup).mockResolvedValue('lockout');
		const again = click('finish', (await loadSetupDraft(guildId, ownerId))!.id);
		await create().run(again.interaction, again.content);
		expect(messageText(again.answers[1]![1])).toContain('commands/setup:accessLockout');
	});

	test('GIVEN a role deleted since it was picked THEN it leaves the choices and the roles step says so', async () => {
		await start();
		const draft = (await loadSetupDraft(guildId, ownerId))!;
		await saveSetupDraft(guildId, ownerId, { ...draft, admin: ['1', '2'], moderator: ['3'], muted: '4' });
		vi.mocked(applySetup).mockResolvedValue({ missingRoles: ['2', '3', '4'] });
		const finish = click('finish', draft.id);
		await create().run(finish.interaction, finish.content);

		expect(messageText(finish.answers[1]![1])).toContain('commands/setup:rolesGone');
		expect(await loadSetupDraft(guildId, ownerId)).toMatchObject({ step: 3, admin: ['1'], moderator: [], muted: null });
	});

	test('GIVEN Skip for now THEN nothing is written and the choices are kept', async () => {
		await saveSetupDraft(guildId, ownerId, { ...(await (async () => (await start(), (await loadSetupDraft(guildId, ownerId))!))()), step: 3 });
		const cancel = click('cancel');
		await create().run(cancel.interaction, cancel.content);
		expect(applySetup).not.toHaveBeenCalled();
		expect((await loadSetupDraft(guildId, ownerId))!.step).toBe(3);
	});
});
