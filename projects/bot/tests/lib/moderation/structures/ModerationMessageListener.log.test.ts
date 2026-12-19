import { ModerationMessageListener } from '#lib/moderation/structures/ModerationMessageListener';
import { ExperimentKeys } from '#utils/experiments';
import { createLogMessage } from '#utils/functions';
import { EmbedBuilder } from '@discordjs/builders';
import { container } from '@wolfstar/http-framework';
import { ComponentType, MessageFlags } from 'discord-api-types/v10';
import type { APIContainerComponent } from 'discord-api-types/v10';

vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<{ createLogMessage: typeof createLogMessage }>()),
	readTimeFormat: vi.fn(async () => 'ShortDateTime')
}));

const message = {
	guildId: '1',
	channelId: '22222222222222222',
	id: '33333333333333333',
	author: {
		id: '266624760782258186',
		toJSON: () => ({ id: '266624760782258186', username: 'member', discriminator: '0', avatar: 'abc', global_name: null })
	}
};
// Echoes the key, the translations are not what is tested here:
const t = ((key: string) => key) as never;

type Log = ReturnType<typeof createLogMessage>;
interface LogListener {
	makeLogMessage(logged: typeof message, language: typeof t, value: undefined): Promise<Log>;
}

function makeListener(made: EmbedBuilder | Log) {
	const listener = Object.create(ModerationMessageListener.prototype) as LogListener;
	Object.defineProperty(listener, 'onLogMessage', { value: async () => made });
	return listener;
}

describe('the log of an infringement of a rule', () => {
	beforeAll(() => {
		Object.assign(container, { rest: { cdn: { avatar: (id: string, hash: string) => `https://cdn.discordapp.com/avatars/${id}/${hash}.png` } } });
	});

	const isEligible = vi.fn<(key: string, type: string, id: string) => boolean>();

	beforeEach(() => {
		isEligible.mockReturnValue(true);
		container.experiments = { isEligible } as never;
	});

	afterAll(() => {
		container.experiments = null;
	});

	test('GIVEN the experiment off for the server THEN the log stays as the rule made it', async () => {
		isEligible.mockReturnValue(false);
		const embed = new EmbedBuilder().setDescription('bad words');

		const log = await makeListener(embed).makeLogMessage(message, t, undefined);

		expect(log).toBe(embed);
		expect(isEligible).toHaveBeenCalledWith(ExperimentKeys.AutomodReviewMenu, 'guild', message.guildId);
	});

	/**
	 * The section at the bottom of the container of a log, whose accessory is the review menu.
	 */
	const reviewSection = (components: ReadonlyArray<{ type: ComponentType }>) => {
		const logContainer = components.find((component): component is APIContainerComponent => component.type === ComponentType.Container);
		return logContainer?.components.at(-1);
	};

	test('GIVEN a rule that logs an embed THEN it is sent as components, with the review menu at the bottom of them', async () => {
		const embed = new EmbedBuilder().setColor(0xff_00_00).setDescription('bad words').setFooter({ text: '#general | Words' });

		const log = await makeListener(embed).makeLogMessage(message, t, undefined);

		expect(log.flags).toBe(MessageFlags.IsComponentsV2);
		expect(log.components.map((component) => component.type)).toEqual([ComponentType.Container]);
		expect(reviewSection(log.components)).toMatchObject({ type: ComponentType.Section, accessory: { type: ComponentType.OverflowMenu } });
		expect(JSON.stringify(log.components[0])).toContain('bad words');
	});

	test('GIVEN a rule that logs components THEN they are kept, with the review menu at the bottom of them', async () => {
		const made = createLogMessage({
			color: 0xff_00_00,
			author: message.author.toJSON(),
			content: 'bad words',
			footer: '#general | Words'
		});

		const log = (await makeListener(made).makeLogMessage(message, t, undefined)) as typeof made;

		expect(log.components).toHaveLength(1);
		expect(JSON.stringify(log.components[0])).toContain('bad words');
		expect(reviewSection(log.components)).toMatchObject({ type: ComponentType.Section, accessory: { type: ComponentType.OverflowMenu } });
	});
});
