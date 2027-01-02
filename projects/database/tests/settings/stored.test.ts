import { Tables } from '../../src/settings/columns.js';
import { ConfigurationTables, hasStoredSettings } from '../../src/settings/storage.js';

const Guild = '254360814063058944';
const bare = {
	id: BigInt(Guild),
	language: 'en-US',
	timezone: 'UTC',
	timeFormat: 'ShortDateTime',
	ephemeralResponses: false,
	updatesChannelId: null
};

/** A database where the guild has these rows, and none in the other tables of the settings. */
function ormWith({ guild = null, modules = null, roleRule = null }: { guild?: object | null; modules?: object | null; roleRule?: object | null }) {
	const tables = Object.create(null);
	for (const name of Tables) {
		tables[name] = { first: async () => null };
	}

	for (const name of ConfigurationTables) {
		tables[name] = { where: () => ({ first: async () => null }) };
	}

	tables.GuildRoleRule = { where: () => ({ first: async () => roleRule }) };
	tables.Guild = { first: async () => guild };
	tables.Modules = { first: async () => modules };

	return { public: tables };
}

describe('hasStoredSettings', () => {
	test('GIVEN a guild with no row THEN it has no settings', async () => {
		await expect(hasStoredSettings(ormWith({}), Guild)).resolves.toBe(false);
	});

	test('GIVEN a guild whose row was only made for its first case THEN it has no settings', async () => {
		await expect(hasStoredSettings(ormWith({ guild: bare }), Guild)).resolves.toBe(false);
	});

	test('GIVEN a guild with the defaults and a role rule THEN it is set up, so the first setup does not turn the rule off', async () => {
		await expect(hasStoredSettings(ormWith({ guild: bare, roleRule: {} }), Guild)).resolves.toBe(true);
	});

	test('GIVEN a guild with another language THEN it has settings', async () => {
		await expect(hasStoredSettings(ormWith({ guild: { ...bare, language: 'it' } }), Guild)).resolves.toBe(true);
	});

	test('GIVEN a guild with a row of settings, even the defaults THEN it has settings', async () => {
		await expect(hasStoredSettings(ormWith({ guild: bare, modules: { id: BigInt(Guild) } }), Guild)).resolves.toBe(true);
	});
});
