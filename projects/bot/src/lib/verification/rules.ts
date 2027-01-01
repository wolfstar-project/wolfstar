import { hasVerificationConditions } from '#lib/verification/conditions';
import type { Translator } from '#lib/structures/commands/utils';
import { getWebsiteUrl } from '#utils/website';
import { channelMention, inlineCode, roleMention } from '@discordjs/formatters';
import type { VerificationRule } from 'wolfstar-database';

/**
 * The namespace of the texts of the panel.
 */
export const VerificationPanelRoot = 'commands/verification';
const Root = VerificationPanelRoot;

/**
 * The page of the dashboard of a guild, where the rules of its verification are edited.
 */
export function getVerificationDashboardUrl(guildId: string) {
	return `${getWebsiteUrl()}/guilds/${guildId}/manage`;
}

/**
 * Writes a number of seconds in the largest unit it is a whole number of: `86400` is `1d`.
 */
export function formatVerificationSeconds(seconds: number): string {
	const units = [
		['d', 86_400],
		['h', 3600],
		['m', 60]
	] as const;
	for (const [unit, size] of units) {
		if (seconds >= size && seconds % size === 0) {
			return `${seconds / size}${unit}`;
		}
	}
	return `${seconds}s`;
}

/**
 * Describes a rule in one line: its conditions, then its actions.
 */
export function formatVerificationRule(t: Translator, rule: VerificationRule): string {
	const conditions: Array<string> = [];
	if (rule.accountAgeMax !== null) {
		conditions.push(t(`${Root}:conditionAccountAge`, { duration: formatVerificationSeconds(rule.accountAgeMax) }));
	}
	if (rule.defaultAvatar) {
		conditions.push(t(`${Root}:conditionDefaultAvatar`));
	}
	if (rule.generatedName) {
		conditions.push(t(`${Root}:conditionGeneratedName`));
	}
	if (rule.nameContains !== null) {
		conditions.push(t(`${Root}:conditionNameContains`, { text: inlineCode(rule.nameContains) }));
	}
	if (rule.unverifiedBot) {
		conditions.push(t(`${Root}:conditionUnverifiedBot`));
	}

	const actions: Array<string> = [];
	if (rule.verify) {
		actions.push(t(`${Root}:actionVerify`));
	}
	if (rule.roleId !== null) {
		actions.push(t(`${Root}:actionRole`, { role: roleMention(rule.roleId) }));
	}
	if (rule.directMessage) {
		actions.push(t(`${Root}:actionDirectMessage`));
	}
	if (rule.alertChannelId !== null) {
		actions.push(t(`${Root}:actionAlert`, { channel: channelMention(rule.alertChannelId) }));
	}
	if (rule.hardAction === 'Kick') {
		actions.push(t(`${Root}:actionKick`));
	}
	if (rule.hardAction === 'Ban') {
		actions.push(t(`${Root}:actionBan`));
	}

	return t(`${Root}:rule`, {
		status: rule.enabled ? '•' : t(`${Root}:stageDisabled`),
		name: rule.name,
		conditions: hasVerificationConditions(rule) ? conditions.join(', ') : t(`${Root}:conditionNone`),
		actions: actions.length === 0 ? t(`${Root}:actionNone`) : actions.join(', ')
	});
}
