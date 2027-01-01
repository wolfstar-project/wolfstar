import { fetchAllMembers, MemberPageSize } from '#utils/functions/members';
import { container } from '@wolfstar/http-framework';

describe('fetchAllMembers', () => {
	const original = container.gatewayClient;
	const request = vi.fn();
	const list = vi.fn();

	beforeEach(() => {
		vi.resetAllMocks();
		Object.assign(container, { gatewayClient: { members: { request, list } } });
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		Object.assign(container, { gatewayClient: original });
	});

	test('GIVEN the gateway THEN they are requested from it', async () => {
		vi.stubEnv('BOT_MODE', 'gateway');
		request.mockResolvedValue([{ id: '1' }]);

		await expect(fetchAllMembers('9')).resolves.toEqual([{ id: '1' }]);
		expect(list).not.toHaveBeenCalled();
	});

	test('GIVEN the interactions server THEN they are listed page by page', async () => {
		vi.stubEnv('BOT_MODE', 'interactions');
		const first = Array.from({ length: MemberPageSize }, (_, index) => ({ id: String(index + 1) }));
		list.mockResolvedValueOnce(first).mockResolvedValueOnce([{ id: '5000' }]);

		await expect(fetchAllMembers('9')).resolves.toEqual([...first, { id: '5000' }]);
		expect(list.mock.calls).toEqual([
			['9', { limit: MemberPageSize, after: undefined }],
			['9', { limit: MemberPageSize, after: String(MemberPageSize) }]
		]);
		expect(request).not.toHaveBeenCalled();
	});
});
