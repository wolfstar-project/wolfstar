import { readAntiNukeTrust } from '#lib/moderation/antinuke/access';
import { refreshAntiNukeIncidentMessage } from '#lib/moderation/antinuke/incidents';
import { giveAntiNukeRolesBack } from '#lib/moderation/antinuke/punish';
import { decodeAntiNukeIncidentAction } from '#lib/moderation/antinuke/render';
import { createTranslator } from '#lib/structures/commands/utils';
import { renderStatus } from '#utils/status';
import { roleMention, userMention } from '@discordjs/formatters';
import { DiscordAPIError } from '@discordjs/rest';
import { InteractionHandler } from '@wolfstar/http-framework';
import { decodeCustomIdContent, getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags } from 'discord-api-types/v10';
import { fetchAntiNukeIncident, reopenAntiNukeIncident, resolveAntiNukeIncident } from 'wolfstar-database';

const Root = 'events/anti-nuke';

/**
 * Handles the buttons of an incident of the Anti-Nuke (`antinuke.<guildId>.<verb>:<incidentId>`): `giveBack` gives the
 * member the roles the incident took, `dismiss` closes it. Only a trusted user (the owner and the immune users) may,
 * since giving the roles back to who nuked the server is what an attacker with a moderator account would do. An
 * incident is closed once, whoever clicks first; the roles that cannot be given back open it again.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const decoded = decodeCustomIdContent(content);
		const guildId = interaction.guildId ?? null;
		const action = decoded === null ? null : decodeAntiNukeIncidentAction(decoded.action);
		if (decoded === null || action === null || guildId === null || decoded.sessionId !== guildId) {
			return interaction.reply(renderStatus('error', getDefaultExpiredReply()));
		}

		// Deferred first: who is trusted is read from the database, which may take longer than an interaction waits.
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const userId = interaction.user.id;
		if (!(await readAntiNukeTrust(guildId, userId))) {
			return deferred.update(renderStatus('error', t('commands/anti-nuke:deniedNotTrusted')));
		}

		const { prisma, gatewayClient } = this.container;
		const [incident, guild] = await Promise.all([
			fetchAntiNukeIncident(prisma.orm, guildId, action.incidentId),
			gatewayClient.guilds.resolve(guildId)
		]);
		if (incident === null || guild === null) return deferred.update(renderStatus('error', t(`${Root}:unknownIncident`)));

		if (action.verb === 'dismiss') {
			if (!(await resolveAntiNukeIncident(prisma, incident.id, 'Dismissed', userId))) {
				return deferred.update(renderStatus('warning', t(`${Root}:alreadyResolved`)));
			}

			this.container.logger.debug(`[AntiNuke] ${guildId}: ${userId} dismissed incident ${incident.id}`);
			await refreshAntiNukeIncidentMessage(guild, incident.id);
			return deferred.update(renderStatus('success', t(`${Root}:dismissed`)));
		}

		// Closed first, so two clicks do not give the roles twice:
		if (!(await resolveAntiNukeIncident(prisma, incident.id, 'RolesReturned', userId))) {
			return deferred.update(renderStatus('warning', t(`${Root}:alreadyResolved`)));
		}

		const user = userMention(incident.executorId);
		try {
			const reason = t(`${Root}:rolesBackReason`, { user: interaction.user.username, id: incident.id });
			const result = await giveAntiNukeRolesBack(guild, incident.executorId, incident.takenRoles, reason);
			if (result === null) {
				await reopenAntiNukeIncident(prisma, incident.id, 'RolesReturned');
				return deferred.update(renderStatus('warning', t(`${Root}:givenBackGone`, { user })));
			}

			const { given, blocked } = result;
			if (blocked.length > 0) {
				// The roles above the bot are given back once it is moved, with another click:
				await reopenAntiNukeIncident(prisma, incident.id, 'RolesReturned');
				this.container.logger.debug(
					`[AntiNuke] ${guildId}: ${blocked.length} roles of incident ${incident.id} are above the bot, the incident stays open`
				);
				return deferred.update(
					renderStatus('warning', t(`${Root}:givenBackBlocked`, { user, count: given.length, roles: blocked.map(roleMention).join(', ') }))
				);
			}

			this.container.logger.debug(
				`[AntiNuke] ${guildId}: ${userId} gave ${given.length} roles back to ${incident.executorId}, incident ${incident.id}`
			);
			await refreshAntiNukeIncidentMessage(guild, incident.id);
			return deferred.update(
				given.length === 0
					? renderStatus('warning', t(`${Root}:givenBackNone`, { user }))
					: renderStatus('success', t(`${Root}:givenBack`, { user, count: given.length }))
			);
		} catch (error) {
			await reopenAntiNukeIncident(prisma, incident.id, 'RolesReturned');
			const reason = error instanceof DiscordAPIError ? t(`${Root}:errorRefused`, { error: error.message }) : t(`${Root}:errorFailed`);
			if (!(error instanceof DiscordAPIError))
				this.container.logger.error(`[AntiNuke] Could not give the roles of incident ${incident.id} back:`, error);
			return deferred.update(renderStatus('error', t(`${Root}:givenBackFailed`, { reason })));
		}
	}
}
