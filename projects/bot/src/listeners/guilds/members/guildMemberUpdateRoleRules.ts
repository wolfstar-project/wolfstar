import { getRoleRuleChanges, readRoleRules } from '#lib/roles/rules';
import { fetchGuildT } from '#lib/moderation/common/util';
import { getLogPrefix } from '#utils/functions';
import { readSettings } from '#lib/database';
import { toErrorCodeResult } from '#common';
import { hasUnresolvedAntiNukeIncident } from '#lib/moderation/antinuke/incidents';
import { EventGatewayListener, RegisterAsDispatchListener } from '@wolfstar/plugin-gateway';
import type { GuildMember } from '@wolfstar/plugin-gateway';
import { PermissionFlagsBits, RESTJSONErrorCodes } from 'discord-api-types/v10';

/**
 * Keeps the roles of the role rules (`/role-rules`) in sync with the other roles of a member: a rule's role is given
 * when the member meets it and taken when they no longer do, in one edit of the member. Nothing is done while the
 * server has the roles module (`modules.roles`) turned off.
 *
 * @remarks
 *
 * The edit is itself a change of the roles, which comes back here and finds nothing to do, since the rules never read
 * a role another rule gives (`checkRoleRule`). A role the bot cannot manage (above its own, or managed by an
 * integration) is left as it is.
 */
@RegisterAsDispatchListener('guildMemberUpdate')
export class UserListener extends EventGatewayListener<'guildMemberUpdate'> {
	public async run(previous: GuildMember | null, next: GuildMember) {
		// Only a change of the roles can change what the rules say, the other updates of a member cost nothing:
		if (previous !== null && !previous.partial && sameRoles(previous.roleIds, next.roleIds)) return;

		// The role rules are of the roles module:
		const settings = await readSettings(next.guildId);
		if (!settings.modulesRoles) return;

		const rules = await readRoleRules(next.guildId);
		if (rules.length === 0) return;

		const roleIds = new Set(next.roleIds);
		const user = next.user ?? (await next.fetchUser());
		const allowAdds = !(await hasUnresolvedAntiNukeIncident(next.guildId, user.id));
		const { add, remove } = getRoleRuleChanges(rules, roleIds, allowAdds);
		this.container.logger.debug(`[RoleRules] A member of ${next.guildId}: ${add.length} roles to give and ${remove.length} to take`);
		if (add.length === 0 && remove.length === 0) return;

		const { gatewayClient } = this.container;
		const me = await gatewayClient.members.fetchMe(next.guildId);
		await me.roles.fetch();
		if (!(await me.permissions).has(PermissionFlagsBits.ManageRoles)) {
			this.container.logger.debug(`[RoleRules] Nothing done in ${next.guildId}: the bot lacks Manage Roles`);
			return;
		}

		const position = (await me.roles.highest)?.position ?? 0;
		const roles = new Map((await gatewayClient.roles.fetchAll(next.guildId)).map((role) => [role.id, role]));
		const manageable = (roleId: string) => {
			const role = roles.get(roleId);
			return role !== undefined && !role.managed && role.position < position;
		};

		const toAdd = add.filter(manageable);
		const toRemove = new Set(remove.filter(manageable));
		this.container.logger.debug(
			`[RoleRules] A member of ${next.guildId}: ${toAdd.length} roles given and ${toRemove.size} taken, the bot manages those`
		);
		if (toAdd.length === 0 && toRemove.size === 0) return;

		const t = await fetchGuildT({ id: next.guildId });
		const result = await toErrorCodeResult(
			gatewayClient.api.guilds.editMember(
				next.guildId,
				user.id,
				{ roles: [...next.roleIds.filter((roleId) => !toRemove.has(roleId)), ...toAdd] },
				{ reason: t('moderationActions:roleRuleReason') }
			)
		);
		result.inspectErr((code) => {
			// The member left meanwhile:
			if (code === RESTJSONErrorCodes.UnknownMember) return;
			this.container.logger.error(`${getLogPrefix(this)} Could not apply the role rules to a member (${code}).`);
		});
	}
}

function sameRoles(a: readonly string[], b: readonly string[]) {
	if (a.length !== b.length) return false;
	const set = new Set(a);
	return b.every((roleId) => set.has(roleId));
}
