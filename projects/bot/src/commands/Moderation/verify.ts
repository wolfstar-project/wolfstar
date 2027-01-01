import { renderStatus } from '#utils/status';
import { letInVerificationMember } from '#lib/verification/admit';
import { VerificationPanelRoot } from '#lib/verification/rules';
import { translateKey, type GuildChatInputInteraction } from '#lib/structures/commands/utils';
import { userMention } from '@discordjs/formatters';
import { ApplyOptions } from '@wolfstar/decorators';
import { Command, RegisterCommand } from '@wolfstar/http-framework';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { ApplicationIntegrationType, InteractionContextType, MessageFlags, PermissionFlagsBits } from 'discord-api-types/v10';

const Root = VerificationPanelRoot;

/**
 * `/verify`, lets a member in past the verification by hand: they get the roles of the stages they had left, the
 * verified role for the pending one, and their row is verified in the name of the moderator. It works for a member who
 * never waited too. See `lib/verification`.
 */
@ApplyOptions<Command.Options>({ preconditions: ['moderator'] })
@RegisterCommand((builder) =>
	applyLocalizedBuilder(builder, `${Root}:verify`)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
		.setContexts(InteractionContextType.Guild)
		.setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
		.addUserOption((option) => applyLocalizedBuilder(option, 'commands/shared:optionsUser').setRequired(true))
)
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction, options: Command.OptionsOf<'verify'>) {
		const t = getSupportedUserLanguageT(interaction);
		const user = userMention(options.user.user.id);
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		const result = await letInVerificationMember(interaction.guildId, options.user.user.id, interaction.user.id);
		if (!result.ok) {
			return deferred.update(renderStatus('error', translateKey(t, `${Root}:verifyFailed`, { user, error: result.error.detail })));
		}
		if (!result.value.changed) {
			return deferred.update(renderStatus('info', translateKey(t, `${Root}:verifyNothing`, { user })));
		}
		return deferred.update(renderStatus('success', translateKey(t, `${Root}:verifyDone`, { user })));
	}
}
