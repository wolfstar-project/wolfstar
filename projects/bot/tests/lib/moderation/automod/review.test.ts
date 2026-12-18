import {
	decodeAutomodReviewId,
	dismissAutomodReviewLog,
	embedToLogOptions,
	encodeAutomodReviewId,
	getAutomodReviewCommands,
	getAutomodReviewMenu,
	withAutomodReviewMenu,
	withoutAutomodReviewMenu
} from '#lib/moderation/automod/review';
import { EmbedBuilder } from '@discordjs/builders';
import { ComponentType, MenuActionItemStyle } from 'discord-api-types/v10';

const target = { guildId: '1', channelId: '22222222222222222', messageId: '33333333333333333', userId: '266624760782258186' };

describe('the review menu under the log of a rule', () => {
	// Echoes the key, the translations are not what is tested here:
	const t = ((key: string) => key) as never;

	test('GIVEN a log THEN the menu has the message, the member and the context in their groups', () => {
		const menu = getAutomodReviewMenu(t, target);

		expect(menu.type).toBe(ComponentType.OverflowMenu);
		expect(menu.groups.map((group) => group.label)).toEqual([
			'events/moderation:reviewGroupMessage',
			'events/moderation:reviewGroupMember',
			'events/moderation:reviewGroupContext'
		]);
		expect(menu.groups.map((group) => group.components.length)).toEqual([3, 3, 1]);
	});

	test('GIVEN the menu THEN it holds at most the 8 items Discord takes, with the irreversible ones as danger', () => {
		const items = getAutomodReviewMenu(t, target).groups.flatMap((group) => group.components);

		expect(items.length).toBeLessThanOrEqual(8);
		const styles = Object.fromEntries(items.map((item) => [item.label, item.style]));
		expect(styles['events/moderation:reviewDeleteLabel']).toBe(MenuActionItemStyle.Danger);
		expect(styles['events/moderation:reviewSpamLabel']).toBe(MenuActionItemStyle.Danger);
		expect(styles['events/moderation:reviewDismissLabel']).toBe(MenuActionItemStyle.Default);
		expect(styles['events/moderation:reviewTimeoutLabel']).toBe(MenuActionItemStyle.Default);
		expect(styles['events/moderation:reviewKickLabel']).toBe(MenuActionItemStyle.Danger);
		expect(styles['events/moderation:reviewBanLabel']).toBe(MenuActionItemStyle.Danger);
	});

	test('GIVEN the link item THEN it has the url of the message and no custom ID', () => {
		const items = getAutomodReviewMenu(t, target).groups.flatMap((group) => group.components);
		const links = items.filter((item) => item.style === MenuActionItemStyle.Link);

		expect(links).toHaveLength(1);
		expect(links[0]).not.toHaveProperty('custom_id');
		expect(links[0]).toHaveProperty('url', 'https://discord.com/channels/1/22222222222222222/33333333333333333');
	});

	test('GIVEN the other items THEN they have no url and a custom ID that fits in 100 characters', () => {
		const items = getAutomodReviewMenu(t, target).groups.flatMap((group) => group.components);
		const actions = items.filter((item) => item.style !== MenuActionItemStyle.Link);

		expect(actions).toHaveLength(items.length - 1);
		expect(actions.some((item) => 'url' in item)).toBe(false);
		expect(actions.every((item) => 'custom_id' in item && item.custom_id.length <= 100)).toBe(true);
	});

	test('GIVEN the custom ID of an item THEN it gives the verb and where it points to back', () => {
		const customId = encodeAutomodReviewId(target, 'ban');

		expect(customId).toBe(`automodReview.${target.userId}.ban:${target.channelId}:${target.messageId}`);
		expect(decodeAutomodReviewId(customId.split('.').slice(1))).toEqual({
			verb: 'ban',
			userId: target.userId,
			channelId: target.channelId,
			messageId: target.messageId
		});
	});

	test('GIVEN what is not the custom ID of the menu THEN there is nothing to read', () => {
		expect(decodeAutomodReviewId(null)).toBeNull();
		expect(decodeAutomodReviewId([target.userId, 'ban'])).toBeNull();
		expect(decodeAutomodReviewId(['x', `ban:${target.channelId}:${target.messageId}`])).toBeNull();
		expect(decodeAutomodReviewId([target.userId, `warn:${target.channelId}:${target.messageId}`])).toBeNull();
		expect(decodeAutomodReviewId([target.userId, `ban:${target.channelId}:${target.messageId}:extra`])).toBeNull();
	});

	test('GIVEN a log of components THEN the menu is in a row of its own under it', () => {
		const container = { type: ComponentType.Container, components: [] } as never;
		const menu = getAutomodReviewMenu(t, target);

		const log = withAutomodReviewMenu({ components: [container], flags: 32_768 }, menu);

		expect(log.flags).toBe(32_768);
		expect(log.components).toEqual([container, { type: ComponentType.ActionRow, components: [menu] }]);
	});

	test('GIVEN a log with the menu THEN it is taken off, and a log without it has nothing to take off', () => {
		const container = { type: ComponentType.Container, components: [] } as never;
		const log = withAutomodReviewMenu({ components: [container], flags: 32_768 }, getAutomodReviewMenu(t, target));

		expect(withoutAutomodReviewMenu(log)).toEqual({ components: [container], flags: 32_768 });
		expect(withoutAutomodReviewMenu({ components: [container] })).toBeNull();
		expect(withoutAutomodReviewMenu({})).toBeNull();
	});

	test('GIVEN the embed of a rule THEN its colour, text, footer and time are kept', () => {
		const embed = new EmbedBuilder()
			.setColor(0xff_00_00)
			.setDescription('bad words')
			.setFooter({ text: '#general | Words' })
			.setTimestamp(new Date(0));

		expect(embedToLogOptions(embed)).toEqual({
			color: 0xff_00_00,
			content: 'bad words',
			footer: '#general | Words',
			timestamp: new Date(0)
		});
	});

	test('GIVEN an embed without description and footer THEN they are empty', () => {
		expect(embedToLogOptions(new EmbedBuilder())).toEqual({ color: 0, content: '', footer: '', timestamp: undefined });
	});

	test.each([
		['delete', ['prune']],
		['spam', ['prune', 'mute']],
		['dismiss', []],
		['timeout', ['mute']]
	] as const)('GIVEN the %s item THEN the precondition asks about %j', (verb, commands) => {
		expect(getAutomodReviewCommands(encodeAutomodReviewId(target, verb))).toEqual(commands);
	});

	test('GIVEN a log that is closed THEN the menu goes and the line that says who closed it is under it', () => {
		const container = { type: ComponentType.Container, components: [] } as never;
		const log = withAutomodReviewMenu({ components: [container] }, getAutomodReviewMenu(t, target));

		expect(dismissAutomodReviewLog(log.components, 'Ignored by <@1>.')).toEqual([
			container,
			{ type: ComponentType.TextDisplay, content: '-# Ignored by <@1>.' }
		]);
	});

	test('GIVEN a log without the menu THEN it was closed already and nothing changes', () => {
		const container = { type: ComponentType.Container, components: [] } as never;

		expect(dismissAutomodReviewLog([container], 'Ignored by <@1>.')).toBeNull();
	});
});
