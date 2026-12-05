import { toAntiNukeAction } from '#lib/moderation/antinuke/track';
import { AuditLogEvent } from 'discord-api-types/v10';

const entry = (action: AuditLogEvent, targetId: string | null, changes: { key: string; old?: unknown; new?: unknown }[] = []) => ({
	id: '900',
	action,
	targetId,
	changes,
	extra: null
});

describe('toAntiNukeAction', () => {
	test('GIVEN a ban or a kick THEN it is counted by its target, so the case of the same ban is the same action', () => {
		expect(toAntiNukeAction(entry(AuditLogEvent.MemberBanAdd, '5'), 0)?.id).toBe('ban:5');
		expect(toAntiNukeAction(entry(AuditLogEvent.MemberKick, '5'), 0)?.id).toBe('kick:5');
	});

	test('GIVEN another action THEN it is counted by the ID of its entry, with the name of what it was done to', () => {
		expect(toAntiNukeAction(entry(AuditLogEvent.ChannelDelete, '7', [{ key: 'name', old: 'general' }]), 10)).toEqual({
			id: '900',
			category: 'Channels',
			weight: 1,
			entry: { id: '900', action: AuditLogEvent.ChannelDelete, targetId: '7', targetName: 'general', at: 10 }
		});
	});

	test('GIVEN an action that is not counted THEN there is none', () => {
		expect(toAntiNukeAction(entry(AuditLogEvent.MessageDelete, '7'), 0)).toBeNull();
	});
});
