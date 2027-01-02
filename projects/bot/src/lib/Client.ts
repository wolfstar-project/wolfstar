// Loads the `broker` client option and `container.broker` types, the module of `stars.config.ts` adds the plugin:
/// <reference types="@wolfstar/plugin-broker/plugin" />

import { runLegacyMigration } from '#lib/database/legacy';
import { loadClientUser } from '#utils/clientUser';
import { loadApplicationEmojis } from '#utils/emojis';
import { traceClientListeners } from '#utils/listenerTracing';
import { getLoggerOptions } from '#utils/logger';
import { envParseBoolean, envParseInteger, envParseString } from '@wolfstar/env-utilities';
import { container } from '@wolfstar/http-framework';
import { createBroker, forwardGatewayDispatches, replayGatewayDispatches } from '@wolfstar/plugin-broker';
import { createRedisCache, createRedisSessionStore } from '@wolfstar/plugin-cache';
import { GatewayClient } from '@wolfstar/plugin-gateway';
import { scheduledTasks } from '@wolfstar/plugin-scheduled-tasks';
import { GatewayIntentBits } from 'discord-api-types/v10';
import type { Resource } from 'i18next';
import { formatCommandSyncFailures, syncCommandsKeepingGoing } from '#lib/commands/sync';
import { parseInternationalizationOptions } from '#lib/i18n/options';
import { WorkerManager } from '#lib/moderation/workers/WorkerManager';
import { bindShardClient, createShardClient } from '#lib/sharder/client';
import { startWorkerMessageRelay } from '#lib/sharder/workers';
import { forwardsDispatches, isGateway, isInteractionsServer, isWorker } from '#utils/worker';
import { fileURLToPath } from 'node:url';

/**
 * What a worker passes as the public key of the application: it has no HTTP server, so no request is ever verified with it.
 */
const WorkerDiscordPublicKey = 'unused-by-workers';

export interface CreateClientOptions {
	/**
	 * The translations, for a build that has no files to read them, nor the pieces, from.
	 */
	readonly resources?: Resource;
}

export function createClient({ resources }: CreateClientOptions = {}) {
	const worker = isWorker();
	// Set when a shard manager spawned this process (`SHARDER_ENABLED`), it then only connects its own gateway shards:
	const shard = createShardClient();

	// The threads that run the word filter, started by `loadAll()`. The interactions server gets no message to filter:
	if (!isInteractionsServer()) container.workers = new WorkerManager();

	// The client registers itself as `container.gatewayClient`:
	// oxlint-disable-next-line no-new
	new GatewayClient({
		discordToken: envParseString('DISCORD_TOKEN'),
		// The key verifies the interaction requests, which a worker never serves: the framework still refuses an empty one.
		discordPublicKey: worker ? WorkerDiscordPublicKey : envParseString('DISCORD_PUBLIC_KEY'),
		intents:
			GatewayIntentBits.AutoModerationExecution |
			GatewayIntentBits.GuildModeration |
			GatewayIntentBits.GuildExpressions |
			GatewayIntentBits.GuildInvites |
			GatewayIntentBits.GuildIntegrations |
			GatewayIntentBits.GuildScheduledEvents |
			GatewayIntentBits.GuildWebhooks |
			GatewayIntentBits.GuildMembers |
			GatewayIntentBits.GuildMessageReactions |
			GatewayIntentBits.GuildMessages |
			GatewayIntentBits.GuildVoiceStates |
			GatewayIntentBits.Guilds |
			GatewayIntentBits.MessageContent,
		...shard?.gatewayOptions,
		// The manager paces the identifies of every shard process:
		gateway: shard ? { buildIdentifyThrottler: () => shard.identifyThrottler } : undefined,
		// Message edit and deletion logs can read the cached content for 48 hours after its last write.
		cache: createRedisCache({ redis: container.redis, prefix: 'wolfstar:cache', ttl: { messages: 48 * 60 * 60 } }),
		// Keeps the shards' sessions in Redis, so a restart resumes them instead of identifying again:
		sessionStore: createRedisSessionStore({ redis: container.redis, prefix: 'wolfstar:sessions' }),
		api: {
			automaticallyConnect: isGateway() && envParseBoolean('API_ENABLED', true),
			listenOptions: {
				host: envParseString('API_HOST', '127.0.0.1'),
				port: envParseInteger('API_PORT', 8282)
			},
			origin: envParseString('API_ORIGIN', '*'),
			prefix: envParseString('API_PREFIX', '') || undefined
		},
		i18n: parseInternationalizationOptions(resources),
		// The logger module of `stars.config.ts` builds the logger from this, the level is the one of `LOG_LEVEL`:
		logger: getLoggerOptions(),
		// Runs the tasks the bot schedules, like the end of a lockdown, from the jobs BullMQ keeps in Redis:
		plugins: [scheduledTasks()],
		// `listeners/errors/taskError` logs the task errors, the plugin's own listener would log them twice:
		loadScheduledTaskErrorListeners: false,
		tasks: {
			queue: 'tasks',
			// The interactions server only schedules the tasks, the gateway runs them:
			consume: !isInteractionsServer(),
			bull: {
				connection: container.redisTasks,
				prefix: 'wolfstar:bull',
				// Completed runs need a bound too. Failed and pending jobs keep their existing retention.
				defaultJobOptions: { removeOnComplete: { age: 48 * 60 * 60, count: 1000 } }
			},
			// A task that sets `waitForReady` is held back until the shards are connected:
			ready: () => container.gatewayClient.isClientReady()
		},
		// `loadAll()` writes the commands to Discord (`registerCommands()`), and not the framework when the server listens: its
		// registration stops at the first command Discord refuses and logs no cause.
		commands: { register: 'off' },
		subcommandsAdvanced: {
			nameCommandsAutogenerated: true
		},
		// A worker reads the dispatches from the stream, as a member of a consumer group sharing them with its peers:
		broker: worker
			? {
					redis: container.redis,
					stream: envParseString('BROKER_STREAM', 'wolfstar:events'),
					group: envParseString('BROKER_GROUP', 'workers'),
					consumer: envParseString('BROKER_CONSUMER', 'worker-1'),
					shutdownSignals: ['SIGTERM', 'SIGINT']
				}
			: undefined
	});

	if (shard) bindShardClient(shard, container.gatewayClient);
	if (worker) replayGatewayDispatches(container.broker, container.gatewayClient);

	// Publishes every gateway dispatch onto a Redis stream, for workers that replay them (see `@wolfstar/plugin-broker`):
	// The listeners of the dispatches do nothing here then, the workers run them (see `RegisterAsDispatchListener`):
	if (forwardsDispatches()) {
		const broker = createBroker({
			redis: container.redis,
			stream: envParseString('BROKER_STREAM', 'wolfstar:events'),
			maxLength: envParseInteger('BROKER_MAX_LENGTH', 10_000)
		});
		forwardGatewayDispatches(container.gatewayClient, broker);
	}

	// A span for every run of a listener of the client, before the pieces are loaded:
	traceClientListeners();

	// A build with no files holds the pieces, and `load()` finds them by itself:
	if (resources) return;
	const srcFolderURL = new URL('..', import.meta.url);
	container.stores.registerPath(fileURLToPath(srcFolderURL));
}

/**
 * Creates the consumer group of the workers before the gateway publishes its first dispatch. A group is created at
 * the end of the stream, so one the first worker creates when it starts would never see what was published before.
 */
async function ensureBrokerGroup() {
	if (!forwardsDispatches()) return;

	const stream = envParseString('BROKER_STREAM', 'wolfstar:events');
	const group = envParseString('BROKER_GROUP', 'workers');
	try {
		await container.redis.xgroup('CREATE', stream, group, '$', 'MKSTREAM');
	} catch (error) {
		// The group is already there, from a worker or from a previous start:
		if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
	}
}

export async function loadAll() {
	const { logger } = container;
	// A listener of an event of Discord only runs on a process that does not forward its dispatches:
	logger.debug(`[Startup] Worker ${isWorker()}, forwards the dispatches ${forwardsDispatches()}, shard ${container.shard?.id ?? 'none'}`);

	// The shards leave it to the shard manager, which does it before it spawns them:
	if (!container.shard) await runLegacyMigration();
	logger.debug('[Startup] The legacy tables were looked at');

	// The emojis are the ones of the application the bot runs as, which staging, beta and production each have:
	// The gateway tells the other modes who the bot is, the interactions server has to ask:
	await Promise.all([loadApplicationEmojis(), isInteractionsServer() ? loadClientUser() : undefined]);
	logger.debug('[Startup] The application emojis were read');
	// It is connected already when a start that failed is tried again:
	if (container.redis.status === 'wait' || container.redis.status === 'end') await container.redis.connect();
	logger.debug('[Startup] Redis connected');
	// Every process reads the snapshot: the gateway and the workers both send the logs. It never throws, and without
	// it no experiment is on:
	await container.experiments?.start();
	logger.debug(`[Startup] The experiments of Ring were read: ${container.experiments?.loaded ?? 'no Ring'}`);
	await ensureBrokerGroup();
	// What a process changes reaches the workers and the interactions server too, which are no shards:
	await startWorkerMessageRelay();

	if (isInteractionsServer()) {
		// The gateway writes the commands, runs the tasks and hears the events. The port is the one of who runs the client:
		await container.gatewayClient.load();
		await container.gatewayClient.listen({ port: envParseInteger('HTTP_PORT', 3000) });
		return;
	}

	await container.workers.start();
	logger.debug('[Startup] The word filter threads started');

	if (isWorker()) {
		// No HTTP server and no gateway connection: load the pieces, then start reading the stream:
		await container.gatewayClient.load();
		await container.broker.start();
		return;
	}

	// Loads the pieces, starts the HTTP interactions endpoint, writes the commands, then connects the gateway shards:
	await container.gatewayClient.load();
	await container.gatewayClient.listen({
		address: envParseString('HTTP_ADDRESS', '127.0.0.1'),
		port: envParseInteger('HTTP_PORT', 3000)
	});
	await registerCommands();
	await container.gatewayClient.connect();
}

/**
 * Writes the commands to Discord, only what changed since the last start, and logs what it could not write.
 *
 * @remarks
 *
 * The framework takes no lock, so one process does it: the gateway (a worker never listens), and with the sharder its
 * first shard. A command that Discord refuses is logged with its name and the answer, and the other commands are
 * still written (`syncCommandsKeepingGoing`). `stars codegen` and `stars commands` set `STARS_COMMANDS_DUMP`, which skips it.
 * It never throws: the bot serves its interactions with the commands Discord already has.
 */
async function registerCommands() {
	const { logger } = container;
	if (process.env.STARS_COMMANDS_DUMP === '1') return;
	if (isWorker() || (container.shard !== null && container.shard.id !== 0)) return;

	try {
		const failures = await syncCommandsKeepingGoing(container.gatewayClient.registry);
		if (failures.length === 0) return;

		for (const line of formatCommandSyncFailures(failures)) logger.warn(line);
		logger.warn(`[Commands] ${failures.length} could not be registered, the ones Discord already has are served as they are`);
	} catch (error) {
		logger.warn('[Commands] The registration failed', error);
	}
}

declare module '@wolfstar/plugin-gateway' {
	// The cache is the Redis one, so the getters computed from it (`member.kickable`, `message.deletable`…) answer a
	// promise. Without this they are typed as plain values, and an `if` on one of them is always true.
	interface GatewayCacheConfig {
		asynchronous: true;
	}
}
