import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { createDatabase } from '../src/client.ts';
import { fetchLegacyVerificationPasses, fetchUncopiedVerificationMembers } from '../src/settings/verification/carry.ts';
import {
	countVerificationMembers,
	createVerificationMember,
	fetchGuildIdsWithWaitingVerificationMembers,
	fetchLatestVerificationMember,
	fetchVerificationMember,
	leaveVerificationMember,
	updateWaitingVerificationMember
} from '../src/settings/verification/members.ts';
import { clearVerificationRoles } from '../src/settings/verification/rules.ts';
import {
	completeVerificationRequest,
	fetchPendingVerificationRequestIds,
	fetchUnprocessedVerificationRequest
} from '../src/settings/verification/requests.ts';
import { createVerificationStage, deleteVerificationStage, fetchVerificationConfig, writeVerification } from '../src/settings/verification/stages.ts';
import type { VerificationFlag, VerificationStage, VerificationStageInput } from '../src/settings/verification/types.ts';

/**
 * A Postgres server the test makes a database on, and drops, see `upgrade.test.ts`.
 */
const serverUrl = process.env.MIGRATION_TEST_DATABASE_URL;

const Before = '20261228T1530_name_foreign_key_indexes';

// Guilds, by what they had on:
const Both = 1n;
const OnlyOnboarding = 2n;
const OnlyJoinGuard = 3n;
const OnlyAntiRaid = 4n;
const Neither = 5n;

interface MemberRow {
	guild: string;
	user: string;
	status: string;
	resolution: string | null;
	stage: string | null;
	attempts: number;
	started: string | null;
	expires: string | null;
	passed: Array<string>;
	flagged: boolean;
	rule: string | null;
	case: number | null;
}

describe.skipIf(!serverUrl)('the migration that makes the Join Guard and the Onboarding one module', () => {
	const name = `wolfstar_verification_${randomUUID().replaceAll('-', '')}`;
	const url = new URL(serverUrl ?? 'postgres://localhost');
	url.pathname = `/${name}`;
	let client: Client;

	async function prisma(...args: Array<string>) {
		const child = spawn('pnpm', ['exec', 'prisma', ...args], {
			cwd: fileURLToPath(new URL('../', import.meta.url)),
			env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', DATABASE_URL: url.href }
		});
		let output = '';
		child.stdout.on('data', (chunk) => (output += chunk));
		child.stderr.on('data', (chunk) => (output += chunk));
		const [status] = await once(child, 'close');
		if (status !== 0) {
			throw new Error(`prisma ${args.join(' ')} exited with ${status}:\n${output}`);
		}
	}

	async function onServer(sql: string) {
		const server = new Client({ connectionString: serverUrl });
		await server.connect();
		await server.query(sql).finally(() => server.end());
	}

	async function read<Row extends object>(sql: string) {
		const { rows } = await client.query<Row>(sql);
		return rows;
	}

	const readMembers = (guild: bigint) =>
		read<MemberRow>(`SELECT guild_id::text AS guild, user_id::text AS "user", status::text, resolution::text, stage_name AS stage, attempts,
			stage_started_at::text AS started, expires_at::text AS expires, passed_stages::text[] AS passed, flagged, rule_name AS rule, case_id AS "case"
			FROM "VerificationMember" WHERE guild_id = ${guild} ORDER BY id`);

	beforeAll(async () => {
		await onServer(`CREATE DATABASE ${name}`);
		client = new Client({ connectionString: url.href });
		await client.connect();
		await client.query(await readFile(new URL('../legacy/schema.sql', import.meta.url), 'utf8'));
		await client.query('RESET ALL');

		const renamed = JSON.parse(await readFile(new URL('../legacy/contract-hashes.json', import.meta.url), 'utf8')) as Record<string, string>;
		const [{ hash }] = await read<{ hash: string }>(`SELECT core_hash AS hash FROM prisma_contract.marker WHERE space = 'app'`);
		await prisma('db', 'sign', '--no-advance-ref', renamed[hash] ?? hash);
		await prisma('db', 'migrate', '--no-advance-ref', '--to', Before);

		await client.query(`
			INSERT INTO "Guild" (id) VALUES (1), (2), (3), (4), (5), (6);
			INSERT INTO "Modules" (id) VALUES (1), (2), (3), (4), (5), (6);
			INSERT INTO "GuildJoinGuard" (id, enabled, checkpoint, log_channel_id, pending_role_id, verified_role_id, checkpoint_channel_id, checkpoint_message_id, checkpoint_timeout, minimum_trust, allowed_users)
				VALUES (1, true, true, 11, 12, 13, 14, 15, 86400, 2, '{99}'), (3, true, true, NULL, NULL, NULL, 34, 35, 0, 1, '{}'), (4, false, true, NULL, NULL, NULL, NULL, NULL, 3600, 1, '{}'), (5, false, false, NULL, NULL, NULL, NULL, NULL, 3600, 1, '{}'),
					(6, true, true, NULL, NULL, NULL, NULL, NULL, 3600, 1, '{}');
			INSERT INTO "GuildAntiRaid" (id, enabled) VALUES (4, true);
			INSERT INTO "GuildOnboarding" (id, enabled, log_channel_id, channel_id, message_id, revision) VALUES (1, false, 21, 22, 23, 7), (2, true, 24, 25, 26, 3), (5, false, NULL, NULL, NULL, 0), (6, true, NULL, NULL, NULL, 0);
			INSERT INTO "GuildJoinGuardRule" (id, guild_id, name, send_to_checkpoint, hard_action) VALUES (41, 1, 'New', true, NULL), (42, 4, 'Old', false, 'Ban'), (43, 5, 'Ready', false, 'Kick');
			INSERT INTO "GuildOnboardingStage" (id, guild_id, position, name, trigger, challenge, max_attempts, time_limit, role_id, failure_action, created_at) VALUES
				(51, 1, 0, 'trust CHECK', 'Join', 'Button', 3, 600, 61, 'Kick', '2026-12-01'),
				(52, 2, 0, 'First', 'Join', 'Button', 3, 600, NULL, 'Kick', '2026-12-01'),
				(53, 2, 1, 'Second', 'NativeOnboarding', 'Emoji', 2, 0, NULL, 'None', '2026-12-01'),
				(54, 2, 2, 'Off', 'Join', 'Button', 3, 600, NULL, 'None', '2026-12-01'),
				(55, 5, 0, 'Ready', 'Join', 'Button', 3, 600, NULL, 'None', '2026-12-01'),
				(56, 6, 0, 'A', 'Join', 'Button', 3, 600, NULL, 'None', '2026-12-01'),
				(57, 6, 1, 'B', 'Join', 'Button', 3, 600, NULL, 'None', '2026-12-01');
			UPDATE "GuildOnboardingStage" SET enabled = false WHERE id = 54;
			INSERT INTO "JoinGuardCheckpoint" (guild_id, user_id, rule_id, rule_name, status, resolution, case_id, account_created_at, default_avatar, generated_name, created_at, expires_at, resolved_at) VALUES
				(1, 101, 41, 'New', 'Waiting', NULL, NULL, '2026-12-20', true, false, '2026-12-30 10:00', '2026-12-31 12:00', NULL),
				(1, 102, 41, 'New', 'Kicked', 'Timeout', 5, '2026-12-20', true, false, '2026-12-29 10:00', '2026-12-30 10:00', '2026-12-30 10:00'),
				(3, 103, NULL, 'Gone', 'Waiting', NULL, NULL, '2026-12-20', true, false, '2026-12-30 10:00', NULL, NULL),
				-- Flagged in an earlier stay, or in the one they are in:
				(6, 601, NULL, 'New', 'Verified', 'Checkpoint', NULL, '2026-12-20', true, false, '2026-12-28 10:00', '2026-12-28 11:00', '2026-12-28 10:30'),
				(6, 602, NULL, 'New', 'Verified', 'Checkpoint', NULL, '2026-12-20', true, false, '2026-12-30 10:00:03', '2026-12-30 11:00', '2026-12-30 10:30'),
				(6, 603, NULL, 'New', 'Waiting', NULL, NULL, '2026-12-20', true, false, '2026-12-30 10:00:03', '2026-12-30 11:00', NULL),
				(6, 604, NULL, 'New', 'Waiting', NULL, NULL, '2026-12-20', true, false, '2026-12-30 10:00:03', '2026-12-30 11:00', NULL),
				(6, 605, NULL, 'New', 'Verified', 'Checkpoint', NULL, '2026-12-20', true, false, '2026-12-30 10:00', '2026-12-30 11:00', '2026-12-30 10:30');
			INSERT INTO "OnboardingVerification" (guild_id, user_id, stage_id, stage_name, status, attempts, created_at, resolved_at) VALUES
				(1, 101, 51, 'trust CHECK', 'Waiting', 1, '2026-12-30 10:01', NULL),
				-- Waits on the second stage:
				(2, 201, 52, 'First', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				(2, 201, 53, 'Second', 'Waiting', 1, '2026-12-30 10:02', NULL),
				-- Passed the first one, and waits for the onboarding of Discord:
				(2, 202, 52, 'First', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				-- Passed everything that is on:
				(2, 203, 52, 'First', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				(2, 203, 53, 'Second', 'Passed', 0, '2026-12-30 10:02', '2026-12-30 10:03'),
				-- Failed, and may try again:
				(2, 204, 52, 'First', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				(2, 204, 53, 'Second', 'Failed', 2, '2026-12-30 10:02', '2026-12-30 10:03'),
				-- Left, and joined again: what they passed before says nothing.
				(2, 205, 52, 'First', 'Passed', 0, '2026-12-29 10:00', '2026-12-29 10:01'),
				(2, 205, 53, 'Second', 'Left', 0, '2026-12-29 10:02', '2026-12-29 10:03'),
				(2, 205, 52, 'First', 'Waiting', 0, '2026-12-30 10:00', NULL),
				-- Left for good:
				(2, 206, 52, 'First', 'Left', 0, '2026-12-29 10:00', '2026-12-29 10:01'),
				-- Passed everything before the second stage was there:
				(2, 207, 52, 'First', 'Passed', 0, '2026-11-01 10:00', '2026-11-01 10:01'),
				(2, 208, 52, 'First', 'Waiting', 0, '2026-12-30 10:00', NULL),
				-- Passed everything, left, and joined again. Nothing says they left, but the first stage that came up again:
				(2, 209, 52, 'First', 'Passed', 0, '2026-12-20 10:00', '2026-12-20 10:01'),
				(2, 209, 53, 'Second', 'Passed', 0, '2026-12-20 10:02', '2026-12-20 10:03'),
				(2, 209, 52, 'First', 'Waiting', 0, '2026-12-30 10:00', NULL),
				-- The same, and they passed the first one again:
				(2, 210, 52, 'First', 'Passed', 0, '2026-12-20 10:00', '2026-12-20 10:01'),
				(2, 210, 53, 'Second', 'Passed', 0, '2026-12-20 10:02', '2026-12-20 10:03'),
				(2, 210, 52, 'First', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				-- Passed every stage, two days after the checkpoint of an earlier stay:
				(6, 601, 56, 'A', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				(6, 601, 57, 'B', 'Passed', 0, '2026-12-30 10:01', '2026-12-30 10:02'),
				-- Failed a stage, and passed the checkpoint of the same join after:
				(6, 602, 56, 'A', 'Failed', 3, '2026-12-30 10:00', '2026-12-30 10:05'),
				-- Passed the first stage of the join they wait at the checkpoint for, or only of an earlier one:
				(6, 603, 56, 'A', 'Passed', 0, '2026-12-30 10:00', '2026-12-30 10:01'),
				(6, 603, 57, 'B', 'Waiting', 0, '2026-12-30 10:01', NULL),
				(6, 604, 56, 'A', 'Passed', 0, '2026-12-20 10:00', '2026-12-20 10:01'),
				(6, 604, 57, 'B', 'Passed', 0, '2026-12-20 10:01', '2026-12-20 10:02'),
				-- Failed a stage in an earlier stay than the one they passed the checkpoint in:
				(6, 605, 56, 'A', 'Failed', 3, '2026-12-20 10:00', '2026-12-20 10:05');
		`);

		await prisma('db', 'migrate', '--no-advance-ref');
	}, 180_000);

	afterAll(async () => {
		await client?.end();
		await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
	});

	test('the settings are one row, on when either module held members', async () => {
		expect(
			await read(`SELECT id::int, enabled, log_channel_id::int AS log, pending_role_id::int AS pending, channel_id::int AS channel, message_id::int AS message,
				revision, minimum_trust AS trust, allowed_users::int[] AS allowed FROM "GuildVerification" ORDER BY id`)
		).toEqual([
			{ id: 1, enabled: true, log: 11, pending: 12, channel: 22, message: 23, revision: 7, trust: 2, allowed: [99] },
			{ id: 2, enabled: true, log: 24, pending: null, channel: 25, message: 26, revision: 3, trust: 1, allowed: [] },
			{ id: 3, enabled: true, log: null, pending: null, channel: 34, message: 35, revision: 0, trust: 1, allowed: [] },
			{ id: 4, enabled: true, log: null, pending: null, channel: null, message: null, revision: 0, trust: 1, allowed: [] },
			{ id: 5, enabled: false, log: null, pending: null, channel: null, message: null, revision: 0, trust: 1, allowed: [] },
			{ id: 6, enabled: true, log: null, pending: null, channel: null, message: null, revision: 0, trust: 1, allowed: [] }
		]);
	});

	test('the half that was off stays off, and the rules keep their ID', async () => {
		expect(await read(`SELECT id::int, enabled, verify, hard_action::text AS action FROM "GuildVerificationRule" ORDER BY id`)).toEqual([
			{ id: 41, enabled: true, verify: true, action: null },
			{ id: 42, enabled: false, verify: false, action: 'Ban' },
			{ id: 43, enabled: true, verify: false, action: 'Kick' }
		]);
		expect(await read(`SELECT enabled FROM "GuildVerificationStage" WHERE id = 51`)).toEqual([{ enabled: false }]);
	});

	test('GIVEN a guild with both modules off THEN what was ready stays ready for when it is switched on', async () => {
		expect(await read(`SELECT name, enabled FROM "GuildVerificationStage" WHERE guild_id = ${Neither}`)).toEqual([
			{ name: 'Ready', enabled: true }
		]);
	});

	test('the checkpoint is the first stage, for the flagged members, with a name of its own', async () => {
		expect(
			await read(`SELECT guild_id::int AS guild, name, position, audience::text, challenge::text, time_limit AS "limit", failure_action::text AS failure
				FROM "GuildVerificationStage" WHERE guild_id IN (1, 3, 4) ORDER BY guild_id, position`)
		).toEqual([
			{ guild: 1, name: 'Trust check 2', position: 0, audience: 'Flagged', challenge: 'Trust', limit: 86_400, failure: 'Kick' },
			{ guild: 1, name: 'trust CHECK', position: 1, audience: 'Everyone', challenge: 'Button', limit: 600, failure: 'Kick' },
			{ guild: 3, name: 'Trust check', position: 0, audience: 'Flagged', challenge: 'Trust', limit: 0, failure: 'None' },
			{ guild: 4, name: 'Trust check', position: 0, audience: 'Flagged', challenge: 'Trust', limit: 3600, failure: 'Kick' }
		]);
		expect(await read(`SELECT position FROM "GuildVerificationStage" WHERE guild_id = ${OnlyOnboarding} ORDER BY position`)).toHaveLength(3);
	});

	test('GIVEN a member who waited in both modules THEN they wait once, at the checkpoint, until the deadline they had', async () => {
		const rows = await readMembers(Both);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({ user: '102', status: 'Kicked', resolution: 'TimeLimit', case: 5, stage: 'Trust check 2' });
		expect(rows[1]).toEqual({
			guild: '1',
			user: '101',
			status: 'Waiting',
			resolution: null,
			stage: 'Trust check 2',
			attempts: 0,
			started: '2026-12-30 12:00:00',
			expires: '2026-12-31 12:00:00',
			passed: [],
			flagged: true,
			rule: 'New',
			case: null
		});
	});

	test('GIVEN a checkpoint with no timeout THEN the member waits with no deadline', async () => {
		const [row] = await readMembers(OnlyJoinGuard);
		expect(row).toMatchObject({ user: '103', status: 'Waiting', expires: null, flagged: true, rule: 'Gone' });
		expect(row!.started).not.toBeNull();
	});

	test('the members of the Onboarding are where they were', async () => {
		const rows = new Map((await readMembers(OnlyOnboarding)).map((row) => [row.user, row]));
		const passedFirst = ['52'];

		expect(rows.get('201')).toMatchObject({
			status: 'Waiting',
			stage: 'Second',
			attempts: 1,
			started: '2026-12-30 10:02:00',
			expires: null,
			passed: passedFirst
		});
		// Nothing started for who waits for the onboarding of Discord, so no time limit runs:
		expect(rows.get('202')).toMatchObject({ status: 'Waiting', stage: 'Second', started: null, expires: null, passed: passedFirst });
		expect(rows.get('203')).toMatchObject({ status: 'Verified', resolution: 'Stages' });
		expect(rows.get('204')).toMatchObject({ status: 'Failed', resolution: 'Attempts', stage: 'Second', passed: passedFirst });
		expect(rows.get('205')).toMatchObject({ status: 'Waiting', stage: 'First', passed: [] });
		expect(rows.has('206')).toBe(false);
		expect(rows.get('207')).toMatchObject({ status: 'Verified' });
		expect(rows.get('208')).toMatchObject({ status: 'Waiting', stage: 'First', started: '2026-12-30 10:00:00', expires: '2026-12-30 10:10:00' });
		// What they passed before they joined again is asked again:
		expect(rows.get('209')).toMatchObject({ status: 'Waiting', stage: 'First', passed: [] });
		expect(rows.get('210')).toMatchObject({ status: 'Waiting', stage: 'Second', started: null, passed: passedFirst });
		expect([...rows.values()].every((row) => !row.flagged)).toBe(true);
	});

	test('GIVEN members of both modules THEN their latest row is what they have left to do since they last joined', async () => {
		// The last row of a user wins, as it does in the bot:
		const rows = new Map((await readMembers(6n)).map((row) => [row.user, row]));
		const [a, b] = ['56', '57'];

		expect(rows.get('601')).toMatchObject({ status: 'Verified', flagged: false, passed: [a, b] });
		expect(rows.get('602')).toMatchObject({ status: 'Failed', flagged: false, stage: 'A' });
		expect(rows.get('603')).toMatchObject({ status: 'Waiting', flagged: true, stage: 'Trust check', passed: [a] });
		expect(rows.get('604')).toMatchObject({ status: 'Waiting', flagged: true, stage: 'Trust check', passed: [] });
		expect(rows.get('605')).toMatchObject({ status: 'Verified', flagged: true });
	});

	test('the new rules and stages get an ID of their own', async () => {
		const [rule] = await read<{ id: number }>(
			`INSERT INTO "GuildVerificationRule" (guild_id, name) VALUES (${OnlyAntiRaid}, 'Next') RETURNING id::int`
		);
		const [stage] = await read<{ id: number }>(
			`INSERT INTO "GuildVerificationStage" (guild_id, position, name, trigger, challenge) VALUES (${OnlyAntiRaid}, 1, 'Next', 'Join', 'Button') RETURNING id::int`
		);
		expect(rule!.id).toBe(44);
		expect(stage!.id).toBeGreaterThan(57);
	});

	test('GIVEN a member who waits THEN the database refuses a second row that waits', async () => {
		await expect(client.query(`INSERT INTO "VerificationMember" (guild_id, user_id, status) VALUES (1, 101, 'Waiting')`)).rejects.toThrow(
			'VerificationMember_guild_id_user_id_waiting_key'
		);
	});

	describe('the storage on the tables it makes', () => {
		const guildId = '900';
		const userId = '901';
		const input: VerificationStageInput = {
			name: 'One',
			enabled: true,
			audience: 'Everyone',
			trigger: 'Join',
			challenge: 'Button',
			question: null,
			answers: [],
			maxAttempts: 3,
			timeLimit: 600,
			roleId: null,
			failureAction: 'None',
			failureTimeout: null
		};
		const flag: VerificationFlag = {
			ruleId: '41',
			ruleName: 'New',
			accountCreatedAt: 1_700_000_000_000,
			defaultAvatar: true,
			generatedName: false
		};

		let db: ReturnType<typeof createDatabase>;
		let one: VerificationStage;
		let trust: VerificationStage;

		beforeAll(async () => {
			db = createDatabase(url.href);
			const first = await writeVerification(db, guildId, 0, createVerificationStage(input, true));
			const second = await writeVerification(
				db,
				guildId,
				1,
				createVerificationStage({ ...input, name: 'Trust', challenge: 'Trust', audience: 'Flagged' }, true)
			);
			if (!first.ok || !second.ok) {
				throw new Error('The stages could not be made.');
			}
			one = first.value;
			trust = second.value;
		}, 30_000);

		afterAll(() => db?.close());

		test('GIVEN a member who waits THEN each change is made once, from where the caller read them', async () => {
			const row = await createVerificationMember(db, { guildId, userId, flag, state: { stage: trust, startedAt: 1000, expiresAt: 601_000 } });
			expect(row).toMatchObject({ status: 'Waiting', stageId: trust.id, stageStartedAt: 1000, expiresAt: 601_000, flag, passedStages: [] });

			const move = { state: { stage: one, startedAt: null, expiresAt: null }, passedStages: [trust.id], trust: 2, linkedAccounts: 1 };
			expect(await updateWaitingVerificationMember(db, row, move)).toBe(true);
			expect(await updateWaitingVerificationMember(db, row, move)).toBe(false);

			const moved = await fetchLatestVerificationMember(db.orm, guildId, userId);
			expect(moved).toMatchObject({ id: row.id, stageId: one.id, stageStartedAt: null, expiresAt: null, passedStages: [trust.id], trust: 2 });

			expect(await updateWaitingVerificationMember(db, moved!, { attempts: 1 })).toBe(true);
			expect(await updateWaitingVerificationMember(db, moved!, { attempts: 1 })).toBe(false);
		});

		test('GIVEN a member who waits THEN a new row ends the one before, and one of a deleted rule keeps its name', async () => {
			const before = await fetchLatestVerificationMember(db.orm, guildId, userId);
			const row = await createVerificationMember(db, {
				guildId,
				userId,
				flag: { ...flag, ruleId: '999999' },
				state: { stage: one, startedAt: null, expiresAt: null }
			});
			expect((await fetchVerificationMember(db.orm, before!.id))?.status).toBe('Left');
			expect(row.flag).toEqual({ ...flag, ruleId: null });
			expect(await fetchGuildIdsWithWaitingVerificationMembers(db.orm)).toContain(guildId);
		});

		test('GIVEN a stage that is deleted THEN the member still waits, with no stage, and can be moved or ended', async () => {
			const config = await fetchVerificationConfig(db.orm, guildId);
			expect(await writeVerification(db, guildId, config.message.revision, deleteVerificationStage(one.id))).toMatchObject({ ok: true });

			const row = await fetchLatestVerificationMember(db.orm, guildId, userId);
			expect(row).toMatchObject({ status: 'Waiting', stageId: null, stageName: 'One' });
			expect(await updateWaitingVerificationMember(db, row!, { state: { status: 'Kicked', resolution: 'TimeLimit', caseId: 7 } })).toBe(true);
			expect(await fetchVerificationMember(db.orm, row!.id)).toMatchObject({ status: 'Kicked', resolution: 'TimeLimit', caseId: 7 });
			expect(await leaveVerificationMember(db, guildId, userId)).toEqual([]);
			expect(await countVerificationMembers(db.orm, guildId, Date.now() - 60_000)).toEqual({ stopped: 2, verified: 0, failed: 1, waiting: 0 });
		});

		test('GIVEN members the bot of before held after the migration THEN only the ones with no newer row are read', async () => {
			await client.query(`
				INSERT INTO "JoinGuardCheckpoint" (guild_id, user_id, rule_name, status, account_created_at, default_avatar, generated_name) VALUES
					(${guildId}, 911, 'Late', 'Waiting', '2026-12-20', true, false);
				INSERT INTO "OnboardingVerification" (guild_id, user_id, stage_name, status) VALUES (${guildId}, 911, 'A', 'Waiting'), (${guildId}, 912, 'A', 'Waiting'), (${guildId}, 913, 'A', 'Passed')`);
			const read = async () =>
				(await fetchUncopiedVerificationMembers(db.orm, Date.now() - 60_000)).filter((member) => member.guildId === guildId);

			expect(await read()).toMatchObject([
				{ userId: '911', flag: { ruleName: 'Late', ruleId: null } },
				{ userId: '912', flag: null }
			]);

			await createVerificationMember(db, { guildId, userId: '911', flag: null, state: { stage: trust, startedAt: 1, expiresAt: null } });
			expect(await read()).toMatchObject([{ userId: '912' }]);
		});

		test('GIVEN what members passed in the old modules THEN the late passes are read, with the checkpoint as the Trust stage', async () => {
			const [{ id }] = await read<{ id: string }>(
				`INSERT INTO "GuildOnboardingStage" (guild_id, name, position, trigger, challenge, max_attempts, time_limit, failure_action) VALUES (${guildId}, 'Late', 9, 'Join', 'Button', 3, 0, 'None') RETURNING id::text`
			);
			await client.query(`
				INSERT INTO "JoinGuardCheckpoint" (guild_id, user_id, rule_name, status, account_created_at, default_avatar, generated_name, resolved_at) VALUES
					(${guildId}, 921, 'Late', 'Verified', '2026-12-20', true, false, timezone('UTC', now())),
					(${guildId}, 922, 'Late', 'Kicked', '2026-12-20', true, false, timezone('UTC', now()));
				INSERT INTO "OnboardingVerification" (guild_id, user_id, stage_id, stage_name, status, resolved_at) VALUES
					(${guildId}, 923, ${id}, 'Late', 'Passed', timezone('UTC', now())),
					(${guildId}, 924, ${id}, 'Late', 'Passed', timezone('UTC', now()) - interval '2 days')`);

			const passes = (await fetchLegacyVerificationPasses(db.orm, Date.now() - 60_000)).filter(({ userId }) => userId.startsWith('92'));
			expect(passes).toEqual([
				{ guildId, userId: '921', stage: { kind: 'Trust' }, passedAt: expect.any(Number) },
				{ guildId, userId: '923', stage: { kind: 'Stage', id }, passedAt: expect.any(Number) }
			]);
		});

		test('GIVEN a role that is deleted THEN the rules and the stages that gave it forget it', async () => {
			await client.query(`UPDATE "GuildVerificationStage" SET role_id = 77 WHERE id = ${trust.id}`);
			await client.query(`INSERT INTO "GuildVerificationRule" (guild_id, name, role_id) VALUES (${guildId}, 'Gives', 77)`);
			expect(await clearVerificationRoles(db, guildId, '77')).toBe(2);
			expect(await clearVerificationRoles(db, guildId, '77')).toBe(0);
		});

		test('GIVEN a request of the website THEN it is done once', async () => {
			const [{ id }] = await read<{ id: string }>(
				`INSERT INTO "VerificationRequest" (guild_id, kind, user_id, member_row_id, stage_id, trust) VALUES (${guildId}, 'Trust', 1, 2, 3, 3) RETURNING id::text`
			);
			expect(await fetchPendingVerificationRequestIds(db.orm, Date.now() + 86_400_000, 10)).toContain(id);
			expect(await fetchUnprocessedVerificationRequest(db.orm, id)).toMatchObject({ kind: 'Trust', memberRowId: '2', stageId: '3', trust: 3 });
			expect(await completeVerificationRequest(db, id, null)).toBe(true);
			expect(await completeVerificationRequest(db, id, null)).toBe(false);
			expect(await fetchUnprocessedVerificationRequest(db.orm, id)).toBeNull();
		});
	});
});
