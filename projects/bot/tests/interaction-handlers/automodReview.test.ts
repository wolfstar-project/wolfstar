import { statusContaining } from '../mocks/status';
import { AutomodReviewSpamWindow, encodeAutomodReviewId, getAutomodReviewMenu, withAutomodReviewMenu } from '#lib/moderation/automod/review';
import { deleteMemberMessagesSince } from '#lib/moderation/cleanup/members';
import { deleteMarkedMessage } from '#lib/moderation/logs/ownDeletes';
import { fetchUserReportEnabled, readSettings } from '#lib/database';
import { getAction } from '#lib/moderation/actions';
import { checkTargetCanBeModerated } from '#lib/moderation/common/checks';
import { fetchGuildTranslator } from '#lib/moderation/reports/submit';
import { getModeration } from '#utils/functions';
import { hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { UserInteractionHandler } from '#root/interaction-handlers/automodReview';
import { container } from '@wolfstar/http-framework';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord-api-types/v10';

vi.mock('#lib/moderation/logs/ownDeletes', () => ({ deleteMarkedMessage: vi.fn() }));
vi.mock('#lib/moderation/cleanup/members', () => ({ deleteMemberMessagesSince: vi.fn() }));
vi.mock('#lib/database', () => ({ fetchUserReportEnabled: vi.fn(), readSettings: vi.fn() }));
vi.mock('#lib/moderation/actions', () => ({ getAction: vi.fn() }));
vi.mock('#lib/moderation/common/checks', () => ({ checkTargetCanBeModerated: vi.fn() }));
vi.mock('#lib/moderation/reports/submit', () => ({ fetchGuildTranslator: vi.fn() }));
vi.mock('#utils/functions', async (importOriginal) => ({
	...(await importOriginal<{ getModeration: typeof getModeration }>()),
	getModeration: vi.fn()
}));
vi.mock('#lib/structures/commands/permissions');
vi.mock('@wolfstar/plugin-i18next');

const guildId = '254360814063058944';
const target = { channelId: '22222222222222222', messageId: '33333333333333333', userId: '266624760782258186' };
const content = (verb: Parameters<typeof encodeAutomodReviewId>[1]) => encodeAutomodReviewId(target, verb).split('.').slice(1);

describe('the review menu under the log of a rule', () => {
	// The handler is run on a copy of its prototype, which is all the piece the checks and the deletion read:
	const handler = Object.create(UserInteractionHandler.prototype) as UserInteractionHandler;
	Object.defineProperties(handler, { name: { value: 'automodReview' }, container: { value: container } });

	const reply = vi.fn(async () => undefined);
	const update = vi.fn(async () => undefined);
	const defer = vi.fn(async () => ({ update }));
	const deferUpdate = vi.fn(async () => ({ update }));
	const followup = vi.fn(async () => undefined);
	const logContainer = { type: ComponentType.Container as const, components: [] };
	const interaction = {
		guildId,
		isMenuActionItem: () => true,
		user: { id: '1' },
		member: { user: { id: '1' }, roles: [], permissions: '0' },
		message: withAutomodReviewMenu(
			{ components: [logContainer] },
			getAutomodReviewMenu(((key: string) => key) as never, { guildId, ...target }),
			'Review this log'
		),
		reply,
		defer,
		deferUpdate,
		followup
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getSupportedUserLanguageT).mockReturnValue(((key: string) => key) as never);
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(true);
		vi.mocked(deleteMarkedMessage).mockResolvedValue(undefined as never);
	});

	test('GIVEN a custom ID that is not an item of the menu THEN it says it expired', async () => {
		await handler.run(interaction as never, ['not-an-id', 'ban']);

		expect(reply).toHaveBeenCalledWith(statusContaining('expired'));
		expect(defer).not.toHaveBeenCalled();
	});

	test('GIVEN an item clicked outside a guild THEN it says it expired', async () => {
		await handler.run({ ...interaction, guildId: undefined } as never, content('delete'));

		expect(reply).toHaveBeenCalledWith(statusContaining('expired'));
		expect(defer).not.toHaveBeenCalled();
	});

	test('GIVEN a member who is no moderator THEN nothing is done and they are told so', async () => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(false);

		await handler.run(interaction as never, content('ban'));

		expect(update).toHaveBeenCalledWith(statusContaining('preconditions:moderator'));
		expect(deleteMarkedMessage).not.toHaveBeenCalled();
	});

	test.each([
		['delete', PermissionFlagsBits.ManageMessages],
		['spam', PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ModerateMembers],
		['dismiss', PermissionFlagsBits.ManageMessages],
		['timeout', PermissionFlagsBits.ModerateMembers],
		['kick', PermissionFlagsBits.KickMembers],
		['ban', PermissionFlagsBits.BanMembers]
	] as const)('GIVEN the %s item THEN a server without moderator roles asks for its permission', async (verb, permission) => {
		vi.mocked(hasCommandPermissionLevel).mockResolvedValue(false);

		await handler.run(interaction as never, content(verb));

		expect(hasCommandPermissionLevel).toHaveBeenCalledWith({ guildId, member: interaction.member }, expect.anything(), permission);
	});

	describe('the delete item', () => {
		const permissionsFor = vi.fn();
		const channel = { guildId, permissionsFor };
		const gateway = (overrides: { ownerId?: string; channel?: unknown } = {}) =>
			Object.assign(container, {
				gatewayClient: {
					guilds: { fetch: async () => ({ id: guildId, ownerId: overrides.ownerId ?? '999' }) },
					channels: { fetch: async () => ('channel' in overrides ? overrides.channel : channel) },
					members: { fetch: async (_guild: string, id: string) => ({ id }) }
				}
			});

		beforeEach(() => {
			gateway();
			vi.mocked(readSettings).mockResolvedValue({ rolesModerator: [] } as never);
			permissionsFor.mockResolvedValue({ bitField: PermissionFlagsBits.ManageMessages });
		});

		test('GIVEN the delete item THEN the message goes, marked as deleted by the moderator, and only they are told', async () => {
			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).toHaveBeenCalledWith(target.channelId, target.messageId, { kind: 'automodReview', moderatorId: '1' });
			expect(defer).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteDone'));
		});

		test('GIVEN a message that cannot be deleted THEN the moderator is told it failed', async () => {
			vi.mocked(deleteMarkedMessage).mockRejectedValue(new Error('Missing Permissions'));
			const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);

			await handler.run(interaction as never, content('delete'));

			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteFailed'));
			error.mockRestore();
		});

		test('GIVEN no moderator roles and no Manage Messages in the channel of the message THEN nothing is deleted', async () => {
			permissionsFor.mockResolvedValue({ bitField: 0n });

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteNotAllowed'));
		});

		test('GIVEN a channel of another server THEN nothing is deleted', async () => {
			gateway({ channel: { guildId: '1', permissionsFor } });

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteNotAllowed'));
		});

		test('GIVEN moderator roles THEN the roles are the rule and the channel is not asked', async () => {
			vi.mocked(readSettings).mockResolvedValue({ rolesModerator: ['5'] } as never);
			permissionsFor.mockResolvedValue({ bitField: 0n });

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).toHaveBeenCalled();
		});

		test('GIVEN the owner of the server THEN the message is deleted whatever the overwrites say', async () => {
			gateway({ ownerId: '1' });
			permissionsFor.mockResolvedValue({ bitField: 0n });

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).toHaveBeenCalled();
		});

		test('GIVEN a message in a thread THEN the permission is asked in the channel the thread is in', async () => {
			const threadsChannel = { guildId, permissionsFor };
			const fetched = vi.fn(async (id: string) =>
				id === target.channelId ? { guildId, parentId: '77777777777777777', type: 11 } : threadsChannel
			);
			Object.assign(container, {
				gatewayClient: {
					guilds: { fetch: async () => ({ id: guildId, ownerId: '999' }) },
					channels: { fetch: fetched },
					members: { fetch: async (_guild: string, id: string) => ({ id }) }
				}
			});
			permissionsFor.mockResolvedValue({ bitField: 0n });

			await handler.run(interaction as never, content('delete'));

			expect(fetched).toHaveBeenCalledWith('77777777777777777');
			expect(deleteMarkedMessage).not.toHaveBeenCalled();
		});

		test('GIVEN a channel that cannot be read THEN nothing is deleted', async () => {
			Object.assign(container, {
				gatewayClient: {
					guilds: { fetch: async () => ({ id: guildId, ownerId: '999' }) },
					channels: {
						fetch: async () => {
							throw new Error('Discord is down');
						}
					}
				}
			});
			const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteFailed'));
			error.mockRestore();
		});

		test('GIVEN a channel that is gone THEN Discord has the answer', async () => {
			gateway({ channel: null });

			await handler.run(interaction as never, content('delete'));

			expect(deleteMarkedMessage).toHaveBeenCalled();
		});
	});

	describe('a kick or a ban', () => {
		const unlock = vi.fn();
		const apply = vi.fn();
		const possible = { moderatable: true, kickable: true, bannable: true };

		beforeEach(() => {
			apply.mockResolvedValue({ id: 7 });
			vi.mocked(getAction).mockReturnValue({ isActive: async () => false, apply } as never);
			vi.mocked(checkTargetCanBeModerated).mockResolvedValue(possible as never);
			vi.mocked(fetchUserReportEnabled).mockResolvedValue(false);
			vi.mocked(fetchGuildTranslator).mockResolvedValue(((key: string) => key) as never);
			vi.mocked(getModeration).mockResolvedValue({ createLock: () => unlock } as never);
			Object.assign(container, {
				gatewayClient: { guilds: { fetch: async () => ({ id: guildId }) }, users: { fetch: async (id: string) => ({ id }) } }
			});
		});

		const settings = (overrides: Record<string, boolean>) =>
			vi.mocked(readSettings).mockResolvedValue({
				messagesModeratorNameDisplay: true,
				messagesModerationDm: false,
				logsMemberRemove: false,
				moderationTrackBans: false,
				...overrides
			} as never);

		test('GIVEN the log of removed members turned on THEN the kick holds the moderation lock, and lets it go', async () => {
			settings({ logsMemberRemove: true });

			await handler.run(interaction as never, content('kick'));

			expect(apply).toHaveBeenCalledTimes(1);
			expect(unlock).toHaveBeenCalledTimes(1);
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewActionDone'));
		});

		test('GIVEN a ban that fails THEN the moderation lock is let go all the same', async () => {
			settings({ moderationTrackBans: true });
			apply.mockRejectedValue('moderation:actionFailed');

			await handler.run(interaction as never, content('ban'));

			expect(unlock).toHaveBeenCalledTimes(1);
			expect(update).toHaveBeenCalledWith(statusContaining('moderation:actionFailed'));
		});

		test('GIVEN no log of removed members THEN a kick takes no lock', async () => {
			settings({});

			await handler.run(interaction as never, content('kick'));

			expect(getModeration).not.toHaveBeenCalled();
			expect(apply).toHaveBeenCalledTimes(1);
		});

		test.each([
			['timeout', 'moderatable', 'commands/moderation:timeoutNotModeratable'],
			['kick', 'kickable', 'commands/moderation:kickNotKickable'],
			['ban', 'bannable', 'commands/moderation:banNotBannable']
		] as const)('GIVEN a member the bot cannot %s THEN it is told before the action is taken', async (verb, flag, key) => {
			settings({});
			vi.mocked(checkTargetCanBeModerated).mockResolvedValue({ ...possible, [flag]: false } as never);

			await handler.run(interaction as never, content(verb));

			expect(apply).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining(key));
		});
	});

	describe('the spam item', () => {
		const apply = vi.fn();
		const permissionsFor = vi.fn();

		beforeEach(() => {
			apply.mockResolvedValue({ id: 9 });
			permissionsFor.mockResolvedValue({ bitField: PermissionFlagsBits.ManageMessages });
			vi.mocked(getAction).mockReturnValue({ isActive: async () => false, apply } as never);
			vi.mocked(checkTargetCanBeModerated).mockResolvedValue({ moderatable: true } as never);
			vi.mocked(fetchUserReportEnabled).mockResolvedValue(false);
			vi.mocked(fetchGuildTranslator).mockResolvedValue(((key: string) => key) as never);
			vi.mocked(deleteMemberMessagesSince).mockResolvedValue(4);
			vi.mocked(readSettings).mockResolvedValue({
				rolesModerator: [],
				messagesModeratorNameDisplay: true,
				messagesModerationDm: false,
				logsMemberRemove: false,
				moderationTrackBans: false
			} as never);
			Object.assign(container, {
				gatewayClient: {
					guilds: { fetch: async () => ({ id: guildId, ownerId: '999' }) },
					channels: { fetch: async () => ({ guildId, permissionsFor }) },
					members: { fetch: async (_guild: string, id: string) => ({ id }) },
					users: { fetch: async (id: string) => ({ id }) }
				}
			});
		});

		test('GIVEN the spam item THEN the member is timed out for spam and what they sent in the last hour goes, in the name of the moderator', async () => {
			const before = Date.now();

			await handler.run(interaction as never, content('spam'));

			expect(apply).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ reason: 'events/moderation:reviewSpamReason', duration: expect.any(Number) }),
				expect.anything()
			);
			const [, userId, since, deleter] = vi.mocked(deleteMemberMessagesSince).mock.calls[0];
			expect(userId).toBe(target.userId);
			expect(since).toBeGreaterThanOrEqual(before - AutomodReviewSpamWindow);
			expect(since).toBeLessThanOrEqual(Date.now() - AutomodReviewSpamWindow);
			expect(deleter).toEqual({ userId: '1', source: { kind: 'automodReview', moderatorId: '1' } });
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewSpamDone'));
		});

		test('GIVEN a member who cannot be timed out THEN their messages still go and the moderator is warned why', async () => {
			vi.mocked(checkTargetCanBeModerated).mockResolvedValue({ moderatable: false } as never);

			await handler.run(interaction as never, content('spam'));

			expect(apply).not.toHaveBeenCalled();
			expect(deleteMemberMessagesSince).toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewSpamNoTimeout'));
		});

		test('GIVEN a member the moderation commands refuse to act on THEN their messages stay', async () => {
			vi.mocked(checkTargetCanBeModerated).mockRejectedValue('moderation:actionTargetHigherHierarchyAuthor');

			await handler.run(interaction as never, content('spam'));

			expect(apply).not.toHaveBeenCalled();
			expect(deleteMemberMessagesSince).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('moderation:actionTargetHigherHierarchyAuthor'));
		});

		test('GIVEN no moderator roles THEN only the channels where who clicked has Manage Messages are cleaned', async () => {
			await handler.run(interaction as never, content('spam'));
			const canDeleteIn = vi.mocked(deleteMemberMessagesSince).mock.calls[0][5]!;

			expect(await canDeleteIn('4')).toBe(true);
			permissionsFor.mockResolvedValue({ bitField: 0n });
			expect(await canDeleteIn('4')).toBe(false);
		});

		test('GIVEN no moderator roles and no Manage Messages in the channel of the message THEN nothing is done', async () => {
			permissionsFor.mockResolvedValue({ bitField: 0n });

			await handler.run(interaction as never, content('spam'));

			expect(apply).not.toHaveBeenCalled();
			expect(deleteMemberMessagesSince).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewDeleteNotAllowed'));
		});

		test('GIVEN the messages cannot be read THEN the moderator is told it failed', async () => {
			vi.mocked(deleteMemberMessagesSince).mockRejectedValue(new Error('Discord is down'));
			const error = vi.spyOn(container.logger, 'error').mockImplementation(() => undefined);

			await handler.run(interaction as never, content('spam'));

			expect(update).toHaveBeenCalledWith(statusContaining('events/moderation:reviewSpamDeleteFailed'));
			error.mockRestore();
		});
	});

	describe('the ignore item', () => {
		beforeEach(() => {
			vi.mocked(fetchGuildTranslator).mockResolvedValue(((key: string) => key) as never);
		});

		test('GIVEN the ignore item THEN the log loses its menu and says who closed it, pinging nobody', async () => {
			await handler.run(interaction as never, content('dismiss'));

			expect(defer).not.toHaveBeenCalled();
			expect(update).toHaveBeenCalledWith({
				components: [{ ...logContainer, components: [{ type: ComponentType.TextDisplay, content: '-# events/moderation:reviewDismissed' }] }],
				flags: MessageFlags.IsComponentsV2,
				allowed_mentions: { parse: [] }
			});
		});

		test('GIVEN a log another moderator closed THEN it stays as it is and who clicked is told', async () => {
			await handler.run({ ...interaction, message: { components: [logContainer] } } as never, content('dismiss'));

			expect(update).not.toHaveBeenCalled();
			expect(followup).toHaveBeenCalledWith(statusContaining('events/moderation:reviewAlreadyDismissed'));
		});

		test('GIVEN a member who is no moderator THEN the log stays as it is', async () => {
			vi.mocked(hasCommandPermissionLevel).mockResolvedValue(false);

			await handler.run(interaction as never, content('dismiss'));

			expect(update).not.toHaveBeenCalled();
			expect(followup).toHaveBeenCalledWith(statusContaining('preconditions:moderator'));
		});
	});
});
