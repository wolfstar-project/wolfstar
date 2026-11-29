import { container, makeInteraction, type ClientEventCommandContext } from '@wolfstar/http-framework';
import type { UserError } from '@wolfstar/http-framework';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { renderStatus } from '#utils/status';
import { OWNERS } from '#root/config';
import { translateKey } from '#lib/structures/commands/utils';
import { formatUnexpectedErrorDetails, ReadOnlyCommands, renderUnexpectedError } from '#utils/unexpectedError';
import { ApplicationCommandOptionType, ApplicationCommandType } from 'discord-api-types/v10';
import { flattenError, getUnexpectedErrorReport, resolveError } from './_shared.js';

/**
 * Replies to the user with the reason their command failed, in an ephemeral status message.
 *
 * @remarks
 *
 * The framework ends the HTTP response with a 500 right after it emits `commandError`, so the reply has to be written
 * before this function first awaits: nothing asynchronous may run before `interaction.reply()`.
 *
 * A response that ended was either replied or deferred, which the framework does not tell apart. A follow-up covers
 * both: the first follow-up of a deferred interaction edits its "thinking" message.
 *
 * @param resolved - What {@linkcode flattenError} made of the error, when the caller already asked it.
 */
export async function handleCommandError(
	error: unknown,
	context: ClientEventCommandContext,
	resolved: UserError | string | null = flattenError(context.command, error)
) {
	const interaction = makeInteraction(context.response, context.interaction);
	const t = getSupportedUserLanguageT(interaction);
	const unexpected = resolved === null;
	const owner = unexpected && OWNERS.includes(interaction.user.id);
	const { data } = context.interaction;
	const path = [data.name];
	if (data.type === ApplicationCommandType.ChatInput) {
		for (const option of data.options ?? []) {
			if (option.type === ApplicationCommandOptionType.Subcommand) path.push(option.name);
			else if (option.type === ApplicationCommandOptionType.SubcommandGroup) {
				path.push(option.name, ...option.options.map((subcommand) => subcommand.name));
			}
		}
	}
	const text = {
		title: translateKey(t, 'events/errors:unexpectedTitle'),
		body: translateKey(t, 'events/errors:unexpectedBody', { command: `/${path.join(' ')}` }),
		recovery: translateKey(t, ReadOnlyCommands.has(path[0]) ? 'events/errors:unexpectedRetryReadOnly' : 'events/errors:unexpectedRetry'),
		reportLabel: translateKey(t, 'events/errors:unexpectedReport'),
		detailsLabel: translateKey(t, 'events/errors:unexpectedDetails'),
		report: unexpected ? getUnexpectedErrorReport(context.command, error) : undefined
	};
	const details = owner ? formatUnexpectedErrorDetails(error) : undefined;
	const payload = unexpected
		? renderUnexpectedError({ ...text, details: interaction.replied ? undefined : details })
		: renderStatus('error', resolveError(t, resolved));

	try {
		if (interaction.replied) {
			// The first follow-up may inherit a public defer. Never include owner diagnostics there.
			await interaction.followup(payload);
			if (owner) await interaction.followup(renderUnexpectedError({ ...text, details }));
		} else await interaction.reply(payload);
	} catch {
		// No error object here: transport errors can contain a still-valid interaction token.
		container.logger.warn('[Commands] Could not deliver the command error response');
	}
}
