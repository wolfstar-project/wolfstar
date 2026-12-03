import type { Translator } from '#lib/structures/commands/utils';
import { getWebsiteUrl } from '#utils/website';
import { chatInputApplicationCommandMention, inlineCode, userMention } from '@discordjs/formatters';
import { container } from '@wolfstar/http-framework';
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
	/** The ID of `/setup` in the server, `null` when it could not be added. */
	readonly setupCommandId: Snowflake | null;
}

/**
 * The direct message that thanks who added the bot to a server: what to do first, `/setup` before the rest, and the
 * links to the dashboard of the server and to the support server.
 */
export function renderSetupWelcome(t: Translator, welcome: SetupWelcome): RESTPostAPIChannelMessageJSONBody {
	const steps = [
		t(`${Root}:welcomeStepSetup`, { command: mentionCommand('setup', welcome.setupCommandId) }),
		t(`${Root}:welcomeStepCommands`, { command: mentionCommand('commands', getGlobalCommandId('commands')) }),
		t(`${Root}:welcomeStepSettings`, { command: mentionCommand('settings server', getGlobalCommandId('settings')) })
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

/**
 * Mentions a command, so a click writes it, or writes it as text when Discord gave it no ID. The mention of a subcommand
 * takes its path as it is written.
 */
function mentionCommand(path: string, id: Snowflake | null): string {
	return id === null ? inlineCode(`/${path}`) : chatInputApplicationCommandMention(path, id);
}

function getGlobalCommandId(name: string): Snowflake | null {
	return container.applicationCommandRegistry?.getLoadedChatInputCommands().get(name)?.getGlobalId() ?? null;
}

function text(content: string): APITextDisplayComponent {
	return { type: ComponentType.TextDisplay, content };
}
