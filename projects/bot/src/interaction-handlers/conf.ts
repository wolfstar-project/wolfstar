import type { SchemaGroup } from '#lib/database/settings/schema/SchemaGroup';
import type { SchemaKey } from '#lib/database/settings/schema/SchemaKey';
import {
	getConfigurableGroups,
	getConfigurableKeys,
	reset,
	writeSettings,
	type SchemaDataKey,
	type Serializer,
	fetchUserReportEnabled,
	toggleUserReportEnabled
} from '#lib/database';
import { type ReadonlyGuildData } from 'wolfstar-database';
import { canManageServerSettingsFrom, CommandPermissionLevel, hasCommandPermissionLevel } from '#lib/structures/commands/permissions';
import { isHoneypotSettingsWrite, writeHoneypotSettings } from '#lib/moderation/honeypot/settings';
import { AntiNukeDenialKeys, readAntiNukeWriteDenial } from '#lib/moderation/antinuke/access';
import { getAntiNukeWriteDenial } from '#lib/moderation/antinuke/trust';
import { renderVerificationPanel } from '#lib/verification/panel';
import { loadVerificationPanel } from '#lib/verification/panelData';
import { createTranslator, type Translator } from '#lib/structures/commands/utils';
import { downloadConfigurationFile } from '#lib/database/settings/transfer/attachment';
import { MaximumConfigurationFileSize } from '#lib/database/settings/transfer/format';
import { createConfigurationExportMessage, createConfigurationImportMessage } from '#lib/database/settings/transfer/messages';
import {
	ResetChoiceValue,
	RootModuleValue,
	SettingsModalInputId,
	getTimeZoneInputId,
	createSettingsMenuContext,
	decodeSettingsMenuId,
	getSettingKind,
	getSettingTitle,
	getResetKeys,
	isSettingsMenuExpired,
	parseSettingInput,
	validateSettingPick,
	type SettingsMenuContext,
	renderSettingsEditor,
	renderSettingsGroup,
	renderSettingsModal,
	renderSettingsImportModal,
	readSettingsImportSubmission,
	claimSettingsExpiredNotice,
	renderSettingsExpired,
	renderUserSettings,
	ModulesGroupPath,
	resolveSettingGroup,
	type SettingsMenuAction
} from '#lib/structures/settings-menu';
import { getModalValue, getModalValues, TimeZoneGroups, type TimeZoneGroup } from 'wolfstar-shared';
import { InteractionHandler, ModalSubmitInteraction, container } from '@wolfstar/http-framework';
import { MessagePrompter, getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { renderStatus } from '#utils/status';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags, Routes, type Snowflake } from 'discord-api-types/v10';

type ModalInteraction = InteractionHandler.ModalInteraction;
type ComponentInteraction = Exclude<InteractionHandler.Interaction, ModalInteraction>;
type DeferredUpdate = Awaited<ReturnType<(ComponentInteraction | ModalInteraction)['deferUpdate']>>;

/**
 * Handles the components and the modal of the settings menus `/settings server` and `/settings user` open, see
 * `lib/structures/settings-menu`.
 *
 * @remarks
 *
 * What a component does is read from its custom ID, so there is no state to keep between the clicks. Only the user who
 * opened the menu can use it, and they need the administrator level every time, since it may have been taken away from
 * them in the meantime. The menu of the user only needs to be theirs. A menu stops working fifteen minutes after it
 * was last used: the time is in the custom IDs, which every click renders again, see `SettingsMenuLifetime`. A click
 * on it is then told so in an ephemeral message, five times at most.
 *
 * The page of the general module exports the configuration of the server and imports one, see
 * `lib/database/settings/transfer`: the export is an ephemeral file, the import a modal that takes the file or what it
 * holds, answered with the preview the `settingsImport` interaction handler confirms.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const { guildId } = interaction;
		const action = decodeSettingsMenuId(content);
		if (action === null) return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const fail = (message: string) => interaction.reply(renderStatus('error', message));

		if (interaction.user.id !== action.ownerId) return fail(t('commands/conf:menuWrongUser'));

		// A menu that was left alone too long is closed. It is left as it is, and the click is told so:
		if (isSettingsMenuExpired(action)) {
			if (interaction instanceof ModalSubmitInteraction) return fail(t('commands/conf:menuExpiredModal'));

			// Who keeps clicking is not told again, the click is only acknowledged:
			const component = interaction as ComponentInteraction;
			const answered = await claimSettingsExpiredNotice(component.message.id, interaction.user.id);
			return answered ? fail(renderSettingsExpired(t, action.verb === 'userToggle' ? 'user' : 'server')) : component.deferUpdate();
		}
		if (action.verb === 'userToggle' && !(interaction instanceof ModalSubmitInteraction)) return this.toggleUser(interaction, action, t);

		if (guildId === undefined) return fail(getDefaultExpiredReply());
		if (interaction.member === undefined || !(await canManageServerSettingsFrom({ guildId, member: interaction.member }))) {
			return fail(t('preconditions:administrator', { command: { name: this.name } }));
		}

		// The confirmation of an import requires the administrator level, so the preview is not offered without it:
		if (
			(action.verb === 'import' || action.verb === 'importSubmit') &&
			!(await hasCommandPermissionLevel({ guildId, member: interaction.member }, CommandPermissionLevel.Administrator))
		) {
			return fail(t('preconditions:administrator', { command: { name: this.name } }));
		}

		// The modal of a key and the one of the import are the only things that are submitted, everything else is a click:
		if (interaction instanceof ModalSubmitInteraction) {
			if (action.verb === 'importSubmit') return this.importFile(interaction, guildId, t);

			const key = this.getKey(action);
			if (key === null || action.verb !== 'submit') return fail(t('commands/conf:getNoExt', { key: action.target }));

			const deferred = key.property.startsWith('antiNuke') ? await interaction.deferUpdate() : undefined;
			const denial = await readAntiNukeWriteDenial(guildId, interaction.user.id, [key.property]);
			if (denial !== null) return deferred ? interaction.followup(renderStatus('error', t(denial))) : fail(t(denial));
			return this.submit(interaction, guildId, action, key, deferred);
		}

		switch (action.verb) {
			case 'view':
			case 'refresh':
				return this.showGroup(interaction, guildId, action, resolveSettingGroup(action.target));
			case 'module':
				return this.showGroup(interaction, guildId, action, resolveSettingGroup(this.getModule(interaction)));
			case 'resetAll':
				return this.resetGroup(interaction, guildId, action, t);
			case 'page':
				return interaction.deferUpdate();
			case 'export':
				return this.exportFile(interaction, guildId, t);
			case 'import':
				return interaction.showModal(renderSettingsImportModal({ t, ownerId: action.ownerId }, action.page));
			case 'verification':
				return this.openVerification(interaction, guildId, t);
		}

		const key = this.getKey(action);
		if (key === null) return fail(t('commands/conf:getNoExt', { key: action.target }));

		// Opening an editor is read-only. The modal submission checks trust again before it writes.
		if (action.verb === 'edit') return this.edit(interaction, guildId, action, key);

		// A setting click may query the database before it can answer, so acknowledge Anti-Nuke writes first:
		const deferred = key.property.startsWith('antiNuke') ? await interaction.deferUpdate() : undefined;
		const denial = await readAntiNukeWriteDenial(guildId, interaction.user.id, [key.property]);
		if (denial !== null) return deferred ? interaction.followup(renderStatus('error', t(denial))) : fail(t(denial));

		switch (action.verb) {
			case 'toggle':
				return this.write(interaction, guildId, action, key, (settings) => !settings[key.property], undefined, deferred);
			case 'moduleToggle':
				return this.write(
					interaction,
					guildId,
					action,
					key,
					(settings) => !settings[key.property],
					resolveSettingGroup(ModulesGroupPath),
					deferred
				);
			case 'reset':
				return this.write(interaction, guildId, action, key, () => key.default, undefined, deferred);
			case 'pick':
				return this.pick(interaction, guildId, action, key, deferred);
			default:
				return fail(getDefaultExpiredReply());
		}
	}

	/**
	 * Flips a setting of the user, then shows their settings again.
	 */
	private async toggleUser(interaction: ComponentInteraction, action: SettingsMenuAction, t: Translator) {
		if (action.target !== 'report') return interaction.reply(renderStatus('error', getDefaultExpiredReply()));

		await toggleUserReportEnabled(interaction.user.id);
		const report = await fetchUserReportEnabled(interaction.user.id);
		return interaction.update(renderUserSettings({ t, ownerId: action.ownerId, report }));
	}

	/**
	 * The key an action targets, `null` when there is none the menu shows.
	 */
	private getKey(action: SettingsMenuAction): SchemaKey | null {
		const key = getConfigurableKeys().get(action.target as SchemaDataKey);
		return key === undefined || key.dashboardOnly ? null : key;
	}

	private async showGroup(interaction: ComponentInteraction, guildId: Snowflake, action: SettingsMenuAction, group: SchemaGroup | null) {
		const context = await createSettingsMenuContext(interaction, guildId, action.ownerId);
		return interaction.update(renderSettingsGroup(context, group ?? getConfigurableGroups(), action.page));
	}

	/**
	 * Opens the editor of a key: a view with a select menu for the roles and the channels, a modal for everything else, a
	 * text input for what is written and a select menu for what is chosen from a list.
	 */
	private async edit(interaction: ComponentInteraction, guildId: Snowflake, action: SettingsMenuAction, key: SchemaKey) {
		const context = await createSettingsMenuContext(interaction, guildId, action.ownerId);
		switch (getSettingKind(key)) {
			case 'role':
			case 'channel':
				return interaction.update(renderSettingsEditor(context, key, action.page));
			case 'language':
			case 'choice':
			case 'number':
			case 'text':
			case 'timezone':
				return interaction.showModal(renderSettingsModal(context, key, action.page));
			default:
				return interaction.update(renderSettingsGroup(context, key.parent ?? getConfigurableGroups(), action.page));
		}
	}

	private async submit(interaction: ModalInteraction, guildId: Snowflake, action: SettingsMenuAction, key: SchemaKey, deferred?: DeferredUpdate) {
		const context = await createSettingsMenuContext(interaction, guildId, action.ownerId);
		const fail = (message: string) =>
			deferred ? interaction.followup(renderStatus('error', message)) : interaction.reply(renderStatus('error', message));
		const kind = getSettingKind(key);
		// A language or a word of a list is picked in the select menu of the modal, and checked as a pick is:
		if (kind === 'language' || kind === 'choice') {
			const picked = getModalValues(interaction.data.components, SettingsModalInputId);
			// The first option of the select menu puts the key back to its default:
			if (picked[0] === ResetChoiceValue) {
				return this.commit(interaction, guildId, action, key, () => ({ [key.property]: key.default }), context.t, undefined, deferred);
			}

			const parsed = await validateSettingPick(this.getSerializerContext(context, key), picked);
			if (!parsed.ok) return fail(parsed.error);

			return this.commit(interaction, guildId, action, key, () => ({ [key.property]: parsed.value }), context.t, undefined, deferred);
		}

		let input: string;
		if (kind === 'timezone') {
			// A select menu for each group of zones, of which the user picks one:
			const picked = (Object.keys(TimeZoneGroups) as TimeZoneGroup[]).flatMap((group) =>
				getModalValues(interaction.data.components, getTimeZoneInputId(group))
			);
			// Nothing was chosen, the zone stays as it is:
			if (picked.length === 0)
				return deferred
					? deferred.update(renderSettingsGroup(context, this.getGroup(key), action.page))
					: interaction.update(renderSettingsGroup(context, this.getGroup(key), action.page));
			if (picked.length > 1) return fail(context.t('commands/conf:menuTimezoneMultiple'));
			input = picked[0];
		} else {
			input = getModalValue(interaction.data.components, SettingsModalInputId) ?? '';
		}

		const parsed = await parseSettingInput(this.getSerializerContext(context, key), input);
		if (!parsed.ok) return fail(parsed.error);

		return this.commit(interaction, guildId, action, key, () => ({ [key.property]: parsed.value }), context.t, undefined, deferred);
	}

	/**
	 * Stores what was picked in the select menu of the editor of a key, once its serializer accepts every value.
	 */
	private async pick(interaction: ComponentInteraction, guildId: Snowflake, action: SettingsMenuAction, key: SchemaKey, deferred?: DeferredUpdate) {
		const context = await createSettingsMenuContext(interaction, guildId, action.ownerId);
		const parsed = await validateSettingPick(this.getSerializerContext(context, key), getSelectValues(interaction));
		if (!parsed.ok)
			return deferred ? interaction.followup(renderStatus('error', parsed.error)) : interaction.reply(renderStatus('error', parsed.error));

		return this.write(interaction, guildId, action, key, () => parsed.value, undefined, deferred);
	}

	private getSerializerContext(context: SettingsMenuContext, key: SchemaKey): Serializer.UpdateContext {
		return { entry: key, entity: context.settings, guild: context.guild, t: context.t };
	}

	private getGroup(key: SchemaKey) {
		return key.parent ?? getConfigurableGroups();
	}

	/**
	 * Writes a key, then shows the page of its group it was on.
	 */
	private async write(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		action: SettingsMenuAction,
		key: SchemaKey,
		getValue: (settings: ReadonlyGuildData) => unknown,
		group?: SchemaGroup | null,
		acknowledged?: DeferredUpdate
	) {
		return this.commit(
			interaction,
			guildId,
			action,
			key,
			(settings) => ({ [key.property]: getValue(settings) }),
			createTranslator(getSupportedUserLanguageT(interaction)),
			group,
			acknowledged
		);
	}

	/**
	 * Writes a key, then shows the page of its group it was on. The keys of the honeypot go through
	 * `writeHoneypotSettings`, which checks them and keeps the warning of its channel as the `/honeypot` commands do.
	 */
	private async commit(
		interaction: InteractionHandler.Interaction,
		guildId: Snowflake,
		action: SettingsMenuAction,
		key: SchemaKey,
		getData: (settings: ReadonlyGuildData) => Partial<ReadonlyGuildData>,
		t: Translator,
		shownGroup?: SchemaGroup | null,
		acknowledged?: DeferredUpdate
	) {
		const group = shownGroup ?? this.getGroup(key);
		if (!isHoneypotSettingsWrite([key.property])) {
			await writeSettings(guildId, getData, interaction.user.id);
			const message = renderSettingsGroup(await createSettingsMenuContext(interaction, guildId, action.ownerId), group, action.page);
			return acknowledged ? acknowledged.update(message) : interaction.update(message);
		}

		// The permissions are read and the warning is sent, which may take longer than Discord waits for an answer:
		const deferred = await interaction.deferUpdate();
		const written = await writeHoneypotSettings(guildId, getData as never, interaction.user.id, t);
		if (!written.ok) return interaction.followup(renderStatus('error', written.error));

		await deferred.update(renderSettingsGroup(await createSettingsMenuContext(interaction, guildId, action.ownerId), group, action.page));
		if (written.notes.length === 0) return null;
		// The setting was written, but something the honeypot does alongside it was not:
		return interaction.followup(renderStatus('warning', written.notes.join('\n')));
	}

	/**
	 * Answers with the file of the configuration of the server, which is only for the administrator who asked.
	 */
	private async exportFile(interaction: ComponentInteraction, guildId: Snowflake, t: Translator) {
		// A file cannot be sent with the first response of an interaction, so it is acknowledged first:
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		const message = await createConfigurationExportMessage(guildId, t);
		return deferred.update(message);
	}

	/**
	 * Answers with the panel of the stages of the verification, see `lib/verification/panel.ts`. It is only for who
	 * clicked: the menu is a message the whole channel sees, and the panel says what the rules look for.
	 */
	private async openVerification(interaction: ComponentInteraction, guildId: Snowflake, t: Translator) {
		// The panel reads Discord (the guild, its onboarding, the message, the roles), which may take longer than Discord waits:
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });
		const panel = await loadVerificationPanel(guildId, interaction.user.id, t);
		return deferred.update(renderVerificationPanel({ ...panel, notice: null }));
	}

	/**
	 * Reads the file of the modal of the import, or what was pasted in it when no file was attached, and answers with
	 * the preview of what it changes, which the `settingsImport` interaction handler confirms.
	 */
	private async importFile(interaction: ModalInteraction, guildId: Snowflake, t: Translator) {
		const submission = readSettingsImportSubmission(interaction.data);

		const fail = (content: string) => interaction.reply(renderStatus('error', content));
		if (submission === null) return fail(t('commands/conf:menuImportMissing'));
		if (submission.type === 'file' && submission.attachment.size > MaximumConfigurationFileSize) {
			return fail(t('commands/conf:transferErrorTooLarge', { maximum: `${MaximumConfigurationFileSize / 1024} KiB` }));
		}

		// Reading the file and the guild may take longer than the three seconds an interaction waits for an answer:
		const deferred = await interaction.defer({ flags: MessageFlags.Ephemeral });

		const text = submission.type === 'text' ? submission.text : await downloadConfigurationFile(submission.attachment);
		if (text === null) return deferred.update(renderStatus('error', t('commands/conf:transferErrorDownload')));

		const message = await createConfigurationImportMessage({ guildId, ownerId: interaction.user.id, importId: interaction.id, text, t });
		return deferred.update(message);
	}

	/**
	 * Resets every key of a group, and of its groups, after the user confirmed in an ephemeral prompt.
	 */
	private async resetGroup(interaction: ComponentInteraction, guildId: Snowflake, action: SettingsMenuAction, t: Translator) {
		await interaction.deferUpdate();
		const group = resolveSettingGroup(action.target) ?? getConfigurableGroups();
		// The keys of the Anti-Nuke are reset only by who may change them; a reset of every setting leaves them to the others:
		const all = getResetKeys(group);
		const denial = await readAntiNukeWriteDenial(
			guildId,
			interaction.user.id,
			all.map((key) => key.property)
		);
		const keys = denial === null ? all : all.filter((key) => !key.property.startsWith('antiNuke'));
		if (keys.length === 0 && denial !== null) return interaction.followup(renderStatus('error', t(denial)));
		const module = group.parent === null ? t('commands/conf:menuModuleGeneral') : getSettingTitle(group);

		const prompter = new MessagePrompter(t('commands/conf:menuResetConfirm', { count: keys.length, module }), 'confirm', {
			confirmLabel: t('commands/conf:menuResetButton'),
			cancelLabel: t('commands/conf:menuCancel')
		});

		// The prompt is the reply to the click, and it is only for the user who clicked:
		const confirmed = await prompter.run({
			user: interaction.user,
			applicationId: interaction.applicationId,
			token: interaction.token,
			channel: interaction.channel,
			reply: (data) => interaction.followup({ ...data, flags: MessageFlags.Ephemeral })
		});
		if (confirmed === null) return null;
		if (!confirmed) return interaction.followup(renderStatus('info', t('commands/conf:menuResetCancelled')));

		// Who may change the Anti-Nuke is read again from the settings the write is made on, since it may have changed
		// while the prompt waited: the keys of the Anti-Nuke are left out when the user may no longer reset them.
		const data = Object.assign({}, ...keys.map((key) => reset(key))) as Partial<ReadonlyGuildData>;
		const ownerId = (await container.gatewayClient.guilds.resolve(guildId))?.ownerId ?? null;
		const allowed = (settings: ReadonlyGuildData): Partial<ReadonlyGuildData> => {
			const denial = getAntiNukeWriteDenial(Object.keys(data), settings, ownerId, interaction.user.id);
			if (denial === null) return data;

			const rest = Object.fromEntries(Object.entries(data).filter(([key]) => !key.startsWith('antiNuke')));
			// Nothing is written when nothing is left, not even an empty change, which would still be audited:
			if (Object.keys(rest).length === 0) throw new ResetDeniedError(denial);
			return rest as Partial<ReadonlyGuildData>;
		};

		// A reset of the honeypot takes the warning off its channel, as `/honeypot disable` does:
		let notes: string[] = [];
		try {
			if (isHoneypotSettingsWrite(Object.keys(data))) {
				const written = await writeHoneypotSettings(guildId, allowed as never, interaction.user.id, t);
				if (!written.ok) return interaction.followup(renderStatus('error', written.error));
				notes = written.notes;
			} else {
				await writeSettings(guildId, allowed, interaction.user.id);
			}
		} catch (error) {
			if (error instanceof ResetDeniedError) return interaction.followup(renderStatus('error', t(AntiNukeDenialKeys[error.denial])));
			throw error;
		}

		// The click was answered with the prompt, so the menu is edited as the message of the bot it is:
		const context = await createSettingsMenuContext(interaction, guildId, action.ownerId);
		const { message } = interaction;
		await container.rest
			.patch(Routes.channelMessage(message.channel_id, message.id), { body: renderSettingsGroup(context, group, action.page) })
			.catch((error: unknown) => container.logger.warn('[Settings] Could not refresh the menu after a reset:', error));

		// The settings were reset, but what the honeypot does alongside it may not have been done:
		const content = [t('commands/conf:menuResetDone', { module }), ...notes].join('\n');
		return interaction.followup(renderStatus(notes.length === 0 ? 'success' : 'warning', content));
	}

	/**
	 * The path of the group picked in the module select menu.
	 */
	private getModule(interaction: ComponentInteraction) {
		const [value] = getSelectValues(interaction);
		return value === undefined || value === RootModuleValue ? '' : value;
	}
}

function getSelectValues(interaction: ComponentInteraction): string[] {
	const { data } = interaction;
	return 'values' in data ? [...data.values] : [];
}

/**
 * Thrown under the lock of a reset whose keys are all of the Anti-Nuke, when the user may no longer change them.
 */
class ResetDeniedError extends Error {
	public constructor(public readonly denial: NonNullable<ReturnType<typeof getAntiNukeWriteDenial>>) {
		super('The keys of the reset may not be changed');
	}
}
