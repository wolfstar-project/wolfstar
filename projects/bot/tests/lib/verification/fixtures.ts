import type { GuildVerificationConfig } from '#lib/verification/store';
import type { Guild, GuildMember } from '@wolfstar/plugin-gateway';
import type { VerificationFlag, VerificationMember, VerificationRule, VerificationSettings, VerificationStage } from 'wolfstar-database';

export const guildId = '254360814063058944';
export const userId = '268792781713965056';
export const moderatorId = '266624760782258186';
export const pendingRole = '300';
export const verifiedRole = '400';
export const logChannel = '900';
export const minute = 60_000;
export const guild: Guild = { id: guildId, name: 'Server', available: true } as never;

/**
 * A rule that matches nobody and does nothing, for a test to set what it looks at.
 */
export function createRule(overrides: Partial<VerificationRule> = {}): VerificationRule {
	return {
		id: '1',
		guildId,
		name: 'New accounts',
		enabled: true,
		accountAgeMax: null,
		defaultAvatar: false,
		generatedName: false,
		nameContains: null,
		unverifiedBot: false,
		verify: false,
		roleId: null,
		directMessage: false,
		alertChannelId: null,
		hardAction: null,
		createdAt: 0,
		...overrides
	};
}

/**
 * A `Button` stage for everybody with ten minutes and no failure action, whose position follows its ID.
 */
export function createStage(id: string, overrides: Partial<VerificationStage> = {}): VerificationStage {
	return {
		id,
		guildId,
		position: Number(id),
		name: `Stage ${id}`,
		enabled: true,
		audience: 'Everyone',
		trigger: 'Join',
		challenge: 'Button',
		question: null,
		answers: [],
		maxAttempts: 3,
		timeLimit: 600,
		roleId: null,
		failureAction: 'None',
		failureTimeout: null,
		createdAt: 0,
		...overrides
	};
}

export const flag: VerificationFlag = {
	ruleId: '1',
	ruleName: 'New accounts',
	accountCreatedAt: 0,
	defaultAvatar: true,
	generatedName: false
};

/**
 * The row of a member no rule flagged, who waits on the stage `1` since a minute ago.
 */
export function createRow(overrides: Partial<VerificationMember> = {}): VerificationMember {
	const startedAt = Date.now() - minute;
	return {
		id: '1',
		guildId,
		userId,
		status: 'Waiting',
		resolution: null,
		stageId: '1',
		stageName: 'Stage 1',
		attempts: 0,
		stageStartedAt: startedAt,
		expiresAt: startedAt + 10 * minute,
		passedStages: [],
		flag: null,
		trust: null,
		linkedAccounts: 0,
		moderatorId: null,
		caseId: null,
		createdAt: startedAt,
		resolvedAt: null,
		...overrides
	};
}

export const settings: VerificationSettings = {
	verificationEnabled: true,
	verificationLogChannel: logChannel,
	verificationPendingRole: pendingRole,
	verificationVerifiedRole: verifiedRole,
	verificationAllowedRoles: [],
	verificationAllowedUsers: [],
	verificationDirectMessage: true,
	verificationDirectMessageContent: null,
	verificationMinimumTrust: 1,
	verificationCaptcha: false,
	verificationConnections: false,
	verificationSharedBans: false
};

export function createConfig(
	stages: ReadonlyArray<VerificationStage>,
	overrides: Partial<VerificationSettings> = {},
	rules: ReadonlyArray<VerificationRule> = []
): GuildVerificationConfig {
	return { settings: { ...settings, ...overrides }, rules, stages, message: { channelId: '700', messageId: '701', revision: 1 } };
}

/**
 * What Discord has of a member: `joinedAt` is when they joined, `refuse` the roles it refuses to give or to take.
 */
export interface MemberState {
	roleIds: Array<string>;
	joinedAt: number | null;
	completedOnboarding: boolean;
	bot: boolean;
	refuse: { add?: string; remove?: string };
	refusal: () => Error;
}

/**
 * A member as the API returns them: a snapshot of `state`, whose roles are the ones the calls change.
 */
export function createMember(state: MemberState): GuildMember {
	const user = {
		id: userId,
		username: 'raider',
		globalName: null,
		avatar: null,
		bot: state.bot,
		flags: { bitField: 0 },
		toJSON: () => ({ id: userId, username: 'raider', discriminator: '0', avatar: null, global_name: null })
	};
	return {
		id: userId,
		guildId,
		user,
		joinedTimestamp: state.joinedAt,
		flags: { has: () => state.completedOnboarding },
		fetchUser: async () => user,
		fetchGuild: async () => guild,
		roles: {
			ids: [...state.roleIds],
			add: vi.fn(async (roleId: string) => {
				if (state.refuse.add === roleId) {
					throw state.refusal();
				}
				if (!state.roleIds.includes(roleId)) {
					state.roleIds.push(roleId);
				}
			}),
			remove: vi.fn(async (roleId: string) => {
				if (state.refuse.remove === roleId) {
					throw state.refusal();
				}
				state.roleIds = state.roleIds.filter((id) => id !== roleId);
			})
		}
	} as never;
}
