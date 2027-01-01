import { sendVerificationLog } from '#lib/verification/log';
import { getVerificationEmojiChallenge } from '#lib/verification/flow';
import { decodeVerificationMemberId } from '#lib/verification/ids';
import type { VerificationMemberAction } from '#lib/verification/ids';
import { getVerificationPageUrl } from '#lib/verification/render';
import { UserInteractionHandler as OldButton } from '#root/interaction-handlers/onboardingVerify';
import { UserInteractionHandler } from '#root/interaction-handlers/verificationMember';
import { container, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { ButtonStyle, ComponentType } from 'discord-api-types/v10';
import { addRow, state, storeMock, table } from '../lib/verification/database';
import {
	createConfig,
	createMember,
	createRow,
	createStage,
	flag,
	guild,
	guildId,
	minute,
	pendingRole,
	userId,
	verifiedRole
} from '../lib/verification/fixtures';
import type { MemberState } from '../lib/verification/fixtures';

vi.mock('wolfstar-database', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import('../lib/verification/database')).databaseMock
}));
vi.mock('#lib/verification/store', async () => (await import('../lib/verification/database')).storeMock);
vi.mock('#lib/moderation/actions/index', () => ({ ModerationActions: { kick: { apply: vi.fn() }, timeout: { apply: vi.fn() } } }));
vi.mock('#lib/moderation/common', () => ({ fetchGuildT: vi.fn(async () => (key: string) => key) }));
vi.mock('#lib/database', () => ({ fetchUserReportEnabled: vi.fn(async () => true) }));
vi.mock('#utils/functions', () => ({ getModeration: vi.fn(async () => ({ createLock: () => () => undefined })) }));
vi.mock('#lib/verification/permissions', () => ({
	getVerificationRoleProblem: vi.fn(async () => null),
	getMissingVerificationPermissions: vi.fn(async () => []),
	getVerificationTargetProblem: vi.fn(async () => null)
}));
vi.mock('#lib/verification/log', async (importOriginal) => ({
	...(await importOriginal<object>()),
	sendVerificationLog: vi.fn()
}));
vi.mock('@wolfstar/plugin-i18next', async (original) => ({
	...(await original<object>()),
	getSupportedUserLanguageT: () => (key: string) => key
}));

// The handler is run on its prototype, which reads the container every piece reads:
const handler = Object.create(UserInteractionHandler.prototype) as UserInteractionHandler;
const text = (key: string) => expect.objectContaining({ content: `events/verification:${key}` });
let member: MemberState;

function createInteraction(modal = false) {
	const interaction = {
		guildId,
		user: { id: userId },
		data: { components: [] as Array<unknown> },
		reply: vi.fn(async (_body: unknown) => undefined),
		update: vi.fn(async (_body: unknown) => undefined),
		showModal: vi.fn(async (_body: unknown) => undefined)
	};
	return modal ? Object.setPrototypeOf(interaction, ModalSubmitInteraction.prototype) : interaction;
}

async function press(customId: string) {
	const interaction = createInteraction();
	await handler.run(interaction as never, customId.split('.').slice(1));
	return interaction;
}

const start = () => press(`verificationMember.${guildId}.start`);
const current = () => [...table.values()].at(-1)!;

beforeEach(() => {
	vi.clearAllMocks();
	table.clear();
	state.config = createConfig([createStage('1')]);
	member = {
		roleIds: [],
		joinedAt: Date.now() - 12 * minute,
		completedOnboarding: false,
		bot: false,
		refuse: {},
		refusal: () => new Error('Missing Permissions')
	};
	Object.assign(container, {
		prisma: { orm: {} },
		redis: undefined,
		tasks: { create: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) },
		logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
		gatewayClient: {
			guilds: { resolve: vi.fn(async () => guild), fetch: vi.fn(async () => guild) },
			members: { fetch: vi.fn(async () => createMember(member)) },
			users: { fetch: vi.fn(async () => ({ id: userId, toJSON: () => ({ id: userId }) })) }
		}
	});
});

describe('the button of the verification message', () => {
	test('GIVEN a Button stage THEN pressing it passes the stage', async () => {
		const interaction = await start();

		expect(interaction.reply).toHaveBeenCalledWith(text('passedDone'));
		expect(current()).toMatchObject({ status: 'Verified', passedStages: ['1'] });
		expect(sendVerificationLog).toHaveBeenCalledOnce();
	});

	test('GIVEN a message the Onboarding posted before the merge THEN its button does the same', async () => {
		const interaction = createInteraction();
		await (Object.create(OldButton.prototype) as UserInteractionHandler).run(interaction as never, [guildId, 'start']);

		expect(interaction.reply).toHaveBeenCalledWith(text('passedDone'));
	});

	test('GIVEN a stage the website serves THEN the answer links to its page, and nothing is passed', async () => {
		state.config = createConfig([createStage('1', { challenge: 'Captcha' })]);
		const interaction = await start();

		expect(interaction.reply).toHaveBeenCalledWith(
			expect.objectContaining({
				components: [
					{
						type: ComponentType.ActionRow,
						components: [expect.objectContaining({ style: ButtonStyle.Link, url: getVerificationPageUrl(guildId) })]
					}
				]
			})
		);
		expect(current().status).toBe('Waiting');
	});

	test('GIVEN a join that gives them the pending role while they press THEN their roles are read after it', async () => {
		vi.mocked(storeMock.withVerificationMemberLock).mockImplementationOnce(async (_guildId, _userId, callback) => {
			member.roleIds = [pendingRole];
			addRow(createRow({ flag }));
			return callback();
		});
		await start();

		expect(current()).toMatchObject({ status: 'Verified', resolution: 'Stages' });
		expect(member.roleIds).toEqual([verifiedRole]);
	});

	test('GIVEN the module off THEN nothing starts', async () => {
		state.config = createConfig([createStage('1')], { verificationEnabled: false });
		const interaction = await start();

		expect(interaction.reply).toHaveBeenCalledWith(text('off'));
		expect(table.size).toBe(0);
	});
});

describe('the challenges', () => {
	const emoji = (index: number, overrides: { stageId?: string; attempts?: number } = {}) =>
		press(`verificationMember.${current().id}.emoji:${overrides.stageId ?? '1'}:${overrides.attempts ?? 0}:${index}`);

	beforeEach(() => {
		state.config = createConfig([createStage('1', { challenge: 'Emoji' }), createStage('2')]);
	});

	test('GIVEN the right emoji THEN the member goes to the next stage, in place of the challenge', async () => {
		const row = addRow(createRow());
		const interaction = await emoji(getVerificationEmojiChallenge(row).target);

		expect(interaction.update).toHaveBeenCalledOnce();
		expect(table.get(row.id)).toMatchObject({ status: 'Waiting', stageId: '2', passedStages: ['1'] });
	});

	test('GIVEN a wrong emoji THEN it counts, and the buttons of the challenge before take no answer', async () => {
		const row = addRow(createRow());
		const wrong = (getVerificationEmojiChallenge(row).target + 1) % 5;

		await emoji(wrong);
		expect(table.get(row.id)!.attempts).toBe(1);

		const again = await emoji(wrong);
		expect(again.reply).toHaveBeenCalledWith(text('stale'));
		expect(table.get(row.id)!.attempts).toBe(1);
	});

	test('GIVEN the challenge of a stage the member left behind THEN it does not answer the one they are on', async () => {
		const row = addRow(createRow({ stageId: '2', passedStages: ['1'] }));

		const interaction = await emoji(0, { stageId: '1' });
		expect(interaction.reply).toHaveBeenCalledWith(text('stale'));
		expect(table.get(row.id)).toMatchObject({ status: 'Waiting', stageId: '2' });
	});

	test('GIVEN the row of another member THEN the click is refused', async () => {
		addRow(createRow({ userId: '1' }));
		const interaction = await emoji(0);
		expect(interaction.reply).toHaveBeenCalledWith(text('stale'));
	});

	test('GIVEN a time limit that ran out THEN the member fails, whatever they pick', async () => {
		const row = addRow(createRow({ stageStartedAt: Date.now() - 11 * minute }));
		const interaction = await emoji(getVerificationEmojiChallenge(row).target);

		expect(interaction.reply).toHaveBeenCalledWith(text('expired'));
		expect(table.get(row.id)).toMatchObject({ status: 'Failed', resolution: 'TimeLimit' });
	});

	test('GIVEN a question THEN a wrong answer counts, and its button opens the modal of the next attempt', async () => {
		state.config = createConfig([createStage('1', { challenge: 'Question', question: 'Who?', answers: ['me'] })]);
		const row = addRow(createRow());
		const interaction = createInteraction(true);
		await handler.run(interaction as never, [row.id, 'answer:1:0']);

		const body = vi.mocked(interaction.reply).mock.calls[0][0] as {
			content: string;
			components: Array<{ components: Array<{ custom_id: string }> }>;
		};
		expect(body.content).toBe('events/verification:wrong');
		const action = decodeVerificationMemberId(body.components[0].components[0].custom_id.split('.').slice(1)) as VerificationMemberAction;
		expect(action).toEqual({ verb: 'ask', rowId: row.id, stageId: '1', attempts: 1 });
	});
});
