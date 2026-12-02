import { getAuditKeys } from '#lib/moderation/audit/targets';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('getAuditKeys', () => {
	test('GIVEN a channel delete THEN it is keyed by its target', () => {
		expect(getAuditKeys({ action: AuditLogEvent.ChannelDelete, targetId: '1', changes: [] })).toEqual([
			{ action: AuditLogEvent.ChannelDelete, targetId: '1' }
		]);
	});

	test('GIVEN a webhook delete THEN it is keyed by the channel of its changes', () => {
		const changes = [{ key: 'channel_id', old: '9' }] as never;
		expect(getAuditKeys({ action: AuditLogEvent.WebhookDelete, targetId: '5', changes })).toEqual([
			{ action: AuditLogEvent.WebhookDelete, targetId: '9' }
		]);
	});

	test('GIVEN a webhook create THEN the new channel is the key', () => {
		const changes = [{ key: 'channel_id', new: '8' }] as never;
		expect(getAuditKeys({ action: AuditLogEvent.WebhookCreate, targetId: '5', changes })).toEqual([
			{ action: AuditLogEvent.WebhookCreate, targetId: '8' }
		]);
	});

	test('GIVEN an invite delete THEN it is keyed by its code', () => {
		const changes = [{ key: 'code', old: 'abc' }] as never;
		expect(getAuditKeys({ action: AuditLogEvent.InviteDelete, targetId: null, changes })).toEqual([
			{ action: AuditLogEvent.InviteDelete, targetId: 'abc' }
		]);
	});

	test('GIVEN a thread update THEN it is keyed by the thread, which the channel update log waits on', () => {
		expect(getAuditKeys({ action: AuditLogEvent.ThreadUpdate, targetId: '3', changes: [] })).toEqual([
			{ action: AuditLogEvent.ThreadUpdate, targetId: '3' }
		]);
	});

	test('GIVEN a member kick THEN nothing is kept', () => {
		expect(getAuditKeys({ action: AuditLogEvent.MemberKick, targetId: '1', changes: [] })).toEqual([]);
	});

	test('GIVEN a webhook entry with no channel change THEN nothing is kept', () => {
		expect(getAuditKeys({ action: AuditLogEvent.WebhookUpdate, targetId: '5', changes: [] })).toEqual([]);
	});

	test('GIVEN a tracked entry with no target THEN nothing is kept', () => {
		expect(getAuditKeys({ action: AuditLogEvent.RoleDelete, targetId: null, changes: [] })).toEqual([]);
	});
});
