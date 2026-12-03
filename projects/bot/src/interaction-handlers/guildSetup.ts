import {
	applySetup,
	findSetupChannelProblem,
	type SetupAccessProblem,
	type SetupChannelProblem,
	type SetupMissingRoles
} from '#lib/guild-setup/apply';
import {
	clampSetupStep,
	deleteSetupDraft,
	loadSetupDraft,
	saveSetupDraft,
	SetupModules,
	SetupSteps,
	type SetupDraft,
	type SetupModule
} from '#lib/guild-setup/draft';
import { removeSetupCommand } from '#lib/guild-setup/command';
import { decodeGuildSetupId, type GuildSetupAction } from '#lib/guild-setup/ids';
import { getSetupLockKey, openSetupDraft, renderSetup } from '#lib/guild-setup/session';
import { canManageServerSettingsFrom, getServerSettingsManager, type ServerSettingsManager } from '#lib/structures/commands/permissions';
import { createTranslator, type TranslationKey, type Translator } from '#lib/structures/commands/utils';
import { getAvailableLanguages } from '#lib/structures/settings-menu/values';
import { withSharedLock } from '#utils/locks';
import { renderStatus, renderStatusUpdate } from '#utils/status';
import { channelMention } from '@discordjs/formatters';
import { InteractionHandler, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags, type Snowflake } from 'discord-api-types/v10';

const Root = 'commands/setup';

type ComponentInteraction = Exclude<InteractionHandler.Interaction, InteractionHandler.ModalInteraction>;

/**
 * Handles the setup of a server, `/setup` and the button of the message the bot posts when it joins, see
 * `lib/guild-setup`.
 *
 * @remarks
 *
 * What an administrator chose waits in Redis until the last step, and nothing is written before. Only the administrator
 * who opened the setup can use it, and who manages the settings is checked again at every click.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const action = decodeGuildSetupId(content);
		const { guildId } = interaction;
		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const fail = (message: string) => interaction.reply(renderStatus('error', message));
		if (action === null || guildId === undefined || interaction instanceof ModalSubmitInteraction) return fail(getDefaultExpiredReply());

		if (interaction.member === undefined || !(await canManageServerSettingsFrom({ guildId, member: interaction.member }))) {
			return fail(t(`${Root}:notManager`));
		}

		const component = interaction as ComponentInteraction;
		const ownerId = interaction.user.id;
		if (action.verb === 'start') {
			// The button of the message the bot posts carries the server it was posted in:
			if (action.sessionId !== guildId) return fail(getDefaultExpiredReply());
			// Opening the draft reads the database and Redis, which can take longer than the three seconds Discord gives to answer:
			const deferred = await component.defer({ flags: MessageFlags.Ephemeral });
			return deferred.update(await renderSetup(t, guildId, ownerId, await openSetupDraft(guildId, ownerId)));
		}

		if (ownerId !== action.sessionId) return fail(t(`${Root}:wrongUser`));

		if (action.verb === 'cancel') return component.update(renderStatusUpdate('info', t(`${Root}:cancelled`)));
		if (action.verb === 'finish') {
			return this.finish(component, guildId, ownerId, action.extra, getServerSettingsManager({ guildId, member: interaction.member }), t);
		}
		return this.edit(component, guildId, ownerId, action, t);
	}

	/**
	 * Applies a click to the draft, keeps it and shows the step again.
	 */
	private async edit(interaction: ComponentInteraction, guildId: Snowflake, ownerId: Snowflake, action: GuildSetupAction, t: Translator) {
		const { data } = interaction;
		const values = 'values' in data ? (data.values as string[]) : [];

		// A click can wait for the lock behind a Finish, longer than the three seconds Discord gives to answer:
		const deferred = await interaction.deferUpdate();

		// Two clicks in a row each read the draft and write it back, so they take turns. The panel is shown inside that turn: a
		// reply sent after it could pass the one of a later click and put an older panel over the newer draft:
		return withSharedLock(getSetupLockKey(guildId, ownerId), async () => {
			const draft = await loadSetupDraft(guildId, ownerId);
			const changed = draft === null ? null : this.change(draft, action, values, guildId, data, t);
			if (changed === null) return deferred.update(renderStatusUpdate('error', t(`${Root}:expired`)));
			await saveSetupDraft(guildId, ownerId, changed.draft);
			return deferred.update(await renderSetup(t, guildId, ownerId, changed.draft, changed.notice));
		});
	}

	/**
	 * What a click does to the draft, `null` for a click that is no step of the setup.
	 */
	private change(
		draft: SetupDraft,
		action: GuildSetupAction,
		values: string[],
		guildId: Snowflake,
		data: ComponentInteraction['data'],
		t: Translator
	): { draft: SetupDraft; notice: string | null } | null {
		let next = draft;
		let notice: string | null = null;

		switch (action.verb) {
			case 'section': {
				const index = SetupSteps.findIndex((section) => section === values[0]);
				if (index === -1) return null;
				next = { ...draft, step: index + 1 };
				break;
			}
			case 'refresh':
				break;
			case 'goto':
				next = { ...draft, step: clampSetupStep(Number(action.extra)) };
				break;
			case 'toggle': {
				const key = SetupModules.find((module) => module === action.extra);
				if (key !== undefined) next = { ...draft, modules: { ...draft.modules, [key satisfies SetupModule]: !draft.modules[key] } };
				break;
			}
			case 'channel':
				next = setChannel(draft, action.extra, values[0] ?? null);
				break;
			case 'roles': {
				const result = setRoles(draft, action.extra, values, guildId, data);
				next = result.draft;
				notice = result.invalid ? t(`${Root}:roleInvalid`) : null;
				break;
			}
			case 'language':
				if (values[0] !== undefined && getAvailableLanguages().includes(values[0])) next = { ...draft, language: values[0] };
				break;
			default:
				return null;
		}

		return { draft: next, notice };
	}

	/**
	 * Writes the draft, unless a channel it chose is one the bot cannot post in, or it changes the administrator roles in a
	 * way the dashboard refuses: then nothing is saved and the step of the channels or of the roles says why.
	 */
	private async finish(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		ownerId: Snowflake,
		draftId: string,
		manager: ServerSettingsManager,
		t: Translator
	) {
		// The channels are checked against Discord, and the write waits for the lock of the settings:
		const deferred = await interaction.deferUpdate();

		// The last choice is in the draft once the clicks before this one are done, so Finish waits for them:
		const result = await withSharedLock(getSetupLockKey(guildId, ownerId), async () => {
			const draft = await loadSetupDraft(guildId, ownerId);
			// A Finish of a panel from an earlier draft is no click of this one:
			if (draft === null || draft.id !== draftId) return { kind: 'expired' } as const;

			const problem = await findSetupChannelProblem(guildId, draft);
			if (problem !== null) {
				const back = { ...draft, step: 2 };
				await saveSetupDraft(guildId, ownerId, back);
				return { kind: 'problem', draft: back, notice: describeChannelProblem(t, problem) } as const;
			}

			// The administrator roles are the dashboard's to guard, checked in the write itself: who may change them, and that
			// nobody locks themselves out:
			const access = await applySetup(manager, draft);
			if (access !== null) {
				// A role that is gone leaves the choices, so the step does not offer it again:
				const gone = typeof access === 'object' ? new Set(access.missingRoles) : null;
				const back = { ...(gone === null ? draft : withoutRoles(draft, gone)), step: SetupSteps.indexOf('roles') + 1 };
				await saveSetupDraft(guildId, ownerId, back);
				return { kind: 'problem', draft: back, notice: describeAccessProblem(t, access) } as const;
			}

			await deleteSetupDraft(guildId, ownerId);
			return { kind: 'done' } as const;
		});

		if (result.kind === 'expired') return deferred.update(renderStatusUpdate('error', t(`${Root}:expired`)));
		if (result.kind === 'problem') {
			return deferred.update(await renderSetup(t, guildId, ownerId, result.draft, result.notice));
		}

		// The server is set up, `/settings server` changes it from now on. A command left behind still opens the setup:
		await removeSetupCommand(guildId).catch((error) => this.container.logger.warn(`[Setup] Could not remove /setup from ${guildId}:`, error));

		const guild = await this.container.gatewayClient.guilds.fetch(guildId);
		return deferred.update(renderStatusUpdate('success', t(`${Root}:done`, { name: guild.name })));
	}
}

function setChannel(draft: SetupDraft, field: string, channelId: Snowflake | null): SetupDraft {
	switch (field) {
		case 'moderation':
			return { ...draft, moderationChannel: channelId };
		case 'automod':
			return { ...draft, automodChannel: channelId };
		case 'events':
			return { ...draft, eventsChannel: channelId };
		default:
			return draft;
	}
}

/**
 * Sets the roles of a select menu. `@everyone` is no role to pick, and neither is one an integration manages for the muted
 * role, which the bot gives to members.
 */
function setRoles(
	draft: SetupDraft,
	field: string,
	values: readonly Snowflake[],
	guildId: Snowflake,
	data: ComponentInteraction['data']
): { draft: SetupDraft; invalid: boolean } {
	const picked = values.filter((roleId) => roleId !== guildId);
	const invalid = picked.length !== values.length;

	switch (field) {
		case 'admin':
			return { draft: { ...draft, admin: picked }, invalid };
		case 'moderator':
			return { draft: { ...draft, moderator: picked }, invalid };
		case 'muted': {
			const roleId = picked[0] ?? null;
			const resolved = 'resolved' in data ? (data.resolved as { roles?: Record<string, { managed?: boolean }> } | undefined)?.roles : undefined;
			if (roleId !== null && resolved?.[roleId]?.managed === true) return { draft, invalid: true };
			return { draft: { ...draft, muted: roleId }, invalid: values.length > 0 && roleId === null };
		}
		default:
			return { draft, invalid: false };
	}
}

function describeChannelProblem(t: Translator, { channelId, problem }: SetupChannelProblem): string {
	const channel = channelMention(channelId);
	if (problem.code === 'NotTextChannel') return t(`${Root}:channelNotText`, { channel });
	return t(`${Root}:channelMissingPermissions`, {
		channel,
		missing: problem.missing.map((name) => t(`permissions:${name}` as TranslationKey)).join(', ')
	});
}

function describeAccessProblem(t: Translator, problem: SetupAccessProblem | SetupMissingRoles): string {
	if (typeof problem === 'object') return t(`${Root}:rolesGone`);
	return t(problem === 'lockout' ? `${Root}:accessLockout` : `${Root}:accessNotAdministrator`);
}

function withoutRoles(draft: SetupDraft, gone: ReadonlySet<Snowflake>): SetupDraft {
	return {
		...draft,
		admin: draft.admin.filter((roleId) => !gone.has(roleId)),
		moderator: draft.moderator.filter((roleId) => !gone.has(roleId)),
		muted: draft.muted !== null && gone.has(draft.muted) ? null : draft.muted
	};
}
