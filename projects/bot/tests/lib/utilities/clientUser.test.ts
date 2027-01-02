import { loadClientUser } from '#utils/clientUser';
import { container } from '@wolfstar/http-framework';

describe('loadClientUser', () => {
	const original = container.gatewayClient;
	const getCurrent = vi.fn();

	beforeEach(() => {
		getCurrent.mockReset().mockResolvedValue({ id: '1', username: 'WolfStar', discriminator: '0', avatar: null, global_name: null });
		Object.assign(container, { gatewayClient: { user: null, api: { users: { getCurrent } } } });
	});

	afterEach(() => {
		Object.assign(container, { gatewayClient: original });
	});

	test('GIVEN a client that never connects to the gateway THEN it knows its own user', async () => {
		await loadClientUser();

		expect(container.gatewayClient.user?.id).toBe('1');
		expect(container.gatewayClient.user?.username).toBe('WolfStar');
	});

	test('GIVEN a start that is tried again THEN the user is not asked for twice', async () => {
		await loadClientUser();
		await loadClientUser();

		expect(getCurrent).toHaveBeenCalledOnce();
	});
});
