import { renderStatus, type StatusMessage } from '#utils/status';
import { redactRequestUrl } from '#utils/errorWebhook';
import { cutText } from '@sapphire/utilities';
import { ComponentType } from 'discord-api-types/v10';

/**
 * The commands that only read. Running one again after an unexpected error cannot repeat a side effect, so its recovery
 * text tells to try again. Any other command may have taken effect before it failed, so its text says to check first.
 */
export const ReadOnlyCommands: ReadonlySet<string> = new Set(['whois']);

export interface UnexpectedErrorText {
	title: string;
	body: string;
	recovery: string;
	reportLabel: string;
	report?: string;
	detailsLabel: string;
	details?: string;
}

/** A short diagnostic for a private owner reply. Full stacks stay in the reporting pipeline. */
export function formatUnexpectedErrorDetails(error: unknown): string {
	const text = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : 'Unknown error';
	return cutText(
		text
			.replace(/https?:\/\/[^\s]+/gi, (url) => redactRequestUrl(url).replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/gi, '$1<redacted>@'))
			.replace(/\b(authorization\s*:\s*(?:bearer\s+|bot\s+)?|(?:token|password|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, '$1<redacted>')
			.replaceAll('`', '῾'),
		800
	);
}

/** Separate human recovery text, report reference and optional private diagnostics. */
export function renderUnexpectedError(text: UnexpectedErrorText): StatusMessage {
	const message = renderStatus('error', `**${cutText(text.title, 200)}**`);
	const components = message.components[0].components;
	components.push({ type: ComponentType.TextDisplay, content: `${cutText(text.body, 600)}\n${cutText(text.recovery, 800)}` });
	if (text.details)
		components.push({
			type: ComponentType.TextDisplay,
			content: `**${cutText(text.detailsLabel, 200)}**\n\`\`\`\n${cutText(text.details.replaceAll('`', '῾'), 800)}\n\`\`\``
		});
	if (text.report)
		components.push({
			type: ComponentType.TextDisplay,
			content: `-# ${cutText(text.reportLabel, 200)}: \`${cutText(text.report.replaceAll('`', ''), 100)}\``
		});
	return message;
}
