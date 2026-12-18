import { readSettings } from '#lib/database';
import { clearLocalAntiRaidModes, startAntiRaidMode } from '#lib/moderation/antiraid/mode';
import type { AntiRaidMode } from '#lib/moderation/antiraid/mode';
import { applyAntiRaidResponse, restoreAntiRaidResponse } from '#lib/moderation/antiraid/respond';
import { clearLocalAntiRaidResponseStates } from '#lib/moderation/antiraid/saved';
import { changeLockdownChannels } from '#lib/moderation/lockdownChannels';
import { lockdowns, LockdownType } from '#lib/structures/managers/LockdownManager';
import { container } from '@wolfstar/http-framework';
import { ChannelType, GuildVerificationLevel, PermissionFlagsBits } from 'discord-api-types/v10';
import type { AntiRaidSettings } from 'wolfstar-database';

vi.mock('#lib/database', () => ({ readSettings: vi.fn() }));
vi.mock('#lib/moderation/lockdownChannels', () => ({ changeLockdownChannels: vi.fn() }));

const guildId = '100';
const now = 1_000_000;
const mode: AntiRaidMode = { startedAt: now, endsAt: now + 900_000, trigger: { kind: 'Automatic', joins: 10 } };

const settings = (overrides: Partial<AntiRaidSettings> = {}): AntiRaidSettings => ({
	antiRaidEnabled: true,
	antiRaidThreshold: 10,
	antiRaidWindow: 30,
	antiRaidDuration: 900,
	antiRaidKickMembers: false,
	antiRaidNativeBlock: false,
	antiRaidLockdown: false,
	antiRaidRaiseVerification: false,
	antiRaidSlowmode: 0,
	antiRaidLogChannel: null,
	antiRaidAlertRole: null,
	...overrides
});

/**
 * A server as the API and the gateway answer for it, which the edits of the bot change.
 */
function createServer(granted: bigint) {
	const server = {
		verification_level: GuildVerificationLevel.Low as GuildVerificationLevel,
		incidents_data: null as { invites_disabled_until: string | null; dms_disabled_until: string | null } | null,
		channels: new Map<string, { type: ChannelType; rate_limit_per_user: number }>([
			['10', { type: ChannelType.GuildText, rate_limit_per_user: 0 }],
			['11', { type: ChannelType.GuildText, rate_limit_per_user: 120 }],
			['12', { type: ChannelType.GuildCategory, rate_limit_per_user: 0 }]
		])
	};
	const api = {
		guilds: {
			get: vi.fn(async () => ({ verification_level: server.verification_level, incidents_data: server.incidents_data })),
			edit: vi.fn(async (_: string, body: { verification_level: GuildVerificationLevel }) => {
				server.verification_level = body.verification_level;
			}),
			editIncidentActions: vi.fn(async (_: string, body: { invites_disabled_until?: string | null; dms_disabled_until?: string | null }) => {
				server.incidents_data = {
					invites_disabled_until: body.invites_disabled_until ?? null,
					dms_disabled_until: body.dms_disabled_until ?? null
				};
			})
		},
		channels: {
			get: vi.fn(async (id: string) => {
				const channel = server.channels.get(id);
				if (channel === undefined) {
					throw new Error('Unknown Channel');
				}
				return { id, ...channel };
			}),
			edit: vi.fn(async (id: string, body: { rate_limit_per_user: number }) => {
				server.channels.get(id)!.rate_limit_per_user = body.rate_limit_per_user;
			})
		}
	};
	const me = { fetchPermissions: async () => ({ has: (bit: bigint) => (granted & bit) === bit }) };
	Object.assign(container, { gatewayClient: { api, members: { fetchMe: async () => me } } });
	return { server, api };
}

const AllPermissions = PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles;

describe('the response of raid mode', () => {
	const original = container.redis;

	beforeEach(() => {
		container.redis = { status: 'end' } as never;
		Object.assign(container, { logger: { debug: vi.fn(), info: vi.fn(), error: vi.fn() } });
		clearLocalAntiRaidResponseStates();
		clearLocalAntiRaidModes();
		vi.mocked(readSettings).mockResolvedValue({ moderationLockdownChannels: ['10', '11', '12'] } as never);
		vi.mocked(changeLockdownChannels).mockResolvedValue([]);
	});

	afterEach(() => {
		container.redis = original;
		vi.restoreAllMocks();
	});

	test('GIVEN every step off THEN the server is not touched', async () => {
		const { api } = createServer(AllPermissions);
		expect(await applyAntiRaidResponse(guildId, mode, settings(), now)).toEqual({ report: [], state: null });
		expect(api.guilds.get).not.toHaveBeenCalled();
	});

	test('GIVEN the pause and the level THEN both change, and the end gives both back', async () => {
		const { server } = createServer(AllPermissions);
		const { report } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidNativeBlock: true, antiRaidRaiseVerification: true }), now);

		expect(report).toEqual([
			{ step: 'NativeBlock', outcome: { kind: 'Done' } },
			{ step: 'Verification', outcome: { kind: 'Done' } }
		]);
		expect(server.verification_level).toBe(GuildVerificationLevel.VeryHigh);
		expect(server.incidents_data?.invites_disabled_until).toBe(new Date(mode.endsAt).toISOString());

		const restored = await restoreAntiRaidResponse(guildId, mode.startedAt, null, now + 60_000);
		expect(restored).toEqual([
			{ step: 'NativeBlock', outcome: { kind: 'Done' } },
			{ step: 'Verification', outcome: { kind: 'Done' } }
		]);
		expect(server.verification_level).toBe(GuildVerificationLevel.Low);
		expect(server.incidents_data).toEqual({ invites_disabled_until: null, dms_disabled_until: null });

		// Given back once:
		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, null, now + 60_000)).toEqual([]);
	});

	test('GIVEN a step Discord refuses THEN the others still run and the report says which failed', async () => {
		const { server, api } = createServer(AllPermissions);
		api.guilds.editIncidentActions.mockRejectedValueOnce(new Error('Missing Access'));

		const { report } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidNativeBlock: true, antiRaidRaiseVerification: true }), now);
		expect(report).toEqual([
			{ step: 'NativeBlock', outcome: { kind: 'Failed' } },
			{ step: 'Verification', outcome: { kind: 'Done' } }
		]);
		expect(server.verification_level).toBe(GuildVerificationLevel.VeryHigh);
	});

	test('GIVEN the bot without Manage Server THEN the pause and the level are reported, not tried', async () => {
		const { api } = createServer(PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles);
		const { report, state } = await applyAntiRaidResponse(
			guildId,
			mode,
			settings({ antiRaidNativeBlock: true, antiRaidRaiseVerification: true }),
			now
		);

		const blocked = { kind: 'Blocked', block: { kind: 'MissingPermission', permission: 'ManageGuild' } };
		expect(report).toEqual([
			{ step: 'NativeBlock', outcome: blocked },
			{ step: 'Verification', outcome: blocked }
		]);
		expect(state).toBeNull();
		expect(api.guilds.edit).not.toHaveBeenCalled();
	});

	test('GIVEN a level a moderator lowered during raid mode THEN the end keeps it', async () => {
		const { server } = createServer(AllPermissions);
		await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		server.verification_level = GuildVerificationLevel.Medium;

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, null, now)).toEqual([{ step: 'Verification', outcome: { kind: 'Already' } }]);
		expect(server.verification_level).toBe(GuildVerificationLevel.Medium);
	});

	test('GIVEN a restart that lost the state THEN the job of the end still gives the level back', async () => {
		const { server } = createServer(AllPermissions);
		const { state } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		clearLocalAntiRaidResponseStates();

		const restored = await restoreAntiRaidResponse(guildId, mode.startedAt, state!.verification, now);
		expect(restored).toEqual([{ step: 'Verification', outcome: { kind: 'Done' } }]);
		expect(server.verification_level).toBe(GuildVerificationLevel.Low);
	});

	test('GIVEN the end of an older raid mode THEN what a newer one changed is left alone', async () => {
		const { server } = createServer(AllPermissions);
		await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt - 1, null, now)).toEqual([]);
		expect(server.verification_level).toBe(GuildVerificationLevel.VeryHigh);
	});

	test('GIVEN a level Discord refuses to give back THEN it is kept for /antiraid end', async () => {
		const { server, api } = createServer(AllPermissions);
		await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		api.guilds.edit.mockRejectedValueOnce(new Error('Internal Server Error'));

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, null, now)).toEqual([{ step: 'Verification', outcome: { kind: 'Failed' } }]);
		expect(await restoreAntiRaidResponse(guildId, undefined, null, now)).toEqual([{ step: 'Verification', outcome: { kind: 'Done' } }]);
		expect(server.verification_level).toBe(GuildVerificationLevel.Low);
	});

	test('GIVEN what an earlier raid mode could not give back THEN a newer one keeps it and gives it back at its end', async () => {
		const { server, api } = createServer(AllPermissions);
		await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		api.guilds.edit.mockRejectedValueOnce(new Error('Internal Server Error'));
		await restoreAntiRaidResponse(guildId, mode.startedAt, null, now + 1000);

		// The level is still raised, so the newer raid mode has nothing of its own to change:
		const newer: AntiRaidMode = { ...mode, startedAt: now + 60_000, endsAt: now + 960_000 };
		const { report } = await applyAntiRaidResponse(guildId, newer, settings({ antiRaidRaiseVerification: true }), newer.startedAt);
		expect(report).toEqual([{ step: 'Verification', outcome: { kind: 'Already' } }]);

		expect(await restoreAntiRaidResponse(guildId, newer.startedAt, null, newer.endsAt)).toEqual([
			{ step: 'Verification', outcome: { kind: 'Done' } }
		]);
		expect(server.verification_level).toBe(GuildVerificationLevel.Low);
	});

	test('GIVEN the end job of an older raid mode during a newer one THEN it does not lower the level', async () => {
		const { server } = createServer(AllPermissions);
		const { state } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		await restoreAntiRaidResponse(guildId, undefined, null, now + 1000);
		await applyAntiRaidResponse(guildId, { ...mode, startedAt: now + 60_000 }, settings({ antiRaidRaiseVerification: true }), now + 60_000);

		// The job of the first mode survived its manual end, and carries the level it raised:
		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, state!.verification, now + 70_000)).toEqual([]);
		expect(server.verification_level).toBe(GuildVerificationLevel.VeryHigh);
	});

	test('GIVEN the end job of an older raid mode while a newer one lasts THEN its fallback level is not used', async () => {
		const { server } = createServer(AllPermissions);
		const { state } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidRaiseVerification: true }), now);
		// Redis lost the state, and a newer raid mode started meanwhile:
		clearLocalAntiRaidResponseStates();
		await startAntiRaidMode(guildId, { kind: 'Automatic', joins: 10 }, 900, now + 60_000);

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, state!.verification, now + 70_000)).toEqual([]);
		expect(server.verification_level).toBe(GuildVerificationLevel.VeryHigh);
	});

	test('GIVEN a slowmode THEN only the faster channels that take one change, and get their own back', async () => {
		const { server } = createServer(AllPermissions);
		const { report } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidSlowmode: 30 }), now);

		expect(report).toEqual([{ step: 'Slowmode', outcome: { kind: 'Channels', done: 1, already: 0, failed: 0 } }]);
		expect(server.channels.get('10')!.rate_limit_per_user).toBe(30);
		expect(server.channels.get('11')!.rate_limit_per_user).toBe(120);

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, null, now)).toEqual([
			{ step: 'Slowmode', outcome: { kind: 'Channels', done: 1, already: 0, failed: 0 } }
		]);
		expect(server.channels.get('10')!.rate_limit_per_user).toBe(0);
	});

	test('GIVEN no lockdown channel THEN the lockdown and the slowmode are reported', async () => {
		createServer(AllPermissions);
		vi.mocked(readSettings).mockResolvedValue({ moderationLockdownChannels: [] } as never);

		const { report } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidLockdown: true, antiRaidSlowmode: 30 }), now);
		expect(report).toEqual([
			{ step: 'Lockdown', outcome: { kind: 'Blocked', block: { kind: 'NoChannels' } } },
			{ step: 'Slowmode', outcome: { kind: 'Blocked', block: { kind: 'NoChannels' } } }
		]);
		expect(changeLockdownChannels).not.toHaveBeenCalled();
	});

	test('GIVEN a lockdown THEN the channels are locked for @everyone until raid mode ends, and the end releases the ones of the bot', async () => {
		createServer(AllPermissions);
		vi.mocked(changeLockdownChannels).mockResolvedValue([
			{ channelId: '10', outcome: 'done' },
			{ channelId: '11', outcome: 'already' },
			{ channelId: '12', outcome: 'unmanageable' }
		]);

		const { report } = await applyAntiRaidResponse(guildId, mode, settings({ antiRaidLockdown: true }), now);
		expect(report).toEqual([{ step: 'Lockdown', outcome: { kind: 'Channels', done: 1, already: 1, failed: 1 } }]);
		expect(changeLockdownChannels).toHaveBeenCalledWith(
			['10', '11', '12'],
			expect.objectContaining({ roleId: guildId, action: 'lock', duration: 900_000 })
		);

		const ofBot = { type: LockdownType.Channel, guildId, userId: process.env.CLIENT_ID, channelId: '10', roleId: guildId } as never;
		const ofModerator = { type: LockdownType.Channel, guildId, userId: '7', channelId: '11', roleId: guildId } as never;
		const remembered = new Map([
			['10', ofBot],
			['11', ofModerator]
		]);
		vi.spyOn(lockdowns, 'get').mockImplementation(async (target) => ('channelId' in target ? (remembered.get(target.channelId) ?? null) : null));
		const release = vi.spyOn(lockdowns, 'release').mockResolvedValue(undefined);

		expect(await restoreAntiRaidResponse(guildId, mode.startedAt, null, now)).toEqual([
			{ step: 'Lockdown', outcome: { kind: 'Channels', done: 1, already: 2, failed: 0 } }
		]);
		expect(release).toHaveBeenCalledTimes(1);
		expect(release).toHaveBeenCalledWith(ofBot, expect.any(String));
	});
});
