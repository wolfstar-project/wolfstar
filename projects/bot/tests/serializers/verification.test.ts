import { getConfigurableKeys, SerializerStore } from '#lib/database';
import type { Serializer } from '#lib/database';
import { getVerificationRoleProblem } from '#lib/verification/permissions';
import { UserSerializer as RoleSerializer } from '#root/serializers/manageableRole';
import { UserSerializer as NumberSerializer } from '#root/serializers/number';
import { UserSerializer as StringSerializer } from '#root/serializers/string';
import { container } from '@wolfstar/http-framework';
import { getDefaultGuildSettings } from 'wolfstar-database';
import { findVerificationSettingsConflict } from '#lib/verification/settings';

vi.mock('#lib/verification/permissions', () => ({ getVerificationRoleProblem: vi.fn() }));

const t = (key: string) => key;
const guildId = '254360814063058944';

describe('verification settings', () => {
	const store = () => container.stores.get('serializers');
	const context = (property: Parameters<ReturnType<typeof getConfigurableKeys>['get']>[0]): Serializer.UpdateContext =>
		({
			entry: getConfigurableKeys().get(property)!,
			entity: { ...getDefaultGuildSettings(), id: guildId },
			guild: { id: guildId },
			t
		}) as never;

	beforeAll(async () => {
		container.stores.register(new SerializerStore());
		const pieces = { manageableRole: RoleSerializer, number: NumberSerializer, string: StringSerializer };
		for (const [name, piece] of Object.entries(pieces)) {
			await container.stores.loadPiece({ store: 'serializers', name, piece: piece as never });
		}
		await store().loadAll();
	});

	test('GIVEN the minimum trust THEN it goes from 1 to 3', () => {
		const ctx = context('verificationMinimumTrust');
		const number = store().get('number') as NumberSerializer;

		expect(number.isValid(1, ctx)).toBe(true);
		expect(number.isValid(3, ctx)).toBe(true);
		expect(() => number.isValid(0, ctx)).toThrow('serializers:invalidInt');
		expect(() => number.isValid(4, ctx)).toThrow('serializers:invalidInt');
	});

	test('GIVEN the direct message THEN it has 1 to 500 characters', () => {
		const ctx = context('verificationDirectMessageContent');
		const text = store().get('string') as StringSerializer;

		expect(text.isValid('Welcome to {server}', ctx)).toBe(true);
		expect(text.isValid('a'.repeat(500), ctx)).toBe(true);
		expect(text.isValid('a'.repeat(501), ctx)).toBe(false);
		expect(text.isValid('', ctx)).toBe(false);
	});

	test('GIVEN the role the other key already has THEN it is refused, one role cannot be both', async () => {
		const role = store().get('manageableRole') as RoleSerializer;
		const pending = {
			...context('verificationPendingRole'),
			entity: { ...getDefaultGuildSettings(), id: guildId, verificationVerifiedRole: '300' }
		};
		const verified = {
			...context('verificationVerifiedRole'),
			entity: { ...getDefaultGuildSettings(), id: guildId, verificationPendingRole: '300' }
		};
		vi.mocked(getVerificationRoleProblem).mockResolvedValue(null);

		await expect(role.isValid('300', pending as Serializer.UpdateContext)).rejects.toBe('serializers:verificationSameRoles');
		await expect(role.isValid('300', verified as Serializer.UpdateContext)).rejects.toBe('serializers:verificationSameRoles');
		await expect(role.isValid('301', pending as Serializer.UpdateContext)).resolves.toBe(true);
	});

	test('GIVEN a pending or a verified role THEN it must be one the bot can manage', async () => {
		const ctx = context('verificationPendingRole');
		const role = store().get('manageableRole') as RoleSerializer;

		vi.mocked(getVerificationRoleProblem).mockResolvedValueOnce(null);
		await expect(role.isValid('300', ctx)).resolves.toBe(true);

		vi.mocked(getVerificationRoleProblem).mockResolvedValueOnce('above');
		await expect(role.isValid('300', ctx)).rejects.toBe('serializers:roleNotManageable');

		vi.mocked(getVerificationRoleProblem).mockResolvedValueOnce('unknown');
		await expect(role.isValid('300', ctx)).rejects.toBe('serializers:invalidRole');
	});

	test('GIVEN a write of several keys THEN the roles are checked together, as they end up', () => {
		const settings = { ...getDefaultGuildSettings()!, id: guildId };

		expect(findVerificationSettingsConflict({ ...settings, verificationPendingRole: '300', verificationVerifiedRole: '300' })).toBe(
			'serializers:verificationSameRoles'
		);
		expect(findVerificationSettingsConflict({ ...settings, verificationPendingRole: '300', verificationVerifiedRole: '301' })).toBeNull();
		expect(findVerificationSettingsConflict(settings)).toBeNull();
	});
});
