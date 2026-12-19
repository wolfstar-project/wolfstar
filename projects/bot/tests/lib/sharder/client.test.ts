import { bindShardClient } from '#lib/sharder/client';
import type { GatewayClient } from '@wolfstar/plugin-gateway';
import type { ShardClient } from '@wolfstar/plugin-sharder';
import { EventEmitter } from 'node:events';

type FakeShard = Pick<ShardClient, 'shards' | 'ready' | 'fetchGatewayInformation' | 'setCloseHandler'>;

function createShard(shards: Array<number>) {
	const ready = vi.fn<ShardClient['ready']>();
	const shard: FakeShard = { shards, ready, fetchGatewayInformation: vi.fn(), setCloseHandler: vi.fn() };
	return { shard: shard as ShardClient, ready };
}

function createGatewayClient() {
	const emitter = new EventEmitter();
	const client = Object.assign(emitter, { gateway: {} });
	return { client: client as GatewayClient, emitter };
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
});
