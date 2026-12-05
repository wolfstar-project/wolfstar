import { getAntiNukeCategory, getAntiNukeWeight } from '#lib/moderation/antinuke/categories';
import { AuditLogEvent } from 'discord-api-types/v10';

const entry = (action: AuditLogEvent, keys: string[] = [], extra: { members_removed?: string } | null = null) => ({
	action,
	changes: keys.map((key) => ({ key })),
	extra
});

describe('getAntiNukeCategory', () => {
	test('GIVEN the actions of a nuke THEN each counts in its category', () => {
		expect(getAntiNukeCategory(entry(AuditLogEvent.ChannelDelete))).toBe('Channels');
		expect(getAntiNukeCategory(entry(AuditLogEvent.RoleDelete))).toBe('Roles');
		expect(getAntiNukeCategory(entry(AuditLogEvent.MemberBanAdd))).toBe('Members');
		expect(getAntiNukeCategory(entry(AuditLogEvent.WebhookCreate))).toBe('Webhooks');
		expect(getAntiNukeCategory(entry(AuditLogEvent.EmojiDelete))).toBe('Expressions');
		expect(getAntiNukeCategory(entry(AuditLogEvent.BotAdd))).toBe('Bots');
	});

	test('GIVEN an action no nuke makes THEN it is not counted', () => {
		expect(getAntiNukeCategory(entry(AuditLogEvent.MessageDelete))).toBeNull();
		expect(getAntiNukeCategory(entry(AuditLogEvent.EmojiCreate))).toBeNull();
	});

	test('GIVEN a role update THEN only a change of its permissions counts', () => {
		expect(getAntiNukeCategory(entry(AuditLogEvent.RoleUpdate, ['name', 'color']))).toBeNull();
		expect(getAntiNukeCategory(entry(AuditLogEvent.RoleUpdate, ['permissions']))).toBe('Roles');
	});

	test('GIVEN an update of the server THEN only a change of what a nuke goes after counts', () => {
		expect(getAntiNukeCategory(entry(AuditLogEvent.GuildUpdate, ['afk_timeout']))).toBeNull();
		expect(getAntiNukeCategory(entry(AuditLogEvent.GuildUpdate, ['vanity_url_code']))).toBe('Server');
	});
});

describe('getAntiNukeWeight', () => {
	test('GIVEN a prune THEN it stands for every member it removed, and any other entry for one action', () => {
		expect(getAntiNukeWeight(entry(AuditLogEvent.MemberPrune, [], { members_removed: '12' }))).toBe(12);
		expect(getAntiNukeWeight(entry(AuditLogEvent.MemberPrune, [], { members_removed: '0' }))).toBe(1);
		expect(getAntiNukeWeight(entry(AuditLogEvent.ChannelDelete))).toBe(1);
	});
});
