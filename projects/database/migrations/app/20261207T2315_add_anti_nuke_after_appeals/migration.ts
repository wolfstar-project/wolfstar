#!/usr/bin/env -S node
import type { Contract as Start } from '../../snapshots/279db39578345976b2713a969c594bfa17b6f008d8092b1627eb6196d7fed4b0/contract';
import startContract from '../../snapshots/279db39578345976b2713a969c594bfa17b6f008d8092b1627eb6196d7fed4b0/contract.json' with { type: 'json' };
import type { Contract as End } from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract';
import endContract from '../../snapshots/285803e649ca0ec28348b264cd14f13bcb77504d9ea80217abc31ba6bb22fd5d/contract.json' with { type: 'json' };
import { Migration, MigrationCLI, col, fn, lit, primaryKey } from '@prisma/orm-postgres/migration';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'AntiNukeCategory',
        members: ['Channels', 'Roles', 'Members', 'Webhooks', 'Expressions', 'Bots', 'Server'],
      }),
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'AntiNukeOutcome',
        members: ['Punished', 'Failed', 'Reported'],
      }),
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'AntiNukePunishment',
        members: ['StripRoles', 'Kick', 'Ban', 'Timeout'],
      }),
      this.createNativeEnumType({
        schema: 'public',
        typeName: 'AntiNukeResolution',
        members: ['RolesReturned', 'Dismissed'],
      }),
      this.createTable({
        schema: 'public',
        table: 'AntiNukeIncident',
        columns: [
          col('action_count', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
          col('case_id', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('category', '"AntiNukeCategory"', {
            notNull: true,
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukeCategory' } },
          }),
          col('channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
          col('created_at', 'timestamp(3)', {
            notNull: true,
            default: fn('now()'),
            codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } },
          }),
          col('detail', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('entries', '"jsonb"', {
            notNull: true,
            default: fn("'[]'::jsonb"),
            codecRef: {
              codecId: 'typed/json@1',
              typeParams: { tsType: 'PrismaJson.AntiNukeIncidentEntries' },
            },
          }),
          col('executor_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('message_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
          col('outcome', '"AntiNukeOutcome"', {
            notNull: true,
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukeOutcome' } },
          }),
          col('punishment', '"AntiNukePunishment"', {
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukePunishment' } },
          }),
          col('resolution', '"AntiNukeResolution"', {
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukeResolution' } },
          }),
          col('resolved_at', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-string@1', typeParams: { precision: 3 } },
          }),
          col('resolved_by', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
          col('taken_roles', 'int8[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/int8@1', many: true },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'AntiNukeIncident_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'GuildAntiNuke',
        columns: [
          col('alert_role_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
          col('enabled', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('immune_roles', 'int8[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/int8@1', many: true },
          }),
          col('immune_users', 'int8[]', {
            notNull: true,
            default: lit([]),
            codecRef: { codecId: 'pg/int8@1', many: true },
          }),
          col('log_channel_id', 'int8', { codecRef: { codecId: 'pg/int8@1' } }),
          col('notify_owner', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('watch_bots', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'GuildAntiNuke_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'GuildAntiNukePolicy',
        columns: [
          col('category', '"AntiNukeCategory"', {
            notNull: true,
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukeCategory' } },
          }),
          col('duration', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('enabled', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('guild_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('punishment', '"AntiNukePunishment"', {
            notNull: true,
            codecRef: { codecId: 'pg/enum@1', typeParams: { typeName: 'AntiNukePunishment' } },
          }),
          col('threshold', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('window', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'GuildAntiNukePolicy_pkey' })],
      }),
      this.addUnique({
        schema: 'public',
        table: 'GuildAntiNukePolicy',
        constraint: 'GuildAntiNukePolicy_guild_id_category_key',
        columns: ['guild_id', 'category'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'AntiNukeIncident',
        index: 'AntiNukeIncident_guild_id_created_at_idx',
        columns: ['guild_id', 'created_at'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'AntiNukeIncident',
        foreignKey: {
          name: 'AntiNukeIncident_guild_id_fkey',
          columns: ['guild_id'],
          references: { schema: 'public', table: 'Guild', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'GuildAntiNuke',
        foreignKey: {
          name: 'GuildAntiNuke_id_fkey',
          columns: ['id'],
          references: { schema: 'public', table: 'Modules', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'GuildAntiNukePolicy',
        foreignKey: {
          name: 'GuildAntiNukePolicy_guild_id_fkey',
          columns: ['guild_id'],
          references: { schema: 'public', table: 'Guild', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
