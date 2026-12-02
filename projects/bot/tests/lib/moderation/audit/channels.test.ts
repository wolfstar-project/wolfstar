import { getChannelUpdateAuditKeys } from '#lib/moderation/audit/channels';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('getChannelUpdateAuditKeys', () => {
	const channelId = '254360814063058945';
	const bits = (allow: bigint, deny: bigint) => ({ allow, deny });
	const none = new Map<string, { allow: bigint; deny: bigint }>();

	test('GIVEN a thread THEN only its own entry is awaited', () => {
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: true, propertiesChanged: true, previousOverwrites: none, nextOverwrites: none })
		).toEqual([{ action: AuditLogEvent.ThreadUpdate, targetId: channelId }]);
	});

	test('GIVEN only a rename THEN only the entry of the channel is awaited, never one of its overwrites', () => {
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, propertiesChanged: true, previousOverwrites: none, nextOverwrites: none })
		).toEqual([{ action: AuditLogEvent.ChannelUpdate, targetId: channelId }]);
	});

	test('GIVEN only an overwrite changed THEN only the update of the overwrites is awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['1', bits(3n, 0n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, propertiesChanged: false, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([{ action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId }]);
	});

	test('GIVEN an overwrite added and one removed THEN their creation and deletion are awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['2', bits(0n, 4n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, propertiesChanged: false, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([
			{ action: AuditLogEvent.ChannelOverwriteCreate, targetId: channelId },
			{ action: AuditLogEvent.ChannelOverwriteDelete, targetId: channelId }
		]);
	});

	test('GIVEN an empty overwrite added, which the log does not show THEN its creation is not awaited', () => {
		const next = new Map([['2', bits(0n, 0n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, propertiesChanged: false, previousOverwrites: none, nextOverwrites: next })
		).toEqual([]);
	});

	test('GIVEN a rename and an overwrite changed together THEN both entries are awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['1', bits(1n, 2n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, propertiesChanged: true, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([
			{ action: AuditLogEvent.ChannelUpdate, targetId: channelId },
			{ action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId }
		]);
	});
});
