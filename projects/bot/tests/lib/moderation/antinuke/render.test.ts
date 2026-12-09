import {
	decodeAntiNukeIncidentAction,
	encodeAntiNukeIncidentId,
	formatAntiNukeName,
	formatAntiNukeSeconds,
	renderAntiNukeIncident
} from '#lib/moderation/antinuke/render';
import { AuditLogEvent, ButtonStyle, ComponentType } from 'discord-api-types/v10';
import type { AntiNukeIncident } from 'wolfstar-database';
import { decodeCustomIdContent } from '@wolfstar/http-framework-utilities';

describe('the custom IDs of an incident', () => {
	test('GIVEN the ID of a button THEN its verb and its incident are read back', () => {
		const customId = encodeAntiNukeIncidentId('1', 'giveBack', '42');
		// The framework splits the ID on its dots, and hands the handler of the first part the others:
		const [name, ...content] = customId.split('.');
		const decoded = decodeCustomIdContent(content);

		expect(name).toBe('antinuke');
		expect(decoded?.sessionId).toBe('1');
		expect(decodeAntiNukeIncidentAction(decoded!.action)).toEqual({ verb: 'giveBack', incidentId: '42' });
	});

	test('GIVEN an action that is not one of a button THEN nothing is read', () => {
		expect(decodeAntiNukeIncidentAction('ban:42')).toBeNull();
		expect(decodeAntiNukeIncidentAction('dismiss:abc')).toBeNull();
		expect(decodeAntiNukeIncidentAction('dismiss:42:1')).toBeNull();
	});
});

describe('formatAntiNukeSeconds', () => {
	test('GIVEN a number of seconds THEN it is written in the largest unit it is a whole number of', () => {
		expect(formatAntiNukeSeconds(90)).toBe('90s');
		expect(formatAntiNukeSeconds(300)).toBe('5m');
		expect(formatAntiNukeSeconds(7200)).toBe('2h');
		expect(formatAntiNukeSeconds(86_400)).toBe('1d');
	});
});

describe('formatAntiNukeName', () => {
	test('GIVEN a name with a masked link THEN it is shown as inline code, which Discord does not read as Markdown', () => {
		expect(formatAntiNukeName('[Verify your account](https://evil.example)')).toBe('`[Verify your account](https://evil.example)`');
	});

	test('GIVEN a backtick, line breaks or a long name THEN the code cannot be closed, and the name is cut', () => {
		expect(formatAntiNukeName('a`b\n# c')).toBe('`a\u02CBb # c`');
		expect(formatAntiNukeName('x'.repeat(100)).length).toBeLessThanOrEqual(66);
	});
});

describe('renderAntiNukeIncident', () => {
	const incident: AntiNukeIncident = {
		id: '1',
		guildId: '10',
		executorId: '20',
		category: 'Roles',
		punishment: 'StripRoles',
		outcome: 'Punished',
		detail: null,
		entries: [{ id: '5', action: AuditLogEvent.RoleCreate, targetId: '30', targetName: '[x](https://evil.example)', at: 0 }],
		actionCount: 1,
		takenRoles: ['40'],
		caseId: null,
		channelId: null,
		messageId: null,
		resolution: null,
		resolvedBy: null,
		createdAt: 0,
		resolvedAt: null
	};
	const t = (key: string, options?: Record<string, unknown>) => `${key} ${JSON.stringify(options ?? {})}`;

	test('GIVEN an action on something whose name the executor chose THEN the name is never Markdown in the message', () => {
		const body = renderAntiNukeIncident(t as never, {
			incident,
			bot: false,
			count: 4,
			window: 60,
			duration: null,
			surface: { kind: 'log', alertRoleId: null }
		});
		const text = JSON.stringify(body.components);

		expect(text).toContain('`[x](https://evil.example)` (30)');
		expect(body.allowed_mentions).toEqual({ parse: [] });
	});

	test('GIVEN an open incident with roles taken THEN it has the buttons, and a closed one has none', () => {
		const open = renderAntiNukeIncident(t as never, {
			incident,
			bot: false,
			count: 4,
			window: 60,
			duration: null,
			surface: { kind: 'log', alertRoleId: '50' }
		});
		const closed = renderAntiNukeIncident(t as never, {
			incident: { ...incident, resolution: 'Dismissed', resolvedBy: '60', resolvedAt: 0 },
			bot: false,
			count: 4,
			window: 60,
			duration: null,
			surface: { kind: 'log', alertRoleId: '50' }
		});

		expect(JSON.stringify(open.components)).toContain(`"type":${ComponentType.ActionRow},`);
		expect(open.allowed_mentions).toEqual({ parse: [], roles: ['50'] });
		expect(JSON.stringify(closed.components)).not.toContain(`"type":${ComponentType.ActionRow},`);
		expect(closed.allowed_mentions).toEqual({ parse: [] });
	});

	describe('GIVEN a direct message to the owner', () => {
		const render = (overrides: Partial<AntiNukeIncident> = {}) =>
			renderAntiNukeIncident(t as never, {
				incident: { ...incident, ...overrides },
				bot: false,
				count: 1,
				window: 60,
				duration: null,
				surface: { kind: 'directMessage', guildName: '[Server](https://evil.example)' }
			});
		const buttonsOf = (body: ReturnType<typeof render>) =>
			JSON.parse(JSON.stringify(body.components)).flatMap((top: any) =>
				(top.components ?? []).flatMap((child: any) => (child.type === ComponentType.ActionRow ? child.components : []))
			);

		test('THEN it names the server as code, inside the container, and pings nobody', () => {
			const body = render();
			const text = JSON.stringify(body.components);

			expect(body.components).toHaveLength(1);
			expect(body.components![0].type).toBe(ComponentType.Container);
			expect(text).toContain('events/anti-nuke:footerDirectMessage');
			expect(text).toContain('`[Server](https://evil.example)`');
			expect(body.allowed_mentions).toEqual({ parse: [] });
		});

		test('THEN its only button links to the incident in the log channel, and its outcome points there', () => {
			const body = render({ channelId: '70', messageId: '80' });
			const buttons = buttonsOf(body);

			expect(buttons).toEqual([
				expect.objectContaining({
					style: ButtonStyle.Link,
					url: 'https://discord.com/channels/10/70/80',
					label: expect.stringContaining('buttonOpenIncident')
				})
			]);
			expect(JSON.stringify(body.components)).toContain('events/anti-nuke:outcomeStripRolesLinked');
		});

		test('GIVEN a message but no channel THEN the text and the link both treat it as not logged', () => {
			const body = render({ channelId: null, messageId: '80' });

			expect(buttonsOf(body)).toEqual([expect.objectContaining({ url: 'https://discord.com/channels/10' })]);
			expect(JSON.stringify(body.components)).toContain('events/anti-nuke:outcomeStripRolesNoLog');
		});

		test('THEN with no message in the log channel it links to the server instead', () => {
			const body = render();
			const buttons = buttonsOf(body);

			expect(buttons).toEqual([
				expect.objectContaining({
					style: ButtonStyle.Link,
					url: 'https://discord.com/channels/10',
					label: expect.stringContaining('buttonOpenServer')
				})
			]);
			expect(JSON.stringify(body.components)).toContain('events/anti-nuke:outcomeStripRolesNoLog');
		});
	});
});
