import { runVerificationTimeLimit } from '#lib/verification/timeLimits';
import { UserTask } from '#root/scheduled-tasks/verificationTimeLimit';
import { container } from '@wolfstar/http-framework';

vi.mock('#lib/verification/timeLimits', () => ({ runVerificationTimeLimit: vi.fn() }));

// The task is run on its prototype, which reads the container every piece reads:
const task = Object.create(UserTask.prototype) as UserTask;
const payload = { memberRowId: '5', runAt: 1000 };

describe('verificationTimeLimit', () => {
	beforeEach(() => Object.assign(container, { logger: { debug: vi.fn() } }));

	test('GIVEN what Discord refused THEN the job throws, so it is tried again while the member waits', async () => {
		vi.mocked(runVerificationTimeLimit).mockResolvedValueOnce('Refused');

		await expect(task.run(payload)).rejects.toThrow('the row 5');
	});

	test.each(['Done', 'Left', 'Off', 'LetIn', 'Moved', 'Later', 'Failed'] as const)('GIVEN %s THEN the job is done', async (outcome) => {
		vi.mocked(runVerificationTimeLimit).mockResolvedValueOnce(outcome);

		await expect(task.run(payload)).resolves.toBeNull();
		expect(runVerificationTimeLimit).toHaveBeenLastCalledWith('5', 1000);
	});
});
