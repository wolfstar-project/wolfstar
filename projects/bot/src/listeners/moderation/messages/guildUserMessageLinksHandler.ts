import { ModerationMessageListener } from '#lib/moderation';
import type { GuildMessage } from '#lib/types';
import { urlRegex } from 'wolfstar-shared';
import { Colors } from '#utils/constants';
import { deleteMessage } from '#utils/functions';
import { getFullEmbedAuthor } from '#utils/util';
import { EmbedBuilder } from '@discordjs/builders';
import { cutText } from '@sapphire/utilities';
import { ApplyOptions } from '@wolfstar/decorators';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import type { AutoModerationRule } from 'wolfstar-database';

@ApplyOptions<ModerationMessageListener.Options<'Links'>>({
	emitter: 'client',
	type: 'Links',
	reasonLanguageKey: 'events/moderation:links',
	reasonLanguageKeyWithMaximum: 'events/moderation:linksWithMaximum'
})
export class UserModerationMessageListener extends ModerationMessageListener<1, 'Links'> {
	private readonly kRegExp = urlRegex({ requireProtocol: true, tlds: true });
	private readonly kAllowedDomains = /^(?:\w+\.)?(?:discordapp.com|discord.gg|discord.com)$/i;

	protected preProcess(message: GuildMessage, rule: AutoModerationRule<'Links'>): 1 | null {
		if (message.content.length === 0) return null;

		let match: RegExpExecArray | null = null;

		// The expression is shared and keeps where it stopped, a message that returned early left it mid-way:
		this.kRegExp.lastIndex = 0;
		const { allowed } = rule.options;
		while ((match = this.kRegExp.exec(message.content)) !== null) {
			const { hostname } = match.groups!;
			if (this.kAllowedDomains.test(hostname)) continue;
			if (allowed.includes(hostname)) continue;
			return 1;
		}

		return null;
	}

	protected onDelete(message: GuildMessage) {
		return deleteMessage(message);
	}

	protected onAlert(message: GuildMessage, t: TFunction<AnyNamespace>) {
		return this.sendAlert(message, t, 'events/moderation:nolink');
	}

	protected async onLogMessage(message: GuildMessage, t: TFunction<AnyNamespace>) {
		// The log says what was sent, so the moderators see the link without going to the channel, where it may be gone:
		return new EmbedBuilder()
			.setDescription(cutText(message.content, 4000))
			.setColor(Colors.Red)
			.setAuthor(getFullEmbedAuthor(message.author, message.url))
			.setFooter({ text: `#${await this.fetchChannelName(message)} | ${t('events/moderation:link')}` })
			.setTimestamp();
	}
}
