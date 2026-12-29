import {
	getAntiRaidIncidentActionsChange,
	getAntiRaidIncidentActionsRestore,
	getAntiRaidSlowmodeChange,
	getAntiRaidStepBlock,
	getAntiRaidVerificationChange,
	getBlockedAntiRaidSteps,
	getEnabledAntiRaidSteps,
	MaximumIncidentActionDuration,
	mergeAntiRaidResponseStates,
	parseAntiRaidResponseState,
	shouldRestoreAntiRaidChange,
	takesAntiRaidSlowmode
} from '#lib/moderation/antiraid/response';
import { ChannelType, GuildVerificationLevel } from 'discord-api-types/v10';

const off = { antiRaidNativeBlock: false, antiRaidRaiseVerification: false, antiRaidLockdown: false, antiRaidSlowmode: 0 };
const all = { manageGuild: true, manageChannels: true, manageRoles: true };
const iso = (time: number) => new Date(time).toISOString();

describe('getEnabledAntiRaidSteps', () => {
	test('GIVEN every switch off THEN no step runs', () => {
		expect(getEnabledAntiRaidSteps(off)).toEqual([]);
	});

	test('GIVEN every switch on THEN the pause runs first, then the level, the lockdown and the slowmode', () => {
		const settings = { antiRaidNativeBlock: true, antiRaidRaiseVerification: true, antiRaidLockdown: true, antiRaidSlowmode: 30 };
		expect(getEnabledAntiRaidSteps(settings)).toEqual(['NativeBlock', 'Verification', 'Lockdown', 'Slowmode']);
	});
});

describe('getAntiRaidStepBlock', () => {
	test('GIVEN no Manage Server THEN the pause and the level are blocked, the channels are not', () => {
		const permissions = { ...all, manageGuild: false };
		expect(getAntiRaidStepBlock('NativeBlock', permissions, 1)).toEqual({ kind: 'MissingPermission', permission: 'ManageGuild' });
		expect(getAntiRaidStepBlock('Verification', permissions, 1)).toEqual({ kind: 'MissingPermission', permission: 'ManageGuild' });
		expect(getAntiRaidStepBlock('Lockdown', permissions, 1)).toBeNull();
		expect(getAntiRaidStepBlock('Slowmode', permissions, 1)).toBeNull();
	});

	test('GIVEN no Manage Roles THEN only the lockdown is blocked', () => {
		const permissions = { ...all, manageRoles: false };
		expect(getAntiRaidStepBlock('Lockdown', permissions, 1)).toEqual({ kind: 'MissingPermission', permission: 'ManageRoles' });
		expect(getAntiRaidStepBlock('Slowmode', permissions, 1)).toBeNull();
	});

	test('GIVEN no lockdown channel THEN the steps on channels say so before a permission', () => {
		const none = { manageGuild: false, manageChannels: false, manageRoles: false };
		expect(getAntiRaidStepBlock('Lockdown', none, 0)).toEqual({ kind: 'NoChannels' });
		expect(getAntiRaidStepBlock('Slowmode', none, 0)).toEqual({ kind: 'NoChannels' });
	});

	test('GIVEN steps that are off THEN /antiraid show reports nothing for them', () => {
		const none = { manageGuild: false, manageChannels: false, manageRoles: false };
		expect(getBlockedAntiRaidSteps(off, none, 0)).toEqual([]);
		expect(getBlockedAntiRaidSteps({ ...off, antiRaidSlowmode: 10 }, none, 2)).toEqual([
			{ step: 'Slowmode', block: { kind: 'MissingPermission', permission: 'ManageChannels' } }
		]);
	});
});

describe('the verification level', () => {
	test('GIVEN a lower level THEN it is raised to the highest, keeping the old one', () => {
		expect(getAntiRaidVerificationChange(GuildVerificationLevel.Low)).toEqual({
			previous: GuildVerificationLevel.Low,
			applied: GuildVerificationLevel.VeryHigh
		});
	});

	test('GIVEN the highest level already THEN nothing changes', () => {
		expect(getAntiRaidVerificationChange(GuildVerificationLevel.VeryHigh)).toBeNull();
	});

	test('GIVEN the level a moderator changed meanwhile THEN it is kept', () => {
		const change = { previous: GuildVerificationLevel.Low, applied: GuildVerificationLevel.VeryHigh };
		expect(shouldRestoreAntiRaidChange(change, GuildVerificationLevel.VeryHigh)).toBe(true);
		expect(shouldRestoreAntiRaidChange(change, GuildVerificationLevel.Medium)).toBe(false);
	});
});

describe('the slowmode', () => {
	test('GIVEN a faster channel THEN the slowmode is set; a slower one is left alone', () => {
		expect(getAntiRaidSlowmodeChange(0, 30)).toEqual({ previous: 0, applied: 30 });
		expect(getAntiRaidSlowmodeChange(60, 30)).toBeNull();
		expect(getAntiRaidSlowmodeChange(30, 30)).toBeNull();
	});

	test('GIVEN the type of a channel THEN only the ones Discord slows down take it', () => {
		expect(takesAntiRaidSlowmode(ChannelType.GuildText)).toBe(true);
		expect(takesAntiRaidSlowmode(ChannelType.GuildForum)).toBe(true);
		expect(takesAntiRaidSlowmode(ChannelType.GuildAnnouncement)).toBe(false);
		expect(takesAntiRaidSlowmode(ChannelType.GuildCategory)).toBe(false);
	});
});

describe('the pause of the invites and the direct messages', () => {
	const now = 1_000_000;

	test('GIVEN nothing paused THEN both are paused until raid mode ends', () => {
		const change = getAntiRaidIncidentActionsChange({ invites: null, dms: null }, now + 900_000, now);
		expect(change).toEqual({ previous: { invites: null, dms: null }, applied: { invites: iso(now + 900_000), dms: iso(now + 900_000) } });
	});

	test('GIVEN a raid mode longer than Discord allows THEN the pause stops at its limit', () => {
		const change = getAntiRaidIncidentActionsChange({ invites: null, dms: null }, now + 2 * MaximumIncidentActionDuration, now);
		expect(change?.applied.invites).toBe(iso(now + MaximumIncidentActionDuration));
	});

	test('GIVEN a longer pause the server set THEN it is kept', () => {
		const later = iso(now + 3_600_000);
		const change = getAntiRaidIncidentActionsChange({ invites: later, dms: null }, now + 900_000, now);
		expect(change?.applied).toEqual({ invites: later, dms: iso(now + 900_000) });
		expect(getAntiRaidIncidentActionsChange({ invites: later, dms: later }, now + 900_000, now)).toBeNull();
	});

	test('GIVEN raid mode ended early THEN both pauses end', () => {
		const change = { previous: { invites: null, dms: null }, applied: { invites: iso(now + 900_000), dms: iso(now + 900_000) } };
		expect(getAntiRaidIncidentActionsRestore(change, change.applied, now + 60_000)).toEqual({
			invites_disabled_until: null,
			dms_disabled_until: null
		});
	});

	test('GIVEN an earlier pause that still runs THEN it is given back', () => {
		const earlier = iso(now + 120_000);
		const change = { previous: { invites: earlier, dms: null }, applied: { invites: iso(now + 900_000), dms: iso(now + 900_000) } };
		expect(getAntiRaidIncidentActionsRestore(change, change.applied, now + 60_000)).toEqual({
			invites_disabled_until: earlier,
			dms_disabled_until: null
		});
	});

	test('GIVEN a pause that ran out, or that a moderator changed THEN nothing is sent for it', () => {
		const change = { previous: { invites: null, dms: null }, applied: { invites: iso(now + 900_000), dms: iso(now + 900_000) } };
		expect(getAntiRaidIncidentActionsRestore(change, change.applied, now + 900_000)).toBeNull();
		expect(getAntiRaidIncidentActionsRestore(change, { invites: null, dms: change.applied.dms }, now)).toEqual({ dms_disabled_until: null });
	});
});

describe('parseAntiRaidResponseState', () => {
	test('GIVEN a state written by the bot THEN it reads back the same', () => {
		const state = {
			startedAt: 5,
			nativeBlock: { previous: { invites: null, dms: null }, applied: { invites: iso(10), dms: iso(10) } },
			verification: { previous: 1, applied: 4 },
			lockdownChannels: ['10', '11'],
			slowmodes: [{ channelId: '10', previous: 0, applied: 30 }]
		};
		// What Redis holds is the JSON of the state:
		const stored = JSON.stringify(state);
		expect(parseAntiRaidResponseState(JSON.parse(stored))).toEqual(state);
	});

	test('GIVEN broken entries THEN they are dropped, and a value that is not a state is refused', () => {
		const parsed = parseAntiRaidResponseState({
			startedAt: 5,
			nativeBlock: 'x',
			verification: { previous: 9, applied: 4 },
			lockdownChannels: ['10', 3],
			slowmodes: [{ channelId: '10', previous: -1, applied: 30 }]
		});
		expect(parsed).toEqual({ startedAt: 5, nativeBlock: null, verification: null, lockdownChannels: ['10'], slowmodes: [] });
		expect(parseAntiRaidResponseState({ lockdownChannels: [], slowmodes: [] })).toBeNull();
		expect(parseAntiRaidResponseState(null)).toBeNull();
	});
});

describe('mergeAntiRaidResponseStates', () => {
	test('GIVEN what an older raid mode left THEN each change keeps the oldest value, and the newer mode owns the state', () => {
		const older = {
			startedAt: 1,
			nativeBlock: null,
			verification: { previous: GuildVerificationLevel.Low, applied: GuildVerificationLevel.VeryHigh },
			lockdownChannels: ['10'],
			slowmodes: [{ channelId: '10', previous: 0, applied: 30 }]
		};
		const newer = {
			startedAt: 2,
			nativeBlock: null,
			verification: null,
			lockdownChannels: ['10', '11'],
			slowmodes: [
				{ channelId: '10', previous: 30, applied: 60 },
				{ channelId: '11', previous: 5, applied: 60 }
			]
		};

		expect(mergeAntiRaidResponseStates(older, newer)).toEqual({
			startedAt: 2,
			nativeBlock: null,
			verification: { previous: GuildVerificationLevel.Low, applied: GuildVerificationLevel.VeryHigh },
			lockdownChannels: ['10', '11'],
			slowmodes: [
				{ channelId: '10', previous: 0, applied: 60 },
				{ channelId: '11', previous: 5, applied: 60 }
			]
		});
	});

	test('GIVEN a moderator changed a value between the two raid modes THEN the newer change keeps what the moderator set', () => {
		const older = {
			startedAt: 1,
			nativeBlock: { previous: { invites: null, dms: null }, applied: { invites: iso(5000), dms: iso(5000) } },
			verification: { previous: GuildVerificationLevel.Low, applied: GuildVerificationLevel.VeryHigh },
			lockdownChannels: [],
			slowmodes: [{ channelId: '10', previous: 0, applied: 30 }]
		};
		const newer = {
			startedAt: 2,
			nativeBlock: { previous: { invites: iso(6000), dms: null }, applied: { invites: iso(9000), dms: iso(9000) } },
			verification: { previous: GuildVerificationLevel.Medium, applied: GuildVerificationLevel.VeryHigh },
			lockdownChannels: [],
			slowmodes: [{ channelId: '10', previous: 10, applied: 60 }]
		};

		expect(mergeAntiRaidResponseStates(older, newer)).toEqual(newer);
	});

	test('GIVEN the newer raid mode started from what the older one applied THEN the pause keeps the oldest value', () => {
		const older = {
			startedAt: 1,
			nativeBlock: { previous: { invites: null, dms: null }, applied: { invites: iso(5000), dms: iso(5000) } },
			verification: null,
			lockdownChannels: [],
			slowmodes: []
		};
		const newer = {
			...older,
			startedAt: 2,
			nativeBlock: { previous: { invites: iso(5000), dms: iso(5000) }, applied: { invites: iso(9000), dms: iso(9000) } }
		};

		expect(mergeAntiRaidResponseStates(older, newer).nativeBlock).toEqual({
			previous: { invites: null, dms: null },
			applied: { invites: iso(9000), dms: iso(9000) }
		});
	});
});
