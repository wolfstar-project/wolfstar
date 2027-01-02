import { container } from '@wolfstar/http-framework';
import { ClientUser } from '@wolfstar/plugin-gateway';

/**
 * Reads the user of the bot from the API, for the process that never connects to the gateway: `gatewayClient.user` is
 * only set by what the connection receives, and what compares an author or a target with the bot reads it.
 */
export async function loadClientUser(): Promise<void> {
	const { gatewayClient } = container;
	// It is there already when a start that failed is tried again:
	if (gatewayClient.user) {
		return;
	}

	const user = await gatewayClient.api.users.getCurrent();
	gatewayClient.user = new ClientUser(user);
}
