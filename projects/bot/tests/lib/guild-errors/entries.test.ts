import {
	addGuildError,
	getGuildErrorId,
	getMissingPermissionBits,
	getPermissionNames,
	GuildErrorRetention,
	MaximumGuildErrors,
	parseGuildErrorReport
} from '#lib/guild-errors/entries';
import type { GuildErrorReport } from '#lib/guild-errors/entries';
import { PermissionFlagsBits } from 'discord-api-types/v10';

const missingSend: GuildErrorReport = {
	source: { _tag: 'Log', key: 'logsMemberAdd' },
	cause: { _tag: 'MissingPermissions', permissions: ['SendMessages'] },
	channelId: '1'
};

describe('getGuildErrorId', () => {
	test('GIVEN the same failure with other missing permissions THEN the ID is the same', () => {
		const other: GuildErrorReport = { ...missingSend, cause: { _tag: 'MissingPermissions', permissions: ['EmbedLinks'] } };
		expect(getGuildErrorId(other)).toBe(getGuildErrorId(missingSend));
	});

	test('GIVEN undos of two cases of the same task THEN the ID is the same', () => {
		const undo = (caseId: number): GuildErrorReport => ({
			source: { _tag: 'ModerationUndo', task: 'moderationEndMute', caseId },
			cause: { _tag: 'DiscordRefused', code: 50_013 },
			channelId: null
		});
		expect(getGuildErrorId(undo(1))).toBe(getGuildErrorId(undo(2)));
	});

	test('GIVEN another channel, setting or error code THEN the ID differs', () => {
		const id = getGuildErrorId(missingSend);
		expect(getGuildErrorId({ ...missingSend, channelId: '2' })).not.toBe(id);
		expect(getGuildErrorId({ ...missingSend, source: { _tag: 'Log', key: 'logsMemberRemove' } })).not.toBe(id);
		expect(getGuildErrorId({ ...missingSend, cause: { _tag: 'DiscordRefused', code: 50_001 } })).not.toBe(
			getGuildErrorId({ ...missingSend, cause: { _tag: 'DiscordRefused', code: 50_013 } })
		);
	});
});

describe('getMissingPermissionBits', () => {
	test('GIVEN a bot that lacks a permission THEN only that one is missing', () => {
		const required = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages;
		expect(getMissingPermissionBits(PermissionFlagsBits.ViewChannel, required)).toBe(PermissionFlagsBits.SendMessages);
	});

	test('GIVEN an administrator THEN nothing is missing', () => {
		expect(getMissingPermissionBits(PermissionFlagsBits.Administrator, PermissionFlagsBits.SendMessages)).toBe(0n);
	});
});

describe('getPermissionNames', () => {
	test('GIVEN a bit field THEN it returns the names of its permissions', () => {
		expect(getPermissionNames(PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.SendMessages)).toEqual(['SendMessages', 'EmbedLinks']);
	});
});

describe('addGuildError', () => {
	test('GIVEN the same failure twice THEN it is one entry with a count of 2 and both times', () => {
		const entries = addGuildError(addGuildError([], missingSend, 1000), missingSend, 2000);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ count: 2, firstAt: 1000, lastAt: 2000 });
	});

	test('GIVEN a failure that happens again THEN it moves to the top', () => {
		const other: GuildErrorReport = { ...missingSend, channelId: '2' };
		const entries = addGuildError(addGuildError(addGuildError([], missingSend, 1), other, 2), missingSend, 3);
		expect(entries.map((entry) => entry.channelId)).toEqual(['1', '2']);
	});

	test('GIVEN an entry older than the retention THEN it is dropped', () => {
		const old = addGuildError([], { ...missingSend, channelId: '2' }, 0);
		expect(addGuildError(old, missingSend, GuildErrorRetention + 1)).toHaveLength(1);
	});

	test('GIVEN more different failures than the maximum THEN the oldest are dropped', () => {
		let entries = addGuildError([], missingSend, 0);
		for (let i = 1; i <= MaximumGuildErrors; i++) {
			entries = addGuildError(entries, { ...missingSend, channelId: `c${i}` }, i);
		}
		expect(entries).toHaveLength(MaximumGuildErrors);
		expect(entries.some((entry) => entry.channelId === '1')).toBe(false);
	});
});

describe('getGuildErrorId of the log of a rule', () => {
	const ruleLog = (ruleId: string, ruleName: string): GuildErrorReport => ({
		source: { _tag: 'AutoModerationRuleLog', ruleId, ruleName },
		cause: { _tag: 'ChannelDeleted' },
		channelId: '254360814063058944'
	});

	test('GIVEN two rules logging to one channel THEN each has its own failure', () => {
		expect(getGuildErrorId(ruleLog('rule-1', 'A'))).not.toBe(getGuildErrorId(ruleLog('rule-2', 'A')));
	});

	test('GIVEN a rule that was renamed THEN its failure stays the same', () => {
		expect(getGuildErrorId(ruleLog('rule-1', 'A'))).toBe(getGuildErrorId(ruleLog('rule-1', 'B')));
	});
});

describe('parseGuildErrorReport', () => {
	test('GIVEN a stored report THEN it reads it back', () => {
		expect(parseGuildErrorReport(structuredClone(missingSend))).toEqual(missingSend);
	});

	test('GIVEN the stored report of the log of a rule THEN it reads it back', () => {
		const ruleLog: GuildErrorReport = {
			source: { _tag: 'AutoModerationRuleLog', ruleId: 'rule-1', ruleName: 'No invites' },
			cause: { _tag: 'MissingPermissions', permissions: ['EmbedLinks'] },
			channelId: '254360814063058944'
		};
		expect(parseGuildErrorReport(structuredClone(ruleLog))).toEqual(ruleLog);
	});

	test('GIVEN a report of an unknown shape THEN it returns null', () => {
		expect(parseGuildErrorReport({ ...missingSend, cause: { _tag: 'Unknown' } })).toBeNull();
		expect(parseGuildErrorReport({ ...missingSend, channelId: 1 })).toBeNull();
		expect(parseGuildErrorReport('text')).toBeNull();
	});
});
