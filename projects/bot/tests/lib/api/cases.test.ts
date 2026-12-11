import {
	MaximumCaseDurationLength,
	parseCaseCloseBody,
	parseCaseEditBody,
	parseCaseId,
	parseCaseReference,
	resolveModeratedCase
} from '#lib/api/cases';
import { CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { getModeration } from '#utils/functions';
import { container } from '@wolfstar/http-framework';
import { HttpCodes } from '@wolfstar/plugin-api';
import { PermissionFlagsBits } from 'discord-api-types/v10';

vi.mock('#lib/structures/commands/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/structures/commands/permissions')>()),
	hasCommandPermissionLevel: vi.fn()
}));
vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<typeof import('#utils/functions')>()),
	getModeration: vi.fn()
}));

describe('parseCaseId', () => {
	test.each(['1', '42', '2147483647'])('GIVEN %s THEN it is a case', (value) => {
		expect(parseCaseId(value)).toBe(Number(value));
	});

	test.each([undefined, '', '0', '-1', '1.5', 'abc', '2147483648', '12345678901'])('GIVEN %s THEN it is not', (value) => {
		expect(parseCaseId(value)).toBeNull();
	});
});

describe('parseCaseReference', () => {
	test('GIVEN the number of a case THEN it is read as a number', () => {
		expect(parseCaseReference('12')).toEqual({ id: 12 });
	});

	test('GIVEN the ID of a case in any case THEN it is read as an ID in lower case', () => {
		expect(parseCaseReference('A1b2C3d4')).toEqual({ hash: 'a1b2c3d4' });
	});

	test.each([undefined, '', '0', 'abc', '12345678901', 'g1b2c3d4', '1abcdef0'])('GIVEN %s THEN it names no case', (value) => {
		expect(parseCaseReference(value)).toBeNull();
	});
});

describe('parseCaseEditBody', () => {
	test('GIVEN no object THEN it is refused', () => {
		expect(parseCaseEditBody(null).errors).toHaveLength(1);
		expect(parseCaseEditBody([]).errors).toHaveLength(1);
		expect(parseCaseEditBody('reason').errors).toHaveLength(1);
	});

	test('GIVEN nothing to change THEN it is refused', () => {
		expect(parseCaseEditBody({ notify: true }).errors).toEqual(['body: Give at least one of reason, duration and staffNote.']);
	});

	test('GIVEN the three fields THEN they are trimmed and kept', () => {
		expect(parseCaseEditBody({ reason: '  spam  ', duration: ' 2h ', staffNote: 'seen twice', notify: true })).toEqual({
			data: { reason: 'spam', duration: '2h', staffNote: 'seen twice', notify: true }
		});
	});

	test('GIVEN null or blanks THEN the reason and the note are removed', () => {
		expect(parseCaseEditBody({ reason: null, staffNote: '   ' }).data).toEqual({ reason: null, staffNote: null, notify: false });
	});

	test('GIVEN a text that is too long THEN it is refused', () => {
		const result = parseCaseEditBody({
			reason: 'a'.repeat(501),
			staffNote: 'b'.repeat(1001),
			duration: 'c'.repeat(MaximumCaseDurationLength + 1)
		});
		expect(result.errors).toHaveLength(3);
	});

	test('GIVEN values of the wrong type THEN each is named', () => {
		const result = parseCaseEditBody({ reason: 1, duration: 5, staffNote: true, notify: 'yes' });
		expect(result.errors?.map((error) => error.split(':')[0])).toEqual(['reason', 'staffNote', 'duration', 'notify']);
	});
});

describe('parseCaseCloseBody', () => {
	test('GIVEN no body THEN it closes with no reason', () => {
		expect(parseCaseCloseBody(null)).toEqual({ data: { reason: null, notify: false } });
		expect(parseCaseCloseBody(undefined)).toEqual({ data: { reason: null, notify: false } });
	});

	test('GIVEN a reason THEN it is trimmed', () => {
		expect(parseCaseCloseBody({ reason: ' appealed ', notify: true })).toEqual({ data: { reason: 'appealed', notify: true } });
	});

	test('GIVEN bad values THEN they are refused', () => {
		expect(parseCaseCloseBody('x').errors).toHaveLength(1);
		expect(parseCaseCloseBody({ reason: 3, notify: 1 }).errors).toHaveLength(2);
	});
});

describe('resolveModeratedCase', () => {
	const entry = { id: 7 };
	const fetchCase = vi.fn();
	const fetchCaseByHash = vi.fn();

	function setup(options: { guild?: boolean; member?: boolean } = {}) {
		const { guild = true, member = true } = options;
		Object.assign(container, {
			gatewayClient: {
				guilds: { resolve: vi.fn().mockResolvedValue(guild ? { id: '1' } : null) },
				members: {
					fetch: vi
						.fn()
						.mockResolvedValue(
							member
								? { roles: { ids: ['9'] }, permissions: Promise.resolve({ bitField: PermissionFlagsBits.ManageGuild }) }
								: Promise.reject(new Error('Unknown Member'))
						)
				}
			}
		});
		vi.mocked(getModeration).mockResolvedValue({ fetch: fetchCase, fetchByHash: fetchCaseByHash } as never);
	}

	function run(caseId = '7') {
		const response = { error: vi.fn() };
		const request = { params: { guild: '1', case: caseId }, auth: { id: '2' } };
		return { response, result: resolveModeratedCase(request as never, response as never) };
	}

	beforeEach(() => {
		fetchCase.mockReset().mockResolvedValue(entry);
		fetchCaseByHash.mockReset().mockResolvedValue(entry);
		vi.mocked(hasCommandPermissionLevel).mockReset().mockResolvedValue(true);
	});

	test('GIVEN a moderator and a case THEN both are returned, the level read with their roles and permissions', async () => {
		setup();
		const { result, response } = run();

		await expect(result).resolves.toEqual({ entry, moderatorId: '2' });
		expect(response.error).not.toHaveBeenCalled();
		expect(hasCommandPermissionLevel).toHaveBeenCalledWith(
			{ guildId: '1', member: { user: { id: '2' }, roles: ['9'], permissions: PermissionFlagsBits.ManageGuild.toString() } },
			CommandPermissionLevel.Moderator,
			PermissionFlagsBits.ManageGuild
		);
	});

	test('GIVEN the ID of a case THEN the case is read by it, not by a number', async () => {
		setup();
		const { result } = run('A1B2C3D4');

		await expect(result).resolves.toEqual({ entry, moderatorId: '2' });
		expect(fetchCaseByHash).toHaveBeenCalledWith('a1b2c3d4');
		expect(fetchCase).not.toHaveBeenCalled();
	});

	test('GIVEN an ID no case of the guild has THEN 404', async () => {
		setup();
		fetchCaseByHash.mockResolvedValue(null);
		const { result, response } = run('a1b2c3d4');

		await expect(result).resolves.toBeNull();
		expect(response.error).toHaveBeenCalledWith(HttpCodes.NotFound);
	});

	test('GIVEN an unknown guild THEN 400', async () => {
		setup({ guild: false });
		const { result, response } = run();

		await expect(result).resolves.toBeNull();
		expect(response.error).toHaveBeenCalledWith(HttpCodes.BadRequest);
	});

	test('GIVEN a user who is not in the guild THEN 400', async () => {
		setup({ member: false });
		const { result, response } = run();

		await expect(result).resolves.toBeNull();
		expect(response.error).toHaveBeenCalledWith(HttpCodes.BadRequest);
	});

	test('GIVEN a member below the moderator level THEN 403 and the case is not read', async () => {
		setup();
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(false);
		const { result, response } = run();

		await expect(result).resolves.toBeNull();
		expect(response.error).toHaveBeenCalledWith(HttpCodes.Forbidden);
		expect(fetchCase).not.toHaveBeenCalled();
	});

	test('GIVEN a case that does not exist or a bad number THEN 404', async () => {
		setup();
		fetchCase.mockResolvedValue(null);
		const missing = run();
		await expect(missing.result).resolves.toBeNull();
		expect(missing.response.error).toHaveBeenCalledWith(HttpCodes.NotFound);

		const bad = run('abc');
		await expect(bad.result).resolves.toBeNull();
		expect(bad.response.error).toHaveBeenCalledWith(HttpCodes.NotFound);
	});
});
