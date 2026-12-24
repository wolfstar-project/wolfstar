import { dispatchShardMessage, type ShardMessage } from '#lib/sharder/messages';
import { closeTelemetry } from '#utils/shutdown';
import { container } from '@wolfstar/http-framework';
import type { GatewayClient } from '@wolfstar/plugin-gateway';
import { ShardClient } from '@wolfstar/plugin-sharder';

/**
 * Creates the shard's side of the sharder when a manager spawned this process, and sets `container.shard`.
 *
 * @returns The shard, `null` when the bot runs in a single process.
 */
export function createShardClient(): ShardClient | null {
	const shard = ShardClient.context === null ? null : new ShardClient();
	container.shard = shard;
	if (shard === null) return null;

	shard.on('message', (body: ShardMessage, from) => {
		// A message sent to every shard comes back to the one that sent it:
		if (from === shard.id) return;
		dispatchShardMessage(body);
	});

	return shard;
}

/**
 * Binds a gateway client to its shard: the manager's `GET /gateway/bot` is reused, the shard is ready once all of its
 * gateway shards are connected (identified or resumed), and the manager closing the shard disconnects them.
 *
 * @param shard - The shard of this process.
 * @param client - The client that connects the gateway shards of {@linkcode shard}.
 */
export function bindShardClient(shard: ShardClient, client: GatewayClient) {
	client.gateway.fetchGatewayInformation = () => shard.fetchGatewayInformation();

	const pending = new Set(shard.shards);
	const onConnected = (shardId: number) => {
		if (pending.delete(shardId) && pending.size === 0) void shard.ready();
	};
	// A gateway shard that resumes the session kept in Redis gets `RESUMED` and no `READY`, so it never emits
	// `shardReady`: the manager would close the shard when it is not ready in time, and the next one would resume again.
	client.on('shardReady', onConnected);
	client.on('shardResume', onConnected);

	shard.setCloseHandler(async () => {
		// The manager closes a shard to start it again (a deploy, a restart). Closed as resumable, the sessions stay in Redis
		// and Discord keeps them, so the next process gets the events of the meantime instead of losing them:
		await client.destroy({ resumable: true });
		await closeTelemetry();
	});
}

declare module '@sapphire/pieces' {
	interface Container {
		/**
		 * The shard's side of the sharder, `null` when the bot runs in a single process.
		 */
		shard: ShardClient | null;
	}
}
