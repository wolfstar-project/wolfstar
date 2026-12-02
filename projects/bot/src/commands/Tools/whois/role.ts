import { renderStatus } from '#utils/status';
import { CommandPermissionLevel, getCommandPermissionDenial } from '#lib/structures/commands/permissions';
import { translateKey, type GuildChatInputInteraction, type TranslationKey } from '#lib/structures/commands/utils';
import { PermissionsBits } from 'wolfstar-shared';
import { escapeWhoisText, readWhoisPreferences } from '#lib/structures/whois/profile';
import { BrandingColors } from '#utils/constants';
import { renderWhoisRole } from '#lib/structures/whois/render';
import { roleMention } from '@discordjs/builders';
import { container, type TransformedArguments } from '@wolfstar/http-framework';
import { applyLocalizedBuilder, getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { Command, RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';
import { PermissionFlagsBits } from 'discord-api-types/v10';

/**
 * The data of a role the command displays, whether it comes from the `role` option or from the roles of the member.
 */
interface RoleData {
	id: string;
	name: string;
	color: number;
	hoist: boolean;
	mentionable: boolean;
	position: number;
	permissions: bigint;
}

/**
 * `/whois role`, see the `whois` parent command. Displays a role, or the highest one of the author. It requires the
 * moderator permission level.
 */
@RegisterAsSubcommand('whois', (builder) =>
	applyLocalizedBuilder(builder, 'commands/tools:whoisSubcommandRole').addRoleOption((option) =>
		applyLocalizedBuilder(option, 'commands/tools:whoisOptionsRole').setRequired(false)
	)
)
export class UserCommand extends Command {
	public override async chatInputRun(interaction: GuildChatInputInteraction, options: Command.OptionsOf<'whois role'>) {
		const denial = await getCommandPermissionDenial(interaction, CommandPermissionLevel.Moderator);
		if (denial !== null) return interaction.reply(renderStatus('error', denial));

		const t = getSupportedUserLanguageT(interaction);
		const role = options.role === undefined ? await this.getHighestRole(interaction) : this.fromApi(options.role);

		const permissions = PermissionsBits.has(role.permissions, PermissionFlagsBits.Administrator)
			? [translateKey(t, 'commands/management:roleInfoAll')]
			: role.permissions > 0n
				? PermissionsBits.toArray(role.permissions).map((name) => `• ${translateKey(t, `permissions:${name}` as TranslationKey)}`)
				: [];

		const description = translateKey(t, 'commands/management:roleInfoData', {
			role: {
				id: role.id,
				name: escapeWhoisText(role.name),
				hexColor: `#${role.color.toString(16).padStart(6, '0')}`,
				rawPosition: role.position
			},
			hoisted: translateKey(t, role.hoist ? 'globals:yes' : 'globals:no'),
			mentionable: translateKey(t, role.mentionable ? 'globals:yes' : 'globals:no')
		});

		return interaction.reply(
			renderWhoisRole({
				title: escapeWhoisText(role.name),
				ephemeral: (await readWhoisPreferences(interaction.guildId)).ephemeral,
				subtitle: roleMention(role.id),
				footer: translateKey(t, 'commands/tools:whoisIdFooter', { id: role.id }),
				accentColor: role.color || BrandingColors.Secondary,
				facts: description,
				permissions: {
					title: translateKey(t, 'commands/management:roleInfoTitles.PERMISSIONS'),
					entries: permissions,
					empty: translateKey(t, 'commands/management:roleInfoNoPermissions'),
					more: (count) => translateKey(t, 'commands/tools:whoisListMore', { count })
				}
			})
		);
	}

	private fromApi(role: TransformedArguments.Role): RoleData {
		return {
			id: role.id,
			name: role.name,
			color: role.color,
			hoist: role.hoist,
			mentionable: role.mentionable,
			position: role.position,
			permissions: BigInt(role.permissions)
		};
	}

	/**
	 * Gets the highest role of the author, `@everyone` if they have no other, which is what `member.roles.highest` is.
	 */
	private async getHighestRole(interaction: GuildChatInputInteraction): Promise<RoleData> {
		const memberRoles = new Set(interaction.member.roles);
		const roles = await container.gatewayClient.roles.fetchAll(interaction.guildId);

		let highest = roles.find((role) => role.id === interaction.guildId)!;
		for (const role of roles) {
			if (memberRoles.has(role.id) && role.position > highest.position) highest = role;
		}

		return {
			id: highest.id,
			name: highest.name,
			color: highest.color,
			hoist: highest.hoist,
			mentionable: highest.mentionable,
			position: highest.position,
			permissions: BigInt(highest.permissions.bitField)
		};
	}
}

export namespace UserCommand {
	export interface Arguments {
		role?: TransformedArguments.Role;
	}
}
