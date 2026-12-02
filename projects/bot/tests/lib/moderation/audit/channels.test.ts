import { getChangedChannelValues, getChannelUpdateAuditKeys } from '#lib/moderation/audit/channels';
import { AuditLogEvent } from 'discord-api-types/v10';

describe('getChannelUpdateAuditKeys', () => {
	const channelId = '254360814063058945';
	const bits = (allow: bigint, deny: bigint) => ({ allow, deny });
	const none = new Map<string, { allow: bigint; deny: bigint }>();

	test('GIVEN a renamed thread THEN only its own entry is awaited, of a change of its name', () => {
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: true, changedValues: { name: 'n' }, previousOverwrites: none, nextOverwrites: none })
		).toEqual([{ action: AuditLogEvent.ThreadUpdate, targetId: channelId, fields: ['name'], values: { name: 'n' } }]);
	});

	test('GIVEN only a rename THEN only the entry of the channel is awaited, of a change of its name, never one of its overwrites', () => {
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, changedValues: { name: 'n' }, previousOverwrites: none, nextOverwrites: none })
		).toEqual([{ action: AuditLogEvent.ChannelUpdate, targetId: channelId, fields: ['name'], values: { name: 'n' } }]);
	});

	test('GIVEN only an overwrite changed THEN only the update of the overwrites is awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['1', bits(3n, 0n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, changedValues: {}, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([{ action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId }]);
	});

	test('GIVEN an overwrite added and one removed THEN their creation and deletion are awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['2', bits(0n, 4n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, changedValues: {}, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([
			{ action: AuditLogEvent.ChannelOverwriteCreate, targetId: channelId },
			{ action: AuditLogEvent.ChannelOverwriteDelete, targetId: channelId }
		]);
	});

	test('GIVEN an empty overwrite added, which the log does not show THEN its creation is not awaited', () => {
		const next = new Map([['2', bits(0n, 0n)]]);
		expect(getChannelUpdateAuditKeys(channelId, { thread: false, changedValues: {}, previousOverwrites: none, nextOverwrites: next })).toEqual(
			[]
		);
	});

	test('GIVEN a rename and an overwrite changed together THEN both entries are awaited', () => {
		const previous = new Map([['1', bits(1n, 0n)]]);
		const next = new Map([['1', bits(1n, 2n)]]);
		expect(
			getChannelUpdateAuditKeys(channelId, { thread: false, changedValues: { name: 'n' }, previousOverwrites: previous, nextOverwrites: next })
		).toEqual([
			{ action: AuditLogEvent.ChannelUpdate, targetId: channelId, fields: ['name'], values: { name: 'n' } },
			{ action: AuditLogEvent.ChannelOverwriteUpdate, targetId: channelId }
		]);
	});
});

describe('getChangedChannelValues', () => {
	const channel = {
		name: 'a',
		parentId: null,
		type: 0,
		position: 1,
		nsfw: false,
		topic: null,
		rateLimitPerUser: 0,
		bitrate: null,
		userLimit: null
	};

	test('GIVEN the same channel THEN no field changed', () => {
		expect(Object.keys(getChangedChannelValues(channel, { ...channel }))).toEqual([]);
	});

	test('GIVEN a rename and a new topic THEN the fields are named as the audit log names them', () => {
		expect(Object.keys(getChangedChannelValues(channel, { ...channel, name: 'b', topic: 'hello' }))).toEqual(['name', 'topic']);
	});

	test('GIVEN a new category and slowmode THEN their fields are named as the audit log names them', () => {
		expect(Object.keys(getChangedChannelValues(channel, { ...channel, parentId: '9', rateLimitPerUser: 5 }))).toEqual([
			'parent_id',
			'rate_limit_per_user'
		]);
	});
});
