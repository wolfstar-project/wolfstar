#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/283d7400d531ffe291f349d9efbf92a77ec95a36a6aab9edb94ac7cbd34e846b/contract';
import startContract from '../../snapshots/283d7400d531ffe291f349d9efbf92a77ec95a36a6aab9edb94ac7cbd34e846b/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/dce0b7cc5d5f1914887e5841472aa849ad0e145c08480594216d4bacef3a1db2/contract';
import endContract from '../../snapshots/dce0b7cc5d5f1914887e5841472aa849ad0e145c08480594216d4bacef3a1db2/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, lit, primaryKey, sql, rawSql } from '@prisma/orm-postgres/migration';

/**
 * Creates an index PSL cannot say: one on an expression, or on some of the rows.
 */
function createIndex(table: string, name: string, definition: string, label: string) {
	const regclass = `"public"."${name}"`;
	return rawSql({
		id: `index.${table}.${name}`,
		label,
		summary: `Creates index "${name}" on "${table}"`,
		operationClass: 'additive',
		target: { id: 'postgres', details: { schema: 'public', objectType: 'index', name, table } },
		precheck: [
			{
				description: `ensure index "${name}" does not exist`,
				sql: 'SELECT (to_regclass($1)) IS NULL AS "result"',
				params: [regclass]
			}
		],
		execute: [{ description: `create index "${name}"`, sql: definition, params: [] }],
		postcheck: [
			{
				description: `verify index "${name}" exists`,
				sql: 'SELECT (to_regclass($1)) IS NOT NULL AS "result"',
				params: [regclass]
			}
		]
	});
}

/**
 * Fills a new table from the ones of the two modules it replaces.
 */
function copyRows(table: string, label: string, statements: ReadonlyArray<string>) {
	return rawSql({
		id: `data.${table}.copy`,
		label,
		summary: `Fills "${table}" from the tables of the Join Guard and of the Onboarding`,
		operationClass: 'data',
		target: { id: 'postgres', details: { schema: 'public', objectType: 'table', name: table } },
		precheck: [
			{
				description: `ensure "${table}" is empty`,
				sql: `SELECT NOT EXISTS (SELECT 1 FROM "public"."${table}") AS "result"`,
				params: []
			}
		],
		execute: statements.map((sql) => ({ description: label, sql, params: [] })),
		postcheck: []
	});
}

/**
 * Has the IDs of a table go on after the ones that were copied.
 */
function continueIds(table: string) {
	return `SELECT setval(pg_get_serial_sequence('"public"."${table}"', 'id'), (SELECT COALESCE(max("id"), 0) + 1 FROM "public"."${table}"), false)`;
}

// The Anti-Raid sent members to the checkpoint with the Join Guard off, so the module is on for those guilds too. What
// was off stays off: the rules, or the stages, of a module that was off are copied disabled when the other one has the
// merged module on. When nothing was on they keep what they had, for when it is switched on.
const CopySettings = `INSERT INTO "public"."GuildVerification"
  ("id", "enabled", "log_channel_id", "pending_role_id", "verified_role_id", "direct_message", "direct_message_content", "minimum_trust",
   "captcha", "connections", "shared_bans", "allowed_users", "allowed_roles", "channel_id", "message_id", "revision")
SELECT COALESCE(g."id", o."id"),
  COALESCE(g."enabled", false) OR COALESCE(o."enabled", false) OR (COALESCE(r."enabled", false) AND COALESCE(g."checkpoint", false)),
  COALESCE(g."log_channel_id", o."log_channel_id"),
  g."pending_role_id",
  g."verified_role_id",
  COALESCE(g."direct_message", true),
  g."direct_message_content",
  COALESCE(g."minimum_trust", 1),
  COALESCE(g."captcha", true),
  COALESCE(g."connections", true),
  COALESCE(g."shared_bans", true),
  COALESCE(g."allowed_users", '{}'),
  COALESCE(g."allowed_roles", '{}'),
  CASE WHEN o."message_id" IS NOT NULL THEN o."channel_id" WHEN g."checkpoint_message_id" IS NOT NULL THEN g."checkpoint_channel_id" END,
  COALESCE(o."message_id", g."checkpoint_message_id"),
  COALESCE(o."revision", 0)
FROM "public"."GuildJoinGuard" g
FULL JOIN "public"."GuildOnboarding" o ON o."id" = g."id"
LEFT JOIN "public"."GuildAntiRaid" r ON r."id" = COALESCE(g."id", o."id")`;

const CopyRules = `INSERT INTO "public"."GuildVerificationRule"
  ("id", "guild_id", "name", "enabled", "account_age_max", "default_avatar", "generated_name", "name_contains", "unverified_bot", "verify",
   "role_id", "direct_message", "alert_channel_id", "hard_action", "created_at")
SELECT r."id", r."guild_id", r."name", r."enabled" AND (COALESCE(g."enabled", false) OR NOT COALESCE(v."enabled", false)), r."account_age_max", r."default_avatar",
  r."generated_name", r."name_contains", r."unverified_bot", r."send_to_checkpoint", r."role_id", r."direct_message", r."alert_channel_id",
  r."hard_action"::text::"public"."VerificationHardAction", r."created_at"
FROM "public"."GuildJoinGuardRule" r
LEFT JOIN "public"."GuildJoinGuard" g ON g."id" = r."guild_id"
LEFT JOIN "public"."GuildVerification" v ON v."id" = r."guild_id"`;

const CopyStages = `INSERT INTO "public"."GuildVerificationStage"
  ("id", "guild_id", "position", "name", "enabled", "audience", "trigger", "challenge", "question", "answers", "max_attempts", "time_limit",
   "role_id", "failure_action", "failure_timeout", "created_at")
SELECT s."id", s."guild_id", s."position" + CASE WHEN COALESCE(g."checkpoint", false) THEN 1 ELSE 0 END, s."name",
  s."enabled" AND (COALESCE(o."enabled", false) OR NOT COALESCE(v."enabled", false)), 'Everyone', s."trigger"::text::"public"."VerificationStageTrigger",
  s."challenge"::text::"public"."VerificationChallenge", s."question", s."answers", s."max_attempts", s."time_limit", s."role_id",
  s."failure_action"::text::"public"."VerificationFailureAction", s."failure_timeout", s."created_at"
FROM "public"."GuildOnboardingStage" s
LEFT JOIN "public"."GuildOnboarding" o ON o."id" = s."guild_id"
LEFT JOIN "public"."GuildJoinGuard" g ON g."id" = s."guild_id"
LEFT JOIN "public"."GuildVerification" v ON v."id" = s."guild_id"`;

// A guild has five stages at most before this, so one of the six names is free:
const CopyCheckpointStage = `INSERT INTO "public"."GuildVerificationStage"
  ("guild_id", "position", "name", "enabled", "audience", "trigger", "challenge", "max_attempts", "time_limit", "failure_action")
SELECT g."id", 0,
  (SELECT n."name"
   FROM unnest(ARRAY['Trust check', 'Trust check 2', 'Trust check 3', 'Trust check 4', 'Trust check 5', 'Trust check 6']) WITH ORDINALITY AS n("name", "rank")
   WHERE NOT EXISTS (SELECT 1 FROM "public"."GuildVerificationStage" s WHERE s."guild_id" = g."id" AND lower(s."name") = lower(n."name"))
   ORDER BY n."rank" LIMIT 1),
  true, 'Flagged', 'Join', 'Trust', 3, g."checkpoint_timeout",
  (CASE WHEN g."checkpoint_timeout" = 0 THEN 'None' ELSE 'Kick' END)::"public"."VerificationFailureAction"
FROM "public"."GuildJoinGuard" g
WHERE g."checkpoint"`;

// What each member did in the Onboarding since they last joined: their latest row, and the stages they passed. The bot
// of before marked who left only when they waited, so a member who passed everything, left and joined again is known by
// a stage they already passed that came up again. The rows are read once, in their order, so a stay is told from the one
// before it whatever the stages became since.
const ReadStays = `DO $stays$
DECLARE
  v record;
  last_id bigint;
  last_guild bigint;
  last_user bigint;
  passed bigint[] := '{}';
  ended boolean := false;
BEGIN
  CREATE TEMPORARY TABLE "verification_stays" ("last_id" bigint PRIMARY KEY, "passed" bigint[] NOT NULL) ON COMMIT DROP;
  FOR v IN
    SELECT o."id", o."guild_id", o."user_id", o."stage_id", o."status"::text AS "status", s."failure_action"::text AS "failure_action"
    FROM "public"."OnboardingVerification" o
    LEFT JOIN "public"."GuildOnboardingStage" s ON s."id" = o."stage_id"
    ORDER BY o."guild_id", o."user_id", o."id"
  LOOP
    IF last_id IS NOT NULL AND (last_guild <> v."guild_id" OR last_user <> v."user_id") THEN
      INSERT INTO "verification_stays" VALUES (last_id, CASE WHEN ended THEN '{}' ELSE passed END);
      passed := '{}';
    ELSIF ended OR v."stage_id" = ANY (passed) THEN
      passed := '{}';
    END IF;
    IF v."status" = 'Passed' AND v."stage_id" IS NOT NULL THEN
      passed := passed || v."stage_id";
    END IF;
    ended := v."status" = 'Left' OR (v."status" = 'Failed' AND COALESCE(v."failure_action" = 'Kick', false));
    last_id := v."id";
    last_guild := v."guild_id";
    last_user := v."user_id";
  END LOOP;
  IF last_id IS NOT NULL THEN
    INSERT INTO "verification_stays" VALUES (last_id, CASE WHEN ended THEN '{}' ELSE passed END);
  END IF;
  ANALYZE "verification_stays";
END
$stays$`;

// How much later than their row of the Onboarding the one of the checkpoint of the same join may be: both were made when
// the member joined, the one of the checkpoint once Discord gave the pending role.
const SameJoin = `interval '1 minute'`;

// The rows of each member:
// - every one of the checkpoint as it is, a member who waits on the Trust stage at the deadline they had;
// - the latest one of the Onboarding, unless the member waits at the checkpoint, or joined again since it. It is written
//   after the one of the checkpoint of the same join, so what is left to do in the Onboarding is what the button goes on
//   with.
// A member who passed stages and has an enabled one left that was there when they passed waits for Discord's onboarding:
// they wait on it with nothing started, so no time limit runs until it does. The rows that wait are written last, so the
// latest row of a member is the one they wait on.
const CopyMembers = `WITH "stays" AS NOT MATERIALIZED (
  SELECT v.*, t."passed"
  FROM "verification_stays" t
  JOIN "public"."OnboardingVerification" v ON v."id" = t."last_id"
  WHERE v."status" <> 'Left'
), "rows" AS (
  SELECT c."guild_id", c."user_id", c."status"::text AS "status",
    (CASE c."resolution"::text WHEN 'Checkpoint' THEN 'Stages' WHEN 'Timeout' THEN 'TimeLimit' ELSE c."resolution"::text END) AS "resolution",
    CASE WHEN c."status" = 'Waiting' OR c."resolution" IN ('Checkpoint', 'Timeout') THEN t."id" END AS "stage_id",
    CASE WHEN c."status" = 'Waiting' OR c."resolution" IN ('Checkpoint', 'Timeout') THEN t."name" END AS "stage_name",
    0 AS "attempts",
    CASE WHEN c."status" = 'Waiting' AND t."id" IS NOT NULL
      THEN COALESCE(CASE WHEN t."time_limit" > 0 THEN c."expires_at" - make_interval(secs => t."time_limit") END, timezone('UTC', now())) END AS "stage_started_at",
    CASE WHEN c."status" = 'Waiting' AND t."time_limit" > 0
      THEN COALESCE(c."expires_at", timezone('UTC', now()) + make_interval(secs => t."time_limit")) END AS "expires_at",
    CASE WHEN c."status" = 'Waiting' THEN COALESCE(p."passed", '{}') WHEN c."resolution" = 'Checkpoint' AND t."id" IS NOT NULL THEN ARRAY[t."id"] ELSE '{}' END AS "passed_stages",
    true AS "flagged", c."rule_id", c."rule_name", c."account_created_at", c."default_avatar", c."generated_name", c."trust", c."linked_accounts",
    c."moderator_id", c."case_id", c."created_at", c."resolved_at", c."created_at" AS "sort_at"
  FROM "public"."JoinGuardCheckpoint" c
  LEFT JOIN "public"."GuildVerificationStage" t ON t."guild_id" = c."guild_id" AND t."challenge" = 'Trust'
  LEFT JOIN LATERAL (
    SELECT array_agg(w."stage_id") AS "passed"
    FROM "stays" s
    JOIN "public"."OnboardingVerification" w ON w."guild_id" = s."guild_id" AND w."user_id" = s."user_id" AND w."stage_id" = ANY (s."passed")
    WHERE c."status" = 'Waiting' AND s."guild_id" = c."guild_id" AND s."user_id" = c."user_id" AND w."status" = 'Passed'
      AND w."created_at" + ${SameJoin} >= c."created_at"
  ) p ON true
  UNION ALL
  SELECT s."guild_id", s."user_id",
    CASE WHEN s."status" = 'Waiting' OR n."id" IS NOT NULL THEN 'Waiting'
      WHEN s."status" = 'Passed' THEN 'Verified'
      WHEN o."failure_action" = 'Kick' THEN 'Kicked'
      ELSE 'Failed' END,
    CASE WHEN s."status" = 'Waiting' OR n."id" IS NOT NULL THEN NULL
      WHEN s."status" = 'Passed' THEN 'Stages'
      WHEN s."attempts" >= o."max_attempts" THEN 'Attempts'
      ELSE 'TimeLimit' END,
    COALESCE(n."id", s."stage_id"), COALESCE(n."name", s."stage_name"),
    CASE WHEN n."id" IS NULL THEN s."attempts" ELSE 0 END,
    CASE WHEN n."id" IS NULL THEN s."created_at" END,
    CASE WHEN s."status" = 'Waiting' AND o."time_limit" > 0 THEN s."created_at" + make_interval(secs => o."time_limit") END,
    s."passed", false, NULL, NULL, NULL, false, false, NULL, 0, NULL, NULL, s."created_at",
    CASE WHEN s."status" = 'Waiting' OR n."id" IS NOT NULL THEN NULL ELSE s."resolved_at" END, s."created_at" + ${SameJoin}
  FROM "stays" s
  LEFT JOIN "public"."GuildOnboardingStage" o ON o."id" = s."stage_id"
  LEFT JOIN LATERAL (
    SELECT l."id", l."name"
    FROM "public"."GuildOnboardingStage" l
    JOIN "public"."GuildOnboarding" g ON g."id" = l."guild_id" AND g."enabled"
    WHERE s."status" = 'Passed' AND l."guild_id" = s."guild_id" AND l."enabled" AND l."id" <> ALL (s."passed") AND l."created_at" <= s."resolved_at"
    ORDER BY l."position", l."id" LIMIT 1
  ) n ON true
  WHERE NOT EXISTS (
    SELECT 1 FROM "public"."JoinGuardCheckpoint" c
    WHERE c."guild_id" = s."guild_id" AND c."user_id" = s."user_id"
      AND (c."status" = 'Waiting' OR c."created_at" > s."created_at" + ${SameJoin})
  )
)
INSERT INTO "public"."VerificationMember"
  ("guild_id", "user_id", "status", "resolution", "stage_id", "stage_name", "attempts", "stage_started_at", "expires_at", "passed_stages",
   "flagged", "rule_id", "rule_name", "account_created_at", "default_avatar", "generated_name", "trust", "linked_accounts", "moderator_id",
   "case_id", "created_at", "resolved_at")
SELECT "guild_id", "user_id", "status"::"public"."VerificationStatus", "resolution"::"public"."VerificationResolution", "stage_id", "stage_name",
  "attempts", "stage_started_at", "expires_at", "passed_stages", "flagged", "rule_id", "rule_name", "account_created_at", "default_avatar",
  "generated_name", "trust", "linked_accounts", "moderator_id", "case_id", "created_at", "resolved_at"
FROM "rows"
ORDER BY "status" = 'Waiting', "sort_at"`;

export default class M extends Migration<Start, End> {
	override readonly startContractJson = startContract;
	override readonly endContractJson = endContract;

	override get operations() {
		return [
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationChallenge',
				members: ['Button', 'Emoji', 'Question', 'Captcha', 'Trust']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationFailureAction',
				members: ['None', 'Kick', 'Timeout']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationHardAction',
				members: ['Kick', 'Ban']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationRequestKind',
				members: ['Trust', 'Captcha', 'Verify', 'Kick', 'PostMessage']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationResolution',
				members: ['Rule', 'Stages', 'TimeLimit', 'Attempts', 'Moderator']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationStageAudience',
				members: ['Everyone', 'Flagged']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationStageTrigger',
				members: ['Join', 'NativeOnboarding']
			}),
			this.createNativeEnumType({
				schema: 'public',
				typeName: 'VerificationStatus',
				members: ['Waiting', 'Verified', 'Failed', 'Kicked', 'Banned', 'Left']
			}),
			this.createTable({
				schema: 'public',
				table: 'GuildVerification',
				columns: [
					col('allowed_roles', 'int8[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/int8@1', many: true }
					}),
					col('allowed_users', 'int8[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/int8@1', many: true }
					}),
					col('captcha', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('connections', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('direct_message', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('direct_message_content', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('enabled', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('message_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('minimum_trust', 'int4', {
						notNull: true,
						default: lit(1),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('pending_role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('revision', 'int4', {
						notNull: true,
						default: lit(0),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('shared_bans', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('verified_role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'GuildVerification_pkey' })]
			}),
			this.createTable({
				schema: 'public',
				table: 'GuildVerificationRule',
				columns: [
					col('account_age_max', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('alert_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						default: fn(sql`now()`),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('default_avatar', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('direct_message', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('enabled', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('generated_name', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('hard_action', '"VerificationHardAction"', {
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'VerificationHardAction' } }
					}),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
					col('name_contains', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('unverified_bot', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('verify', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildVerificationRule_pkey' })]
			}),
			this.createTable({
				schema: 'public',
				table: 'GuildVerificationStage',
				columns: [
					col('answers', 'text[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/text@1', many: true }
					}),
					col('audience', '"VerificationStageAudience"', {
						notNull: true,
						default: lit('Everyone'),
						codecRef: {
							codecId: 'pg/enum@1',
							typeParams: { typeName: 'VerificationStageAudience' }
						}
					}),
					col('challenge', '"VerificationChallenge"', {
						notNull: true,
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'VerificationChallenge' } }
					}),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						default: fn(sql`now()`),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('enabled', 'bool', {
						notNull: true,
						default: lit(true),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('failure_action', '"VerificationFailureAction"', {
						notNull: true,
						default: lit('None'),
						codecRef: {
							codecId: 'pg/enum@1',
							typeParams: { typeName: 'VerificationFailureAction' }
						}
					}),
					col('failure_timeout', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('max_attempts', 'int4', {
						notNull: true,
						default: lit(3),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
					col('position', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
					col('question', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('time_limit', 'int4', {
						notNull: true,
						default: lit(600),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('trigger', '"VerificationStageTrigger"', {
						notNull: true,
						codecRef: {
							codecId: 'pg/enum@1',
							typeParams: { typeName: 'VerificationStageTrigger' }
						}
					})
				],
				constraints: [primaryKey(['id'], { name: 'GuildVerificationStage_pkey' })]
			}),
			this.createTable({
				schema: 'public',
				table: 'VerificationMember',
				columns: [
					col('account_created_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('attempts', 'int4', {
						notNull: true,
						default: lit(0),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('case_id', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						default: fn(sql`now()`),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('default_avatar', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('expires_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('flagged', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('generated_name', 'bool', {
						notNull: true,
						default: lit(false),
						codecRef: { codecId: 'pg/bool@1' }
					}),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('linked_accounts', 'int4', {
						notNull: true,
						default: lit(0),
						codecRef: { codecId: 'pg/int4@1' }
					}),
					col('moderator_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('passed_stages', 'int8[]', {
						notNull: true,
						default: lit([]),
						codecRef: { codecId: 'pg/int8@1', many: true }
					}),
					col('resolution', '"VerificationResolution"', {
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'VerificationResolution' } }
					}),
					col('resolved_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('rule_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('rule_name', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('stage_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('stage_name', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('stage_started_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('status', '"VerificationStatus"', {
						notNull: true,
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'VerificationStatus' } }
					}),
					col('trust', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('user_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'VerificationMember_pkey' })]
			}),
			this.createTable({
				schema: 'public',
				table: 'VerificationRequest',
				columns: [
					col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('created_at', 'timestamp(3)', {
						notNull: true,
						default: fn(sql`now()`),
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('error', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
					col('kind', '"VerificationRequestKind"', {
						notNull: true,
						codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'VerificationRequestKind' } }
					}),
					col('linked_accounts', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('member_row_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('moderator_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('processed_at', 'timestamp(3)', {
						codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } }
					}),
					col('reason', 'text', { codecRef: { codecId: 'pg/text@1' } }),
					col('stage_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
					col('trust', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
					col('user_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } })
				],
				constraints: [primaryKey(['id'], { name: 'VerificationRequest_pkey' })]
			}),
			this.createIndex({
				schema: 'public',
				table: 'GuildVerificationRule',
				index: 'GuildVerificationRule_guild_id_idx',
				columns: ['guild_id']
			}),
			this.createIndex({
				schema: 'public',
				table: 'GuildVerificationStage',
				index: 'GuildVerificationStage_guild_id_position_idx',
				columns: ['guild_id', 'position']
			}),
			this.createIndex({
				schema: 'public',
				table: 'VerificationMember',
				index: 'VerificationMember_guild_id_status_created_at_idx',
				columns: ['guild_id', 'status', 'created_at']
			}),
			this.createIndex({
				schema: 'public',
				table: 'VerificationMember',
				index: 'VerificationMember_guild_id_user_id_idx',
				columns: ['guild_id', 'user_id']
			}),
			this.createIndex({
				schema: 'public',
				table: 'VerificationMember',
				index: 'VerificationMember_rule_id_idx',
				columns: ['rule_id']
			}),
			this.createIndex({
				schema: 'public',
				table: 'VerificationMember',
				index: 'VerificationMember_stage_id_idx',
				columns: ['stage_id']
			}),
			this.createIndex({
				schema: 'public',
				table: 'VerificationRequest',
				index: 'VerificationRequest_guild_id_created_at_idx',
				columns: ['guild_id', 'created_at']
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildVerification',
				foreignKey: {
					name: 'GuildVerification_id_fkey',
					columns: ['id'],
					references: { schema: 'public', table: 'Modules', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildVerificationRule',
				foreignKey: {
					name: 'GuildVerificationRule_guild_id_fkey',
					columns: ['guild_id'],
					references: { schema: 'public', table: 'Guild', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'GuildVerificationStage',
				foreignKey: {
					name: 'GuildVerificationStage_guild_id_fkey',
					columns: ['guild_id'],
					references: { schema: 'public', table: 'Guild', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'VerificationMember',
				foreignKey: {
					name: 'VerificationMember_guild_id_fkey',
					columns: ['guild_id'],
					references: { schema: 'public', table: 'Guild', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'VerificationMember',
				foreignKey: {
					name: 'VerificationMember_rule_id_fkey',
					columns: ['rule_id'],
					references: { schema: 'public', table: 'GuildVerificationRule', columns: ['id'] },
					onDelete: 'setNull',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'VerificationMember',
				foreignKey: {
					name: 'VerificationMember_stage_id_fkey',
					columns: ['stage_id'],
					references: { schema: 'public', table: 'GuildVerificationStage', columns: ['id'] },
					onDelete: 'setNull',
					onUpdate: 'cascade'
				}
			}),
			this.addForeignKey({
				schema: 'public',
				table: 'VerificationRequest',
				foreignKey: {
					name: 'VerificationRequest_guild_id_fkey',
					columns: ['guild_id'],
					references: { schema: 'public', table: 'Guild', columns: ['id'] },
					onDelete: 'cascade',
					onUpdate: 'cascade'
				}
			}),
			// The names of the rules and of the stages are unique in a guild whatever their case:
			createIndex(
				'GuildVerificationRule',
				'GuildVerificationRule_guild_id_lower_name_key',
				'CREATE UNIQUE INDEX "GuildVerificationRule_guild_id_lower_name_key" ON "public"."GuildVerificationRule" ("guild_id", lower("name"))',
				'Create the unique index on the names of the rules'
			),
			createIndex(
				'GuildVerificationStage',
				'GuildVerificationStage_guild_id_lower_name_key',
				'CREATE UNIQUE INDEX "GuildVerificationStage_guild_id_lower_name_key" ON "public"."GuildVerificationStage" ("guild_id", lower("name"))',
				'Create the unique index on the names of the stages'
			),
			createIndex(
				'GuildVerificationStage',
				'GuildVerificationStage_guild_id_trust_key',
				`CREATE UNIQUE INDEX "GuildVerificationStage_guild_id_trust_key" ON "public"."GuildVerificationStage" ("guild_id") WHERE "challenge" = 'Trust'`,
				'Create the partial unique index on the Trust stage of a guild'
			),
			// A member waits in one place at most, which is what makes a second flow impossible:
			createIndex(
				'VerificationMember',
				'VerificationMember_guild_id_user_id_waiting_key',
				`CREATE UNIQUE INDEX "VerificationMember_guild_id_user_id_waiting_key" ON "public"."VerificationMember" ("guild_id", "user_id") WHERE "status" = 'Waiting'`,
				'Create the partial unique index on the waiting member of a guild'
			),
			// The requests the bot did not handle yet, which it sweeps every 30 seconds in case a notification was lost:
			createIndex(
				'VerificationRequest',
				'VerificationRequest_created_at_pending_idx',
				'CREATE INDEX "VerificationRequest_created_at_pending_idx" ON "public"."VerificationRequest" ("created_at") WHERE "processed_at" IS NULL',
				'Create the partial index on the requests that are not handled yet'
			),
			copyRows('GuildVerification', 'Copy the settings of the Join Guard and of the Onboarding', [CopySettings]),
			copyRows('GuildVerificationRule', 'Copy the rules of the Join Guard', [CopyRules, continueIds('GuildVerificationRule')]),
			copyRows('GuildVerificationStage', 'Copy the stages of the Onboarding, and make the checkpoint a stage', [
				CopyStages,
				continueIds('GuildVerificationStage'),
				CopyCheckpointStage
			]),
			copyRows('VerificationMember', 'Copy where the members are, one row each', [ReadStays, CopyMembers])
		];
	}
}

MigrationCLI.run(import.meta.url, M);
