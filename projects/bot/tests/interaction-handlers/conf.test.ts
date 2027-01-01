import { statusContaining } from '../mocks/status';
import { readSettings, SerializerStore, writeSettings } from '#lib/database';
import { encodeSettingsMenuId, ModulesGroupPath, ResetChoiceValue } from '#lib/structures/settings-menu';
import { canManageServerSettingsFrom, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { UserInteractionHandler } from '#root/interaction-handlers/conf';
import { UserSerializer as TimeFormatSerializer } from '#root/serializers/timeFormat';
import { ModalSubmitInteraction, container } from '@wolfstar/http-framework';
import { loadVerificationPanel } from '#lib/verification/panelData';
import { MessageFlags } from 'discord-api-types/v10';
import { getDefaultGuildSettings, type ReadonlyGuildData } from 'wolfstar-database';

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<typeof import('wolfstar-database')>()),
	fetchAppealForms: vi.fn(async () => [])
}));
vi.mock('#lib/database', async (original) => ({
	...(await original<typeof import('#lib/database')>()),
	readSettings: vi.fn(),
	writeSettings: vi.fn()
}));
vi.mock('#lib/verification/panelData', () => ({ loadVerificationPanel: vi.fn(async () => ({})) }));
vi.mock('#lib/verification/panel', async (original) => ({
	...(await original<typeof import('#lib/verification/panel')>()),
	renderVerificationPanel: () => ({ content: 'the panel' })
}));
vi.mock('#lib/structures/commands/permissions', async (original) => ({
	...(await original<typeof import('#lib/structures/commands/permissions')>()),
	canManageServerSettingsFrom: vi.fn(),
	hasCommandPermissionLevel: vi.fn()
}));
vi.mock('@wolfstar/http-framework', async (original) => ({
	...(await original<typeof import('@wolfstar/http-framework')>()),
	ModalSubmitInteraction: function ModalSubmitInteraction() {}
}));
vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<typeof import('@wolfstar/plugin-i18next')>()),
	getSupportedUserLanguageT: () => (key: string) => key
}));

const ownerId = '266624760782258186';
const guildId = '254360814063058944';
const handler = () =>
	new UserInteractionHandler(
		{ name: 'conf', path: '/interaction-handlers/conf.ts', root: '/', store: { name: 'interaction-handlers' } } as never,
		{}
	);

function click() {
	const answers: unknown[] = [];
	const modals: unknown[] = [];
	const interaction = {
		guildId,
		user: { id: ownerId },
		member: { user: { id: ownerId }, roles: [], permissions: '0' },
		data: {},
		reply: async (data: unknown) => void answers.push(data),
		showModal: async (data: unknown) => void modals.push(data)
	};
	const content = encodeSettingsMenuId({ ownerId, verb: 'import', target: '', page: 0 }).split('.').slice(1);
	return { interaction: interaction as never, content, answers, modals };
}

describe('conf interaction handler', () => {
	beforeEach(() => {
		vi.mocked(canManageServerSettingsFrom).mockResolvedValue(true);
	});

	test('GIVEN a member the dashboard lets in without the administrator level THEN the import is not offered', async () => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(false);
		const { interaction, content, answers, modals } = click();

		await handler().run(interaction, content);

		expect(modals).toEqual([]);
		expect(answers).toMatchObject([statusContaining('preconditions:administrator')]);
	});

	test('GIVEN an administrator THEN the import opens', async () => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(true);
		const { interaction, content, modals } = click();

		await handler().run(interaction, content);

		expect(modals).toHaveLength(1);
	});

	test.each(['timeFormat', 'language'])('GIVEN the edit button of %s THEN a modal with a select menu opens, not a message', async (target) => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(true);
		vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings(), id: guildId } as ReadonlyGuildData);
		container.gatewayClient = { guilds: { fetch: async () => ({ id: guildId, name: 'WolfStar' }) } } as never;
		container.i18n = { languages: new Map([['en-US', {}]]), namespaces: new Set() } as never;

		const { interaction, modals } = click();
		const content = encodeSettingsMenuId({ ownerId, verb: 'edit', target, page: 0 }).split('.').slice(1);

		await handler().run(interaction as never, content);

		expect(modals).toHaveLength(1);
		expect(JSON.stringify(modals[0])).toContain('"type":3');
		expect(modals[0]).toMatchObject({ custom_id: expect.stringContaining(`submit:${target}:`) });
	});

	describe('the panel of the verification', () => {
		function open(expiresAt?: number) {
			const { interaction, answers } = click();
			const defers: unknown[] = [];
			const updates: unknown[] = [];
			Object.assign(interaction, {
				message: { id: '1' },
				defer: async (data: unknown) => {
					defers.push(data);
					return { update: async (message: unknown) => void updates.push(message) };
				}
			});
			const content = encodeSettingsMenuId({ ownerId, verb: 'verification', target: '', page: 0, expiresAt }).split('.').slice(1);
			return { interaction, content, answers, defers, updates };
		}

		beforeEach(() => {
			vi.mocked(loadVerificationPanel).mockClear();
		});

		test('GIVEN the entry of the page THEN the panel is answered only to who clicked, and the menu stays', async () => {
			const { interaction, content, defers, updates } = open();

			await handler().run(interaction, content);

			expect(defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
			expect(updates).toEqual([{ content: 'the panel' }]);
		});

		test('GIVEN a menu that closed THEN the panel does not open', async () => {
			const { interaction, content, answers, defers } = open(1);

			await handler().run(interaction, content);

			expect(loadVerificationPanel).not.toHaveBeenCalled();
			expect(defers).toEqual([]);
			expect(answers).toHaveLength(1);
		});
	});

	describe('modal with a select menu', () => {
		beforeAll(async () => {
			container.stores.register(new SerializerStore());
			await container.stores.loadPiece({ store: 'serializers', name: 'timeFormat', piece: TimeFormatSerializer });
			await container.stores.get('serializers').loadAll();
		});

		function submit(values: string[]) {
			const answers: unknown[] = [];
			const updates: unknown[] = [];
			const interaction = Object.assign(Object.create(ModalSubmitInteraction.prototype), {
				guildId,
				user: { id: ownerId },
				member: { user: { id: ownerId }, roles: [], permissions: '0' },
				// The select menu is inside the label of the modal, as Discord sends it:
				data: { components: [{ type: 18, component: { type: 3, custom_id: 'value', values } }] },
				reply: async (data: unknown) => void answers.push(data),
				update: async (data: unknown) => void updates.push(data)
			});
			const content = encodeSettingsMenuId({ ownerId, verb: 'submit', target: 'timeFormat', page: 0 }).split('.').slice(1);
			return { interaction, content, answers, updates };
		}

		beforeEach(() => {
			vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings(), id: guildId } as ReadonlyGuildData);
			container.gatewayClient = { guilds: { fetch: async () => ({ id: guildId, name: 'WolfStar' }) } } as never;
		});

		test('GIVEN a format picked in the modal THEN it is written and the page of the group is shown again', async () => {
			const { interaction, content, answers, updates } = submit(['LongDate']);

			await handler().run(interaction as never, content);

			const [writtenGuildId, getData] = vi.mocked(writeSettings).mock.lastCall as unknown as [string, (settings: ReadonlyGuildData) => unknown];
			expect(writtenGuildId).toBe(guildId);
			expect(getData({} as ReadonlyGuildData)).toEqual({ timeFormat: 'LongDate' });
			expect(answers).toEqual([]);
			expect(updates).toHaveLength(1);
		});

		test('GIVEN the reset option THEN the key is written with its default', async () => {
			const { interaction, content, answers, updates } = submit([ResetChoiceValue]);

			await handler().run(interaction as never, content);

			const [, getData] = vi.mocked(writeSettings).mock.lastCall as unknown as [string, (settings: ReadonlyGuildData) => unknown];
			expect(getData({} as ReadonlyGuildData)).toEqual({ timeFormat: 'ShortDateTime' });
			expect(answers).toEqual([]);
			expect(updates).toHaveLength(1);
		});

		test('GIVEN a value that is not a format THEN it is refused and nothing is written', async () => {
			vi.mocked(writeSettings).mockClear();
			const { interaction, content, answers, updates } = submit(['Relative']);

			await handler().run(interaction as never, content);

			expect(writeSettings).not.toHaveBeenCalled();
			expect(updates).toEqual([]);
			expect(answers).toHaveLength(1);
		});
	});

	test('GIVEN the switch of the appeals on the page of the modules THEN it is flipped and that page is shown again', async () => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(true);
		vi.mocked(readSettings).mockResolvedValue({ ...getDefaultGuildSettings(), id: guildId, appealsEnabled: false } as ReadonlyGuildData);
		container.gatewayClient = { guilds: { fetch: async () => ({ id: guildId, name: 'WolfStar' }) } } as never;

		const updates: { components: unknown[] }[] = [];
		const interaction = {
			guildId,
			user: { id: ownerId },
			member: { user: { id: ownerId }, roles: [], permissions: '0' },
			data: {},
			reply: async () => undefined,
			update: async (data: { components: unknown[] }) => void updates.push(data)
		};
		const content = encodeSettingsMenuId({ ownerId, verb: 'moduleToggle', target: 'appealsEnabled', page: 1 }).split('.').slice(1);

		await handler().run(interaction as never, content);

		const [writtenGuildId, getData] = vi.mocked(writeSettings).mock.lastCall as unknown as [string, (settings: ReadonlyGuildData) => unknown];
		expect(writtenGuildId).toBe(guildId);
		expect(getData({ appealsEnabled: false } as ReadonlyGuildData)).toEqual({ appealsEnabled: true });
		// The select menu of the modules marks the page that is shown:
		expect(JSON.stringify(updates[0].components)).toContain(`"value":"${ModulesGroupPath}","emoji":`);
		expect(JSON.stringify(updates[0].components)).toMatch(new RegExp(`"value":"${ModulesGroupPath}"[^}]*}[^}]*"default":true`));
	});
});
