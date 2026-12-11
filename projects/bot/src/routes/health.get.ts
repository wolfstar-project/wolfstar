import { HttpCodes, Route } from '@wolfstar/plugin-api';

/**
 * The healthcheck of the deployment. Railway keeps the running deployment until a new one answers 200 here, so a
 * deployment that exits during its migrations or before its shards connect never takes the bot offline.
 */
export class HealthRoute extends Route {
	public run(_request: Route.Request, response: Route.Response) {
		const ready = this.container.gatewayClient.isClientReady();
		return response.status(ready ? HttpCodes.OK : HttpCodes.ServiceUnavailable).json({ ready });
	}
}
