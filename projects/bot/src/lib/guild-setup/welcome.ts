import type { Translator } from '#lib/structures/commands/utils';
import { getWebsiteUrl } from '#utils/website';
import { inlineCode, userMention } from '@discordjs/formatters';
import {
	ButtonStyle,
	ComponentType,
	MessageFlags,
	type APITextDisplayComponent,
	type RESTPostAPIChannelMessageJSONBody,
	type Snowflake
} from 'discord-api-types/v10';
import { escapeMarkdown } from 'wolfstar-shared';

const Root = 'commands/setup';

/** The support server of WolfStar. */
export const SupportServerUrl = 'https://join.wolfstar.rocks';

/** The page of a server on the dashboard of the website the bot pairs with, where its settings are. */
export function getGuildDashboardUrl(guildId: Snowflake): string {
	return `${getWebsiteUrl()}/guilds/${guildId}/manage`;
}

export interface SetupWelcome {
	/** Who is thanked: who added the bot, or the owner. */
	readonly userId: Snowflake;
	readonly guildId: Snowflake;
	readonly guildName: string;
	/** Where the setup starts: the message with its button, or the server when the bot could post it nowhere. */
	readonly setupUrl: string;
}

/**
 * The direct message that thanks who added the bot to a server: what to do first, `/setup` before the rest, and the
 * links to the setup, to the dashboard of the server and to the support server.
 *
 * @remarks The commands are written as code and not mentioned: a direct message cannot open a command that only runs
 * in a server, so Discord shows its mention as plain text. The button to the setup takes its place.
 */
export function renderSetupWelcome(t: Translator, welcome: SetupWelcome): RESTPostAPIChannelMessageJSONBody {
	const steps = [
		t(`${Root}:welcomeStepSetup`, { command: inlineCode('/setup') }),
		t(`${Root}:welcomeStepCommands`, { command: inlineCode('/commands') }),
		t(`${Root}:welcomeStepSettings`, { command: inlineCode('/settings server') })
	];

	return {
		flags: MessageFlags.IsComponentsV2,
		allowed_mentions: { parse: [] },
		components: [
			{
				type: ComponentType.Container,
				components: [
					text(
						`## ${t(`${Root}:welcomeTitle`)}\n${t(`${Root}:welcomeGreeting`, {
							user: userMention(welcome.userId),
							name: escapeMarkdown(welcome.guildName)
						})}`
					),
					{ type: ComponentType.Separator },
					text(`### ${t(`${Root}:welcomeQuickStart`)}\n${steps.map((step) => `- ${step}`).join('\n')}`),
					{
						type: ComponentType.ActionRow,
						components: [
							{ type: ComponentType.Button, style: ButtonStyle.Link, label: t(`${Root}:welcomeOpenSetup`), url: welcome.setupUrl },
							{
								type: ComponentType.Button,
								style: ButtonStyle.Link,
								label: t(`${Root}:welcomeDashboard`),
								url: getGuildDashboardUrl(welcome.guildId)
							},
							{ type: ComponentType.Button, style: ButtonStyle.Link, label: t(`${Root}:welcomeSupport`), url: SupportServerUrl }
						]
					}
				]
			}
		]
	};
}

function text(content: string): APITextDisplayComponent {
	return { type: ComponentType.TextDisplay, content };
}
