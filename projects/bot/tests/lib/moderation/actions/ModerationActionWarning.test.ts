import { ModerationActionWarning } from '#lib/moderation/actions/ModerationActionWarning';
import { getModeration } from '#utils/functions';
import { TypeMetadata } from '#utils/moderationConstants';
import type { Guild } from '@wolfstar/plugin-gateway';

vi.mock('#utils/functions', async (importOriginal) => ({ ...(await importOriginal<object>()), getModeration: vi.fn() }));

const guild = { id: '254360814063058944' } as Guild;
const entry = { userId: '266624760782258186', reason: null, metadata: 0 };

type Filter = (candidate: { id: number; metadata: number }) => boolean;

describe('undoing a warning', () => {
	const complete = vi.fn(async () => undefined);
	const retrieve = vi.fn<(options: { filter: Filter }) => Promise<{ id: number } | null>>();
	const undoPre = (data?: { caseId?: number }) =>
		(ModerationActionWarning.prototype as unknown as { handleUndoPre: (...args: unknown[]) => Promise<void> }).handleUndoPre.call(
			{ retrieveLastModerationEntryFromUser: retrieve },
			guild,
			entry,
			data
		);

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getModeration).mockResolvedValue({ complete } as never);
	});

	test('GIVEN no case number THEN the last warning that is open is the one that ends', async () => {
		retrieve.mockResolvedValue({ id: 7 });

		await undoPre();

		expect(complete).toHaveBeenCalledWith({ id: 7 });
		const { filter } = retrieve.mock.calls[0]![0];
		expect(filter({ id: 7, metadata: 0 })).toBe(true);
		// The case that a removal creates is not a warning to remove:
		expect(filter({ id: 8, metadata: TypeMetadata.Undo })).toBe(false);
	});

	test('GIVEN the number of a case THEN only that warning ends, not a newer one', async () => {
		retrieve.mockResolvedValue({ id: 3 });

		await undoPre({ caseId: 3 });

		const { filter } = retrieve.mock.calls[0]![0];
		expect(filter({ id: 3, metadata: 0 })).toBe(true);
		expect(filter({ id: 5, metadata: 0 })).toBe(false);
		expect(complete).toHaveBeenCalledWith({ id: 3 });
	});

	test('GIVEN no warning in course THEN nothing ends', async () => {
		retrieve.mockResolvedValue(null);

		await undoPre({ caseId: 3 });

		expect(complete).not.toHaveBeenCalled();
	});
});

describe('whether a user has a warning to remove', () => {
	const retrieve = vi.fn();
	const check = () =>
		ModerationActionWarning.prototype.hasOpenWarning.call({ retrieveLastModerationEntryFromUser: retrieve } as never, guild, entry.userId);

	test('GIVEN an open warning THEN it is true, and without one it is false', async () => {
		retrieve.mockResolvedValueOnce({ id: 1 });
		await expect(check()).resolves.toBe(true);

		retrieve.mockResolvedValueOnce(null);
		await expect(check()).resolves.toBe(false);
	});
});
