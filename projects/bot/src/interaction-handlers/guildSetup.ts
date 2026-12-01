import { applySetup, findSetupChannelProblem, type SetupChannelProblem } from '#lib/guild-setup/apply';
import {
	clampSetupStep,
	deleteSetupDraft,
	loadSetupDraft,
	saveSetupDraft,
	SetupModules,
	type SetupDraft,
	type SetupModule
} from '#lib/guild-setup/draft';
import { decodeGuildSetupId, type GuildSetupAction } from '#lib/guild-setup/ids';
import { renderSetupOutcome } from '#lib/guild-setup/render';
import { openSetupDraft, renderSetup } from '#lib/guild-setup/session';
import { canManageServerSettingsFrom } from '#lib/structures/commands/permissions';
import { createTranslator, type TranslationKey, type Translator } from '#lib/structures/commands/utils';
import { getAvailableLanguages } from '#lib/structures/settings-menu/values';
import { Colors } from '#utils/constants';
import { renderStatus } from '#utils/status';
import { channelMention } from '@discordjs/formatters';
import { InteractionHandler, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import type { Snowflake } from 'discord-api-types/v10';

const Root = 'commands/setup';

type ComponentInteraction = Exclude<InteractionHandler.Interaction, InteractionHandler.ModalInteraction>;

/**
 * Handles the setup of a server, `/settings setup` and the button of the message the bot posts when it joins, see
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
			return component.reply(await renderSetup(t, guildId, ownerId, await openSetupDraft(guildId, ownerId)));
		}

		if (ownerId !== action.sessionId) return fail(t(`${Root}:wrongUser`));

		const draft = await loadSetupDraft(guildId, ownerId);
		if (draft === null) return component.update(renderSetupOutcome(t(`${Root}:expired`), Colors.Grey));

		switch (action.verb) {
			case 'cancel':
				return component.update(renderSetupOutcome(t(`${Root}:cancelled`), Colors.Grey));
			case 'finish':
				return this.finish(component, guildId, ownerId, draft, t);
			default:
				return this.edit(component, guildId, ownerId, action, draft, t);
		}
	}

	/**
	 * Applies a click to the draft, keeps it and shows the step again.
	 */
	private async edit(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		ownerId: Snowflake,
		action: GuildSetupAction,
		draft: SetupDraft,
		t: Translator
	) {
		const { data } = interaction;
		const values = 'values' in data ? (data.values as string[]) : [];
		let next = draft;
		let notice: string | null = null;

		switch (action.verb) {
			case 'next':
				next = { ...draft, step: clampSetupStep(draft.step + 1) };
				break;
			case 'back':
				next = { ...draft, step: clampSetupStep(draft.step - 1) };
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
				return interaction.reply(renderStatus('error', getDefaultExpiredReply()));
		}

		await saveSetupDraft(guildId, ownerId, next);
		return interaction.update(await renderSetup(t, guildId, ownerId, next, notice));
	}

	/**
	 * Writes the draft, unless a channel it chose is one the bot cannot post in: then nothing is saved and the step of
	 * the channels says which one.
	 */
	private async finish(interaction: ComponentInteraction, guildId: Snowflake, ownerId: Snowflake, draft: SetupDraft, t: Translator) {
		// The channels are checked against Discord, and the write waits for the lock of the settings:
		const deferred = await interaction.deferUpdate();
		const problem = await findSetupChannelProblem(guildId, draft);
		if (problem !== null) {
			const back = { ...draft, step: 2 };
			await saveSetupDraft(guildId, ownerId, back);
			return deferred.update(await renderSetup(t, guildId, ownerId, back, describeChannelProblem(t, problem)));
		}

		await applySetup(guildId, ownerId, draft);
		await deleteSetupDraft(guildId, ownerId);

		const guild = await this.container.gatewayClient.guilds.fetch(guildId);
		return deferred.update(renderSetupOutcome(t(`${Root}:done`, { name: guild.name }), Colors.Green));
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
