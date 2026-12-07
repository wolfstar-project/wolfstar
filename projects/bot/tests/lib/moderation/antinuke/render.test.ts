import {
	decodeAntiNukeIncidentAction,
	encodeAntiNukeIncidentId,
	formatAntiNukeName,
	formatAntiNukeSeconds,
	renderAntiNukeIncident
} from '#lib/moderation/antinuke/render';
import { AuditLogEvent, ComponentType } from 'discord-api-types/v10';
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
			alertRoleId: null,
			buttons: true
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
			alertRoleId: '50',
			buttons: true
		});
		const closed = renderAntiNukeIncident(t as never, {
			incident: { ...incident, resolution: 'Dismissed', resolvedBy: '60', resolvedAt: 0 },
			bot: false,
			count: 4,
			window: 60,
			duration: null,
			alertRoleId: '50',
			buttons: true
		});

		expect(JSON.stringify(open.components)).toContain(`"type":${ComponentType.ActionRow},`);
		expect(open.allowed_mentions).toEqual({ parse: [], roles: ['50'] });
		expect(JSON.stringify(closed.components)).not.toContain(`"type":${ComponentType.ActionRow},`);
		expect(closed.allowed_mentions).toEqual({ parse: [] });
	});
});
