import type { GuildChatInputInteraction, TranslationKey } from '#lib/structures/commands/utils';
import { translateKey } from '#lib/structures/commands/utils';
import { resolveOnErrorCodes } from '#common';
import { fetchModerationMember } from '#lib/moderation/common/members';
import { months, seconds } from 'wolfstar-shared';
import { escapeWhoisText, readWhoisPreferences, type WhoisPreferences } from '#lib/structures/whois/profile';
import { Colors } from '#utils/constants';
import { Emojis } from '#utils/emojis';
import { formatGuildTimestamp, getUserBadgesString } from '#utils/functions';
import { renderWhoisUser } from '#lib/structures/whois/render';
import type { WhoisIdentity, WhoisSection } from '#lib/structures/whois/profile';
import { PermissionsBits } from 'wolfstar-shared';
import { getTag } from '#utils/util';
import { time, TimestampStyles, userMention, roleMention } from '@discordjs/builders';
import type { GuildMember, User } from '@wolfstar/plugin-gateway';
import { applyLocalizedBuilder, getSupportedUserLanguageT, type TFunction } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { MessageFlags, PermissionFlagsBits, RESTJSONErrorCodes } from 'discord-api-types/v10';

const KeyPermissions = [
	'BanMembers',
	'KickMembers',
	'ManageChannels',
	'ManageGuildExpressions',
	'ManageGuild',
	'ManageMessages',
	'ManageNicknames',
	'ManageRoles',
	'ManageWebhooks',
	'MentionEveryone'
] as const satisfies readonly (keyof typeof PermissionFlagsBits)[];

const Root = 'commands/tools';

/**
 * `/whois user`, see the `whois` parent command.
 */
@RegisterAsSubcommand('whois', (builder) =>
	applyLocalizedBuilder(builder, `${Root}:whoisSubcommandUser`) //
		.addUserOption((option) => applyLocalizedBuilder(option, `${Root}:whoisOptionsUser`).setRequired(false))
)
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction, options: Command.OptionsOf<'whois user'>) {
		const { timeFormat, ephemeral } = await readWhoisPreferences(interaction.guildId);
		const deferred = await interaction.defer(ephemeral ? { flags: MessageFlags.Ephemeral } : undefined);

		const t = getSupportedUserLanguageT(interaction);
		const { gatewayClient } = this.container;
		const userId = options.user?.user.id ?? interaction.user.id;
		let user = await gatewayClient.users.fetch(userId);
		// Interaction/cache users can omit the global banner. Fetch a full user once for optional profile media.
		let banner: string | null = null;
		try {
			user = await gatewayClient.users.fetch(userId, { force: true });
			banner = user.bannerURL({ size: 1024 }) ?? null;
		} catch {
			this.container.logger.debug(`[Commands] whois user banner unavailable user=${userId}`);
		}
		// Resolved interaction options can cache a member without its user. Recover it before reading member getters.
		const member = await resolveOnErrorCodes(fetchModerationMember(interaction.guildId, userId), RESTJSONErrorCodes.UnknownMember);

		const profile = member
			? await this.member(t, interaction.guildId, user, member, banner, { timeFormat, ephemeral })
			: this.user(t, user, banner, { timeFormat, ephemeral });
		return deferred.update(profile);
	}

	private user(t: TFunction, user: User, banner: string | null, preferences: WhoisPreferences) {
		const createdAt = seconds.fromMilliseconds(user.createdTimestamp);
		const key = (name: string) => `${Root}:whoisUser${name}` as TranslationKey;

		return renderWhoisUser({
			...this.identity(user, banner),
			ephemeral: preferences.ephemeral,
			kind: 'user',
			account: `**${translateKey(t, key('Titles.createdAt'))}**\n${translateKey(t, key('Fields.createdAt'), {
				userCreatedAt: formatGuildTimestamp(createdAt, preferences.timeFormat),
				userCreatedAtOffset: time(createdAt, TimestampStyles.RelativeTime)
			})}`,
			footer: translateKey(t, key('Fields.footer'), { user: { id: user.id } })
		});
	}

	private async member(t: TFunction, guildId: string, user: User, member: GuildMember, banner: string | null, preferences: WhoisPreferences) {
		const createdAt = seconds.fromMilliseconds(user.createdTimestamp);
		const joinedAt = member.joinedTimestamp === null ? null : seconds.fromMilliseconds(member.joinedTimestamp);
		const key = (name: string) => `${Root}:whoisMember${name}` as TranslationKey;

		const fields = {
			memberCreatedAt: formatGuildTimestamp(createdAt, preferences.timeFormat),
			memberCreatedAtOffset: time(createdAt, TimestampStyles.RelativeTime),
			memberJoinedAt: joinedAt === null ? '' : formatGuildTimestamp(joinedAt, preferences.timeFormat),
			memberJoinedAtOffset: joinedAt === null ? '' : time(joinedAt, TimestampStyles.RelativeTime)
		};

		const roles = (await member.roles.fetch()).filter((role) => role.id !== guildId).sort((a, b) => b.position - a.position);
		const identity = this.identity(user, banner, this.getBoostIcon(member.premiumSinceTimestamp));
		return renderWhoisUser({
			...identity,
			ephemeral: preferences.ephemeral,
			kind: 'member',
			title: escapeWhoisText(member.nickname ?? user.displayName ?? user.username),
			accentColor: (await member.displayColor) || Colors.White,
			thumbnail: { url: member.displayAvatarURL({ size: 256 }) ?? identity.thumbnail!.url, description: user.username },
			account: `**${translateKey(t, key('Titles.createdAt'))}**\n${translateKey(t, key('Fields.createdAt'), fields)}`,
			joined: `**${translateKey(t, key('Titles.joined'))}**\n${translateKey(t, key(joinedAt === null ? 'Fields.joinedUnknown' : 'Fields.joinedWithTimestamp'), fields)}`,
			roles: {
				title: translateKey(t, `${Root}:whoisMemberRoles`, { count: roles.length }),
				entries: roles.map((role) => roleMention(role.id)),
				more: (count) => translateKey(t, `${Root}:whoisListMore`, { count })
			},
			permissions: await this.memberKeyPermissions(t, member),
			footer: translateKey(t, key('Fields.footer'), { member: { id: user.id } })
		});
	}

	private identity(user: User, banner: string | null, extras = ''): WhoisIdentity {
		const bot = user.bot ? ` ${Emojis.Bot}` : '';
		const avatar = `[Avatar ${Emojis.Frame}](${user.displayAvatarURL({ size: 4096, extension: 'png' })})`;
		const badges = getUserBadgesString(Number(user.flags.bitField));
		return {
			title: escapeWhoisText(user.displayName ?? user.username),
			subtitle: [`${escapeWhoisText(getTag(user))}${bot} · ${userMention(user.id)}${extras}`, badges, avatar].filter(Boolean).join('\n'),
			thumbnail: { url: user.displayAvatarURL({ size: 256 }), description: user.username },
			hero: banner ? { url: banner, description: user.username } : undefined,
			footer: `ID ${user.id}`
		};
	}

	private async memberKeyPermissions(t: TFunction, member: GuildMember): Promise<WhoisSection | undefined> {
		const name = translateKey(t, `${Root}:whoisMemberPermissions`);
		const bits = BigInt((await member.permissions).bitField);
		if (PermissionsBits.has(bits, PermissionFlagsBits.Administrator)) {
			return { kind: 'text', title: name, text: translateKey(t, `${Root}:whoisMemberPermissionsAll`) };
		}

		const permissions: string[] = [];
		for (const permission of KeyPermissions) {
			if (PermissionsBits.has(bits, PermissionFlagsBits[permission])) permissions.push(translateKey(t, `permissions:${permission}`));
		}

		return permissions.length
			? {
					kind: 'list',
					title: name,
					entries: permissions,
					separator: ', ',
					more: (count) => translateKey(t, `${Root}:whoisListMore`, { count })
				}
			: undefined;
	}

	private getBoostIcon(boostingSince: number | null): string {
		if (boostingSince === null || boostingSince <= 0) return '';
		return ` ${this.getBoostEmoji(Date.now() - boostingSince)}`;
	}

	private getBoostEmoji(duration: number): string {
		if (duration >= months(24)) return Emojis.BoostLevel9;
		if (duration >= months(18)) return Emojis.BoostLevel8;
		if (duration >= months(15)) return Emojis.BoostLevel7;
		if (duration >= months(12)) return Emojis.BoostLevel6;
		if (duration >= months(9)) return Emojis.BoostLevel5;
		if (duration >= months(6)) return Emojis.BoostLevel4;
		if (duration >= months(3)) return Emojis.BoostLevel3;
		if (duration >= months(2)) return Emojis.BoostLevel2;
		return Emojis.BoostLevel1;
	}
}
