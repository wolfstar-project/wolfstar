import { translateKey, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { seconds } from 'wolfstar-shared';
import { escapeWhoisText, readWhoisPreferences } from '#lib/structures/whois/profile';
import { formatGuildTimestamp } from '#utils/functions';
import { getColor, getTag } from '#utils/util';
import { renderWhoisServer } from '#lib/structures/whois/render';
import type { WhoisMedia } from '#lib/structures/whois/profile';
import { roleMention } from '@discordjs/builders';
import { container } from '@wolfstar/http-framework';
import type { Guild, Role } from '@wolfstar/plugin-gateway';
import { applyLocalizedBuilder, getSupportedUserLanguageT, type TFunction } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { ChannelType, MessageFlags } from 'discord-api-types/v10';

const ImageOptions = { size: 4096, extension: 'png' } as const;

/**
 * `/whois server`, see the `whois` parent command. Displays the server as one static profile: its banner, icon, owner,
 * channels, members and roles, with the splash images in a gallery at the bottom. It has no controls, so nothing in it
 * expires or needs a handler.
 */
@RegisterAsSubcommand('whois', (builder) => applyLocalizedBuilder(builder, 'commands/tools:whoisSubcommandServer'))
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction) {
		const { timeFormat, ephemeral } = await readWhoisPreferences(interaction.guildId);
		const deferred = await interaction.defer(ephemeral ? { flags: MessageFlags.Ephemeral } : undefined);

		const t = getSupportedUserLanguageT(interaction);
		const { gatewayClient } = container;
		const guild = await gatewayClient.guilds.fetch(interaction.guildId);
		const member = await gatewayClient.members.fetch(interaction.guildId, interaction.user.id);
		const accentColor = await getColor({ member });
		const roles = await this.getRoles(guild);

		const icon = guild.icon ? guild.iconURL(ImageOptions) : null;
		const banner = guild.banner ? guild.bannerURL(ImageOptions) : null;
		const media: WhoisMedia[] = [];
		if (guild.splash) media.push({ url: guild.splashURL(ImageOptions)!, description: translateKey(t, 'commands/management:guildInfoSplash') });
		if (guild.discoverySplash) {
			media.push({
				url: guild.discoverySplashURL(ImageOptions)!,
				description: translateKey(t, 'commands/management:guildInfoDiscoverySplash')
			});
		}

		return deferred.update(
			renderWhoisServer({
				title: escapeWhoisText(guild.name),
				ephemeral,
				accentColor,
				hero: banner === null ? undefined : { url: banner, description: translateKey(t, 'commands/management:guildInfoBanner') },
				thumbnail: icon === null ? undefined : { url: icon, description: translateKey(t, 'commands/management:guildInfoIcon') },
				media,
				facts: [
					await this.getMembers(t, guild),
					await this.getChannels(t, guild),
					translateKey(t, 'commands/tools:whoisServerOther', {
						createdAt: formatGuildTimestamp(seconds.fromMilliseconds(guild.createdTimestamp), timeFormat),
						verificationLevel: guild.verificationLevel
					})
				],
				// `@everyone` is not part of the roles, and neither of the count in the title:
				roles: {
					title: translateKey(t, 'commands/tools:whoisMemberRoles', { count: roles.length }),
					entries: roles.map((role) => roleMention(role.id)),
					more: (count) => translateKey(t, 'commands/tools:whoisListMore', { count })
				},
				footer: [
					translateKey(t, 'commands/tools:whoisIdFooter', { id: guild.id }),
					...(icon === null ? [] : [`[${translateKey(t, 'commands/management:guildInfoIcon')}](${icon})`])
				].join(' · ')
			})
		);
	}

	/**
	 * Gets the roles of the guild, the highest first and without `@everyone`.
	 */
	private async getRoles(guild: Guild): Promise<Role[]> {
		const roles = await container.gatewayClient.roles.fetchAll(guild.id);
		return roles.filter((role) => role.id !== guild.id).sort((x, y) => y.position - x.position);
	}

	private async getMembers(t: TFunction, guild: Guild): Promise<string> {
		const owner = await container.gatewayClient.users.fetch(guild.ownerId);
		const count = guild.memberCount ?? guild.approximateMemberCount ?? null;
		const owned = { ownerId: owner.id, ownerTag: escapeWhoisText(getTag(owner)) };

		// An unavailable count is not zero members:
		if (count === null) return translateKey(t, 'commands/tools:whoisServerMembersUnknown', owned);
		return translateKey(t, 'commands/management:guildInfoMembers', { memberCount: count, ...owned });
	}

	private async getChannels(t: TFunction, guild: Guild): Promise<string> {
		let text = 0;
		let voice = 0;
		let categories = 0;
		for (const channel of await guild.channels.fetch()) {
			switch (channel.type) {
				case ChannelType.GuildText:
				case ChannelType.GuildAnnouncement:
					text++;
					break;
				case ChannelType.GuildVoice:
				case ChannelType.GuildStageVoice:
					voice++;
					break;
				case ChannelType.GuildCategory:
					categories++;
					break;
				default:
					break;
			}
		}

		return translateKey(t, 'commands/management:guildInfoChannels', {
			text,
			voice,
			categories,
			afkChannelText: guild.afkChannelId
				? translateKey(t, 'commands/management:guildInfoChannelsAfkChannelText', {
						afkChannel: guild.afkChannelId,
						afkTime: guild.afkTimeout / 60
					})
				: `**${translateKey(t, 'globals:none')}**`
		});
	}
}
