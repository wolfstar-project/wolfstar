import { renderStatus } from '#utils/status';
import { translateKey, type GuildChatInputInteraction, type TranslationKey } from '#lib/structures/commands/utils';
import { resolveOnErrorCodes } from '#common';
import { seconds } from 'wolfstar-shared';
import { escapeWhoisText, readWhoisPreferences, type WhoisPreferences } from '#lib/structures/whois/profile';
import { renderWhoisEmoji } from '#lib/structures/whois/render';
import { formatGuildTimestamp } from '#utils/functions';
import { getCustomEmojiUrl, getEncodedTwemoji, getTwemojiUrl, parseEmoji } from '#utils/functions/emojis';
import { formatEmoji, inlineCode, roleMention, time, TimestampStyles, userMention } from '@discordjs/builders';
import { DiscordSnowflake } from '@sapphire/snowflake';
import { container } from '@wolfstar/http-framework';
import type { GuildEmoji } from '@wolfstar/plugin-gateway';
import { applyLocalizedBuilder, getSupportedUserLanguageT, type TFunction } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { RESTJSONErrorCodes } from 'discord-api-types/v10';

const Root = 'commands/tools';

/**
 * `/whois emoji`, see the `whois` parent command. Displays an emoji: a custom one, whose name and image are shown and,
 * when it belongs to this server, who added it and the roles that can use it, or a unicode one, with its code points
 * and its image.
 */
@RegisterAsSubcommand('whois', (builder) =>
	applyLocalizedBuilder(builder, `${Root}:whoisSubcommandEmoji`) //
		.addStringOption((option) => applyLocalizedBuilder(option, `${Root}:whoisOptionsEmoji`).setRequired(true).setMaxLength(64))
)
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction, options: Command.OptionsOf<'whois emoji'>) {
		const t = getSupportedUserLanguageT(interaction);
		const fail = (key: TranslationKey) => interaction.reply(renderStatus('error', translateKey(t, key)));

		const parsed = parseEmoji(options.emoji);
		if (parsed === null) return fail(`${Root}:whoisEmojiInvalid`);

		const preferences = await readWhoisPreferences(interaction.guildId);
		const profile =
			parsed.kind === 'unicode'
				? this.getUnicode(t, parsed.emoji, preferences)
				: await this.getCustom(t, interaction.guildId, parsed, preferences);
		if (profile === null) return fail(`${Root}:whoisEmojiUnknown`);

		return interaction.reply(profile);
	}

	private getUnicode(t: TFunction, emoji: string, preferences: WhoisPreferences) {
		const url = getTwemojiUrl(getEncodedTwemoji(emoji));
		const codePoints = [...emoji].map((point) => `U+${point.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
		return renderWhoisEmoji({
			ephemeral: preferences.ephemeral,
			kind: 'unicode',
			title: emoji,
			subtitle: translateKey(t, `${Root}:whoisEmojiUnicode`),
			hero: { url, description: emoji },
			codePoints: translateKey(t, `${Root}:whoisEmojiCodePoints`, { value: inlineCode(codePoints.join(' ')) }),
			footer: translateKey(t, `${Root}:whoisEmojiImage`, { url })
		});
	}

	private async getCustom(
		t: TFunction,
		guildId: string,
		parsed: { id: string; name: string | null; animated: boolean | null },
		preferences: WhoisPreferences
	) {
		// What Discord says of an emoji of this server wins over what the user wrote, the name may have changed since:
		const guild = await container.gatewayClient.guilds.fetch(guildId);
		const own = await resolveOnErrorCodes(guild.emojis.fetch(parsed.id), RESTJSONErrorCodes.UnknownEmoji);
		const name = own?.name ?? parsed.name;
		const animated = own?.animated ?? parsed.animated;
		// Discord gives no name nor kind for an emoji of another server, and nothing at all for an ID that is not one:
		if (name === null || animated === null) return null;
		// A name of another server is what the invoker wrote, and it goes into an inline code span of a public message. A
		// custom emoji name has word characters only, so anything else is not one, and a backtick cannot close the span:
		if (own === null && !/^\w{2,32}$/.test(name)) return null;

		const created = seconds.fromMilliseconds(Number(DiscordSnowflake.timestampFrom(parsed.id)));
		const url = getCustomEmojiUrl(parsed.id, animated);
		const lines = [
			translateKey(t, `${Root}:whoisEmojiCustom`, {
				kind: translateKey(t, `${Root}:${animated ? 'whoisEmojiKindAnimated' : 'whoisEmojiKindStatic'}`)
			}),
			translateKey(t, `${Root}:whoisEmojiId`, { id: parsed.id }),
			translateKey(t, `${Root}:whoisEmojiCreated`, {
				date: formatGuildTimestamp(created, preferences.timeFormat),
				relative: time(created, TimestampStyles.RelativeTime)
			}),
			translateKey(t, `${Root}:whoisEmojiMention`, { value: inlineCode(formatEmoji({ id: parsed.id, name, animated })) }),
			translateKey(t, `${Root}:whoisEmojiImage`, { url })
		];

		if (own !== null) lines.push(...this.getOwnLines(t, own));
		return renderWhoisEmoji({
			ephemeral: preferences.ephemeral,
			kind: 'custom',
			title: escapeWhoisText(`:${name}:`),
			hero: { url, description: name },
			facts: lines,
			footer: translateKey(t, `${Root}:whoisIdFooter`, { id: parsed.id }),
			roles: own?.roleIds.length
				? {
						title: translateKey(t, 'commands/tools:whoisMemberRoles', { count: own.roleIds.length }),
						entries: own.roleIds.map((id) => roleMention(id)),
						more: (count) => translateKey(t, 'commands/tools:whoisListMore', { count })
					}
				: undefined
		});
	}

	/**
	 * What is only known of the emoji of this server: who added it, which roles can use it, and whether it can be used.
	 */
	private getOwnLines(t: TFunction, emoji: GuildEmoji) {
		const lines = [translateKey(t, `${Root}:whoisEmojiServer`)];
		if (emoji.author) lines.push(translateKey(t, `${Root}:whoisEmojiAddedBy`, { user: userMention(emoji.author.id) }));
		if (emoji.managed) lines.push(translateKey(t, `${Root}:whoisEmojiManaged`));
		if (!emoji.available) lines.push(translateKey(t, `${Root}:whoisEmojiUnavailable`));
		return lines;
	}
}
