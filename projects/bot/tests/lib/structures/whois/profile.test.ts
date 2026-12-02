import { escapeWhoisText, renderWhoisProfile, type WhoisProfile } from '#lib/structures/whois/profile';
import { renderWhoisServer } from '#lib/structures/whois/render';
import { ComponentType, MessageFlags } from 'discord-api-types/v10';

function texts(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(texts);
	if (!value || typeof value !== 'object') return [];
	const item = value as { type?: number; content?: string; components?: unknown };
	return item.type === ComponentType.TextDisplay ? [item.content!] : texts(item.components);
}

const base: WhoisProfile = { title: 'Tester', footer: 'ID 123', sections: [{ kind: 'text', text: 'Created yesterday' }] };
test('a text-only profile sends a public V2 message without empty accessories or legacy embeds', () => {
	const result = renderWhoisProfile(base);
	expect(texts(result).join('\n')).toContain('Created yesterday');
	expect(result.flags).toBe(MessageFlags.IsComponentsV2);
	expect(result.allowed_mentions).toEqual({ parse: [] });
	expect(result).not.toHaveProperty('embeds');
	expect(result.components[0].components.some((c) => c.type === ComponentType.Section || c.type === ComponentType.MediaGallery)).toBe(false);
});

test('available images use gallery and thumbnail while a channel can stay private', () => {
	const result = renderWhoisProfile({
		...base,
		ephemeral: true,
		hero: { url: 'https://example.com/banner.png', description: 'Profile banner' },
		thumbnail: { url: 'https://example.com/avatar.png', description: 'Avatar' }
	});
	expect(result.flags! & MessageFlags.Ephemeral).toBeTruthy();
	expect(result.components[0].components[0]).toMatchObject({
		type: ComponentType.MediaGallery,
		items: [{ media: { url: 'https://example.com/banner.png' } }]
	});
	expect(result.components[0].components[1]).toMatchObject({ type: ComponentType.Section, accessory: { type: ComponentType.Thumbnail } });
});

test.each([
	[0, 0],
	[15, 15],
	[16, 14],
	[18, 14]
])('server with %i roles displays %i and an accurate remainder', (count, shown) => {
	const result = renderWhoisServer({
		title: 'Server',
		footer: 'ID 1',
		facts: ['Members: 3'],
		roles: { title: 'Roles', entries: Array.from({ length: count }, (_, i) => `<@&${i + 1}>`), more: (n) => `and ${n} more`, empty: 'None' }
	});
	const text = texts(result).join('\n');
	expect(text.match(/<@&\d+>/g) ?? []).toHaveLength(shown);
	// Without an omitted role there is no remainder line, and with some it says exactly how many:
	expect(text.includes(`and ${count - shown} more`)).toBe(count > shown);
	expect(text.includes('more')).toBe(count > shown);
});

test('long translated profiles fit the full budget without splitting mentions or omitting the ID', () => {
	const result = renderWhoisProfile({
		...base,
		title: 'Name '.repeat(100),
		subtitle: 'Account '.repeat(100),
		sections: [
			{ kind: 'text', title: 'Dates', text: 'Date '.repeat(400) },
			{
				kind: 'list',
				title: 'Roles',
				entries: Array.from({ length: 250 }, (_, i) => `<@&123456789012345${i.toString().padStart(3, '0')}>`),
				more: (n) => `and ${n} more`
			},
			{ kind: 'text', text: 'Permission '.repeat(1000) }
		]
	});
	const content = texts(result).join('');
	expect(content.length).toBeLessThanOrEqual(4000);
	expect(content).toContain('ID 123');
	expect(content.replace(/<@&\d+>/g, '')).not.toContain('<@&');
	const shown = (content.match(/<@&\d+>/g) ?? []).length;
	expect(content).toContain(`and ${250 - shown} more`);
});

describe('escapeWhoisText', () => {
	const bs = String.fromCharCode(92);

	test.each([
		['a masked link', '[Free Nitro](https://phish.example)', `${bs}[Free Nitro${bs}](https${bs}://phish.example)`],
		['a user mention', '<@123456789012345678>', `${bs}<@123456789012345678>`],
		['a timestamp', '<t:1700000000:R>', `${bs}<t:1700000000:R>`],
		['bold and code', '**x** `y`', `${bs}*${bs}*x${bs}*${bs}* ${bs}\`y${bs}\``],
		['a backslash before a mention', `${bs}<@123456789012345678>`, `${bs}${bs}${bs}<@123456789012345678>`],
		['a backslash before a link', `${bs}[x](https://phish.example)`, `${bs}${bs}${bs}[x${bs}](https${bs}://phish.example)`],
		['a bare link', 'https://free-nitro.example', `https${bs}://free-nitro.example`],
		['a bare link after a backslash', `a${bs}http://x.example`, `a${bs}${bs}http${bs}://x.example`],
		['a plain name', 'Wolfstar', 'Wolfstar']
	])('GIVEN %s THEN it is plain text', (_, input, expected) => {
		expect(escapeWhoisText(input)).toBe(expected);
	});
});
