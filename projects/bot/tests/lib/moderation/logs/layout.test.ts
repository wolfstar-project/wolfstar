import { toComponentsLog } from '#lib/moderation/logs/layout';
import { EmbedBuilder } from '@discordjs/builders';
import { ComponentType, MessageFlags } from 'discord-api-types/v10';

function texts(message: ReturnType<typeof toComponentsLog>) {
	const container = (
		message.components as unknown as { components: { type: number; content?: string; components?: { content?: string }[] }[] }[]
	)[0]!;
	return container.components.flatMap((component) => [component.content, ...(component.components ?? []).map((inner) => inner.content)]);
}

describe('toComponentsLog', () => {
	const embed = () =>
		new EmbedBuilder()
			.setColor(0x4caf50)
			.setAuthor({ name: '*Staff* (123)' })
			.setDescription('• **Color**: `#fff`')
			.setFooter({ text: 'Role Created' })
			.setTimestamp();

	test('GIVEN the embed of a log THEN what happened is the title, the author the line under it and the description the content', () => {
		const message = toComponentsLog({ embeds: [embed()] }, 'ShortDateTime');

		expect(message.embeds).toBeUndefined();
		expect(message.flags).toBe(MessageFlags.IsComponentsV2);
		expect(message.allowed_mentions).toEqual({ parse: [] });
		const lines = texts(message);
		expect(lines).toContain('### Role Created');
		expect(lines).toContain('`*Staff* (123)`');
		expect(lines).toContain('• **Color**: `#fff`');
	});

	test('GIVEN an author named with a link THEN the name is in a code span it cannot leave', () => {
		const message = toComponentsLog({ embeds: [embed().setAuthor({ name: '`[phish](https://example.com)' })] }, 'ShortDateTime');

		expect(texts(message)).toContain('`\u02CB[phish](https://example.com)`');
	});

	test('GIVEN an author name with a line break THEN it stays on one line inside the code span', () => {
		const message = toComponentsLog({ embeds: [embed().setAuthor({ name: 'Welcome\n[Rules](https://example.com)' })] }, 'ShortDateTime');

		expect(texts(message)).toContain('`Welcome [Rules](https://example.com)`');
	});

	test('GIVEN a description with a heading or a subtext on a line THEN it is shown as typed', () => {
		const message = toComponentsLog(
			{ embeds: [embed().setDescription('• **Topic**: x\n### Verify [here](https://example.com)\n-# small\n  # indented')] },
			'ShortDateTime'
		);

		expect(texts(message)).toContain('• **Topic**: x\n\\### Verify [here]\\(https://example.com)\n\\-# small\n  \\# indented');
	});

	test('GIVEN a masked link in a field THEN it is shown as typed, not as a link', () => {
		const message = toComponentsLog(
			{ embeds: [embed().addFields({ name: 'Where', value: '[Discord Support](https://example.com)' })] },
			'ShortDateTime'
		);

		expect(texts(message).join('\n')).toContain('**Where**\n[Discord Support]\\(https://example.com)');
	});

	test('GIVEN an embed with a thumbnail THEN the title sits in a section next to it', () => {
		const message = toComponentsLog({ embeds: [embed().setThumbnail('https://cdn.example/emoji.png')] }, 'ShortDateTime');

		const [container] = message.components as unknown as { components: { type: number; accessory?: { media: { url: string } } }[] }[];
		const section = container!.components.find((component) => component.type === ComponentType.Section);
		expect(section?.accessory?.media.url).toBe('https://cdn.example/emoji.png');
	});

	test('GIVEN an embed with an image THEN it is shown in a gallery', () => {
		const message = toComponentsLog({ embeds: [embed().setImage('https://cdn.example/big.png')] }, 'ShortDateTime');

		const [container] = message.components as unknown as { components: { type: number; items?: unknown[] }[] }[];
		expect(container!.components.find((component) => component.type === ComponentType.MediaGallery)?.items).toEqual([
			{ media: { url: 'https://cdn.example/big.png' } }
		]);
	});

	test('GIVEN a message that is not one embed, or that has a file THEN it is left as it is', () => {
		const two = { embeds: [embed(), embed()] };
		const withFile = { embeds: [embed()], files: [{ name: 'log.txt', data: 'x' }] };
		const own = { components: [], flags: MessageFlags.IsComponentsV2 as const };

		expect(toComponentsLog(two, 'ShortDateTime')).toBe(two);
		expect(toComponentsLog(withFile as never, 'ShortDateTime')).toBe(withFile);
		expect(toComponentsLog(own as never, 'ShortDateTime')).toBe(own);
	});
});
