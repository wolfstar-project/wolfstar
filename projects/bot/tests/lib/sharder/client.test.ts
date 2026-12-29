import { bindShardClient } from '#lib/sharder/client';
import type { GatewayClient } from '@wolfstar/plugin-gateway';
import type { ShardClient } from '@wolfstar/plugin-sharder';
import { EventEmitter } from 'node:events';

type FakeShard = Pick<ShardClient, 'shards' | 'ready' | 'fetchGatewayInformation' | 'setCloseHandler'>;

function createShard(shards: Array<number>) {
	const ready = vi.fn<ShardClient['ready']>();
	const setCloseHandler = vi.fn<ShardClient['setCloseHandler']>();
	const shard: FakeShard = { shards, ready, fetchGatewayInformation: vi.fn(), setCloseHandler };
	// What the manager runs when it closes the shard, which exits once it resolves:
	const close = async () => setCloseHandler.mock.lastCall?.[0]?.();
	return { shard: shard as ShardClient, ready, close };
}

function createGatewayClient() {
	const emitter = new EventEmitter();
	const destroy = vi.fn<GatewayClient['destroy']>().mockResolvedValue();
	const client: object = Object.assign(emitter, { gateway: {}, destroy });
	return { client: client as GatewayClient, emitter, destroy };
}

describe('bindShardClient', () => {
	test('GIVEN every gateway shard identified THEN the shard is ready once', () => {
		const { shard, ready } = createShard([0, 1]);
		const { client, emitter } = createGatewayClient();
		bindShardClient(shard, client);

		emitter.emit('shardReady', 0);
		expect(ready).not.toHaveBeenCalled();
		emitter.emit('shardReady', 1);
		emitter.emit('shardReady', 1);
		expect(ready).toHaveBeenCalledOnce();
	});

	test('GIVEN gateway shards that resumed the sessions kept in Redis THEN the shard is ready', () => {
		const { shard, ready } = createShard([0, 1]);
		const { client, emitter } = createGatewayClient();
		bindShardClient(shard, client);

		emitter.emit('shardResume', 0);
		emitter.emit('shardReady', 1);
		expect(ready).toHaveBeenCalledOnce();
	});

	test('GIVEN the manager closes the shard THEN its sessions stay resumable for the next process', async () => {
		const { shard, close } = createShard([0]);
		const { client, destroy } = createGatewayClient();
		bindShardClient(shard, client);

		await expect(close()).resolves.toBeUndefined();
		expect(destroy).toHaveBeenCalledExactlyOnceWith({ resumable: true });
	});
});
