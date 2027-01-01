import { writeSettings } from '#lib/database';
import { getVerificationRoleProblem } from '#lib/verification/permissions';
import { canManageServerSettingsFrom } from '#lib/structures/commands/permissions';
import { decodeVerificationPanelId, parseVerificationToggleTarget } from '#lib/verification/ids';
import type { VerificationPanelAction } from '#lib/verification/ids';
import { getVerificationChannelProblem, postVerificationMessage } from '#lib/verification/message';
import type { VerificationChannelProblem } from '#lib/verification/message';
import {
	createVerificationStageInput,
	describeVerificationProblems,
	VerificationStageInputs,
	parseFailureChoice,
	parseVerificationTimeLimitMinutes,
	renderVerificationConflict,
	renderVerificationPanel,
	renderVerificationStageModal,
	renderVerificationStagePage
} from '#lib/verification/panel';
import { loadVerificationPanel } from '#lib/verification/panelData';
import type { LoadedVerificationPanel } from '#lib/verification/panelData';
import { VerificationCaptchaAvailable } from '#lib/verification/readiness';
import { VerificationPanelRoot } from '#lib/verification/rules';
import { announceVerificationChange } from '#lib/verification/store';
import { applyVerificationStages } from '#lib/verification/timeLimits';
import { createTranslator } from '#lib/structures/commands/utils';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { InteractionHandler, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags } from 'discord-api-types/v10';
import type { Snowflake } from 'discord-api-types/v10';
import { getModalValue } from 'wolfstar-shared';
import {
	createVerificationStage,
	deleteVerificationStage,
	moveVerificationStageBy,
	normalizeVerificationStageInput,
	refuseVerificationWrite,
	fetchVerificationConfig,
	setVerificationStageEnabled,
	updateVerificationStage,
	writeVerification,
	VerificationChallenges
} from 'wolfstar-database';
import type { VerificationChallenge, VerificationSettings, VerificationStage, VerificationStageInput, VerificationWrite } from 'wolfstar-database';

const Root = VerificationPanelRoot;

type ComponentInteraction = Exclude<InteractionHandler.Interaction, InteractionHandler.ModalInteraction>;

/**
 * Where the panel goes once a write is done: the summary, or the page of a stage.
 */
type PanelPage = { readonly kind: 'Home' } | { readonly kind: 'Stage'; readonly stageId: string };

/**
 * Handles the panel of the verification, which the page of the module in `/settings server` opens, see
 * `lib/verification/panel.ts`.
 *
 * @remarks
 *
 * Only the administrator who opened the panel can use it, and who manages the settings is checked again at every
 * click. Every write is made with the revision the panel showed (`writeVerification`): a write of the dashboard or of
 * another panel since makes it refuse, say so, and offer to load the verification again.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const action = decodeVerificationPanelId(content);
		const { guildId } = interaction;
		const fail = (message: string) => interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
		if (action === null || guildId === undefined) {
			return fail(getDefaultExpiredReply());
		}

		const t = createTranslator(getSupportedUserLanguageT(interaction));
		if (interaction.user.id !== action.ownerId) {
			return fail(t('commands/conf:menuWrongUser'));
		}
		if (interaction.member === undefined || !(await canManageServerSettingsFrom({ guildId, member: interaction.member }))) {
			return fail(t('preconditions:administrator', { command: { name: 'settings server' } }));
		}

		if (interaction instanceof ModalSubmitInteraction) {
			return this.submit(interaction, guildId, action, t);
		}

		const component = interaction as ComponentInteraction;
		switch (action.verb) {
			case 'home':
			case 'stage': {
				const page: PanelPage = action.verb === 'home' ? { kind: 'Home' } : { kind: 'Stage', stageId: getValue(component) };
				const deferred = await component.deferUpdate();
				return deferred.update(this.render(await loadVerificationPanel(guildId, action.ownerId, t), page));
			}
			case 'toggle':
				return this.toggle(component, guildId, action, t);
			case 'create':
				return this.openModal(component, guildId, action, t, 'Any');
			case 'edit':
				return this.openModal(component, guildId, action, t, null);
			case 'challenge':
				return this.setChallenge(component, guildId, action, t);
			case 'audience':
				return this.editStage(component, guildId, action, t, (stage) => ({
					...stage,
					audience: getValue(component) === 'Flagged' ? 'Flagged' : 'Everyone'
				}));
			case 'trigger':
				return this.editStage(component, guildId, action, t, (stage) => ({
					...stage,
					trigger: getValue(component) === 'NativeOnboarding' ? 'NativeOnboarding' : 'Join'
				}));
			case 'failure':
				return this.setFailure(component, guildId, action, t);
			case 'role':
				return this.setRole(component, guildId, action, t, getValue(component));
			case 'roleClear':
				return this.editStage(component, guildId, action, t, (stage) => ({ ...stage, roleId: null }));
			case 'up':
			case 'down':
				return this.write(component, guildId, action, t, moveVerificationStageBy(action.stageId, action.verb === 'up' ? -1 : 1), {
					kind: 'Stage',
					stageId: action.stageId
				});
			case 'switch':
				return this.switchStage(component, guildId, action, t);
			case 'delete':
				return this.delete(component, guildId, action, t);
			case 'log':
				return this.setLogChannel(component, guildId, action, t, getValue(component));
			case 'logClear':
				return this.saveSettings(component, guildId, action, t, { verificationLogChannel: null });
			case 'post':
				return this.post(component, guildId, action, t, getValue(component));
			default:
				return fail(getDefaultExpiredReply());
		}
	}

	private render(panel: LoadedVerificationPanel, page: PanelPage, notice: string | null = null, confirmDelete = false) {
		const context = { ...panel, notice };
		if (page.kind === 'Stage') {
			const stage = panel.config.stages.find((entry) => entry.id === page.stageId);
			if (stage !== undefined) {
				return renderVerificationStagePage(context, stage, confirmDelete);
			}
		}
		return renderVerificationPanel(context);
	}

	/**
	 * Writes with the revision the panel showed, then shows the page again, read anew.
	 */
	private async write<Value>(
		interaction: ComponentInteraction | ModalSubmitInteraction,
		guildId: Snowflake,
		action: VerificationPanelAction,
		t: Translator,
		write: VerificationWrite<Value>,
		page: PanelPage | ((value: Value) => PanelPage)
	) {
		const deferred = await interaction.deferUpdate();
		const result = await writeVerification(this.container.prisma, guildId, action.revision, write);
		if (!result.ok) {
			if (result.error.code === 'Conflict') {
				return deferred.update(renderVerificationConflict(t, action.ownerId));
			}

			const panel = await loadVerificationPanel(guildId, action.ownerId, t);
			const notice = result.error.code === 'Invalid' ? describeVerificationProblems(t, result.error.problems) : t(`${Root}:unknownStage`);
			return deferred.update(this.render(panel, typeof page === 'function' ? { kind: 'Home' } : page, notice));
		}

		announceVerificationChange(guildId);
		// The write is saved already: a member it could not be applied to gets it when they press the button.
		await applyVerificationStages(guildId, 'the panel wrote the stages');
		const panel = await loadVerificationPanel(guildId, action.ownerId, t);
		return deferred.update(this.render(panel, typeof page === 'function' ? page(result.value) : page, t(`${Root}:saved`)));
	}

	/**
	 * Reads the stage the panel showed and writes what it becomes, refused at once when the verification changed since.
	 */
	private async editStage(
		interaction: ComponentInteraction | ModalSubmitInteraction,
		guildId: Snowflake,
		action: VerificationPanelAction,
		t: Translator,
		change: (stage: VerificationStageInput) => VerificationStageInput
	) {
		return this.write(
			interaction,
			guildId,
			action,
			t,
			async (tx, stages, id) => {
				const stage = stages.find((entry) => entry.id === action.stageId) ?? refuseVerificationWrite({ code: 'UnknownStage' });
				const input = normalizeVerificationStageInput(change(toInput(stage)));
				return updateVerificationStage(stage.id, input, VerificationCaptchaAvailable)(tx, stages, id);
			},
			{ kind: 'Stage', stageId: action.stageId }
		);
	}

	/**
	 * Turns the module on or off, as the button the panel showed said: pressed twice, or after a write of the dashboard,
	 * it sets the same state again instead of flipping it back.
	 */
	private async toggle(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		const enabled = parseVerificationToggleTarget(action.extra);
		if (enabled === null) {
			return interaction.reply({ content: getDefaultExpiredReply(), flags: MessageFlags.Ephemeral });
		}

		return this.saveSettings(interaction, guildId, action, t, { verificationEnabled: enabled });
	}

	/**
	 * Writes a setting of the module, which the revision of the stages does not cover, then shows the summary again.
	 */
	private async saveSettings(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		action: VerificationPanelAction,
		t: Translator,
		changes: Partial<Pick<VerificationSettings, 'verificationEnabled' | 'verificationLogChannel'>>
	) {
		const deferred = await interaction.deferUpdate();
		await writeSettings(guildId, changes, interaction.user.id);
		announceVerificationChange(guildId);
		const panel = await loadVerificationPanel(guildId, action.ownerId, t);
		return deferred.update(this.render(panel, { kind: 'Home' }, t(`${Root}:saved`)));
	}

	private async switchStage(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		// Switching only flips the stage, as it is in the transaction, so a captcha stage can always be switched off:
		return this.write(
			interaction,
			guildId,
			action,
			t,
			async (tx, stages, id) => {
				const stage = stages.find((entry) => entry.id === action.stageId) ?? refuseVerificationWrite({ code: 'UnknownStage' });
				return setVerificationStageEnabled(stage.id, !stage.enabled)(tx, stages, id);
			},
			{ kind: 'Stage', stageId: action.stageId }
		);
	}

	private async delete(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		if (action.extra !== 'confirm') {
			const deferred = await interaction.deferUpdate();
			const panel = await loadVerificationPanel(guildId, action.ownerId, t);
			if (panel.config.message.revision !== action.revision) {
				return deferred.update(renderVerificationConflict(t, action.ownerId));
			}
			return deferred.update(this.render(panel, { kind: 'Stage', stageId: action.stageId }, t(`${Root}:deleteAsk`), true));
		}

		return this.write(interaction, guildId, action, t, deleteVerificationStage(action.stageId), { kind: 'Home' });
	}

	/**
	 * Opens the modal of a new stage, or of the texts of a stage. A challenge set to `Question` from the select menu opens
	 * it too, since the question and the answers have to be written first.
	 *
	 * @param challenge - The challenge the stage gets once submitted, `Any` for a new stage (a question makes it a
	 * `Question` stage), `null` to keep the stage's.
	 */
	private async openModal(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		action: VerificationPanelAction,
		t: Translator,
		challenge: VerificationChallenge | 'Any' | null
	) {
		// Only the database is read: a modal is the first answer to a click, which Discord waits three seconds for.
		const config = await fetchVerificationConfig(this.container.prisma.orm, guildId);
		// The modal keeps the revision the panel showed, so it is told a conflict when it is submitted:
		const context = { t, ownerId: action.ownerId, config: { message: { ...config.message, revision: action.revision } } };
		if (challenge === 'Any') {
			return interaction.showModal(
				renderVerificationStageModal(context, 'createSubmit', '', 'Any', {
					name: '',
					question: null,
					answers: [],
					maxAttempts: 3,
					timeLimit: 600
				})
			);
		}

		const stage = config.stages.find((entry) => entry.id === action.stageId);
		if (stage === undefined) {
			return interaction.reply({ content: t(`${Root}:unknownStage`), flags: MessageFlags.Ephemeral });
		}
		return interaction.showModal(renderVerificationStageModal(context, 'editSubmit', stage.id, challenge ?? stage.challenge, stage));
	}

	private async setChallenge(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		const value = getValue(interaction);
		if (value === 'Question') {
			return this.openModal(interaction, guildId, action, t, 'Question');
		}

		const challenge = VerificationChallenges.find((entry) => entry === value) ?? 'Button';
		return this.editStage(interaction, guildId, action, t, (stage) => ({ ...stage, challenge, question: null, answers: [] }));
	}

	private async setFailure(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		const choice = parseFailureChoice(getValue(interaction));
		if (choice === null) {
			return interaction.reply({ content: getDefaultExpiredReply(), flags: MessageFlags.Ephemeral });
		}
		return this.editStage(interaction, guildId, action, t, (stage) => ({
			...stage,
			failureAction: choice.action,
			failureTimeout: choice.timeout
		}));
	}

	/**
	 * Gives a stage a role, refused when the bot cannot give it: not a role of the guild, `@everyone`, managed by an
	 * integration, or not below the bot's highest role.
	 */
	private async setRole(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator, roleId: string) {
		const problem = roleId === '' ? 'unknown' : await getVerificationRoleProblem(guildId, roleId);
		if (problem !== null) {
			const deferred = await interaction.deferUpdate();
			const panel = await loadVerificationPanel(guildId, action.ownerId, t);
			return deferred.update(
				this.render(panel, { kind: 'Stage', stageId: action.stageId }, t(`${Root}:role${capitalize(problem)}` as TranslationKey))
			);
		}
		return this.editStage(interaction, guildId, action, t, (stage) => ({ ...stage, roleId }));
	}

	/**
	 * Sets the log channel, only when the bot can post there: a refusal names what it lacks and keeps the previous one.
	 */
	private async setLogChannel(
		interaction: ComponentInteraction,
		guildId: Snowflake,
		action: VerificationPanelAction,
		t: Translator,
		channelId: string
	) {
		const problem = channelId === '' ? ({ code: 'NotTextChannel' } as const) : await getVerificationChannelProblem(guildId, channelId);
		if (problem !== null) {
			const deferred = await interaction.deferUpdate();
			const panel = await loadVerificationPanel(guildId, action.ownerId, t);
			return deferred.update(this.render(panel, { kind: 'Home' }, describeChannelProblem(t, problem)));
		}
		return this.saveSettings(interaction, guildId, action, t, { verificationLogChannel: channelId });
	}

	/**
	 * Posts the verification message in a channel, moves it there, or edits the one that is there, see
	 * `postVerificationMessage`.
	 */
	private async post(interaction: ComponentInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator, channelId: string) {
		const deferred = await interaction.deferUpdate();
		const problem = channelId === '' ? ({ code: 'NotTextChannel' } as const) : await getVerificationChannelProblem(guildId, channelId);
		if (problem !== null) {
			const unchanged = await loadVerificationPanel(guildId, action.ownerId, t);
			return deferred.update(this.render(unchanged, { kind: 'Home' }, describeChannelProblem(t, problem)));
		}

		const posted = await postVerificationMessage(guildId, channelId, action.revision);
		if (!posted.ok && posted.error.code === 'Stale') {
			return deferred.update(renderVerificationConflict(t, action.ownerId));
		}

		const panel = await loadVerificationPanel(guildId, action.ownerId, t);
		const notice = posted.ok
			? t(posted.value.edited ? `${Root}:messageEdited` : `${Root}:messagePosted`)
			: t(`${Root}:messageFailed`, { error: posted.error.detail });
		return deferred.update(this.render(panel, { kind: 'Home' }, notice));
	}

	/**
	 * Reads the modal of a new stage, or of the texts of one.
	 */
	private async submit(interaction: ModalSubmitInteraction, guildId: Snowflake, action: VerificationPanelAction, t: Translator) {
		const values = readStageModal(interaction);
		if (action.verb === 'createSubmit') {
			const input = createVerificationStageInput(values);
			return this.write(interaction, guildId, action, t, createVerificationStage(input, VerificationCaptchaAvailable), (stage) => ({
				kind: 'Stage',
				stageId: stage.id
			}));
		}

		if (action.verb !== 'editSubmit') {
			return interaction.reply({ content: getDefaultExpiredReply(), flags: MessageFlags.Ephemeral });
		}
		const challenge = action.extra === 'Question' ? 'Question' : null;
		return this.editStage(interaction, guildId, action, t, (stage) => ({
			...stage,
			...values,
			challenge: challenge ?? stage.challenge,
			// The modal of a stage that is no question has no question to read:
			...((challenge ?? stage.challenge) === 'Question' ? null : { question: null, answers: [] })
		}));
	}
}

function toInput(stage: VerificationStage): VerificationStageInput {
	const { id: _id, guildId: _guildId, position: _position, createdAt: _createdAt, ...input } = stage;
	return input;
}

function readStageModal(interaction: ModalSubmitInteraction) {
	const read = (inputId: string) => getModalValue(interaction.data.components, inputId);
	const question = read(VerificationStageInputs.question);
	return {
		name: read(VerificationStageInputs.name) ?? '',
		question,
		answers: (read(VerificationStageInputs.answers) ?? '').split('\n'),
		maxAttempts: Number((read(VerificationStageInputs.attempts) ?? '').trim()),
		// Minutes in the modal, seconds in the row; what is not a number is refused as a time limit out of range:
		timeLimit: parseVerificationTimeLimitMinutes(read(VerificationStageInputs.timeLimit) ?? '')
	};
}

function getValue(interaction: ComponentInteraction): string {
	const { data } = interaction;
	return 'values' in data ? (data.values[0] ?? '') : '';
}

function capitalize(text: string) {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function describeChannelProblem(t: Translator, problem: VerificationChannelProblem): string {
	if (problem.code === 'NotTextChannel') {
		return t(`${Root}:channelNotText`);
	}
	return t(`${Root}:channelMissingPermissions`, { missing: problem.missing.map((name) => t(`permissions:${name}` as TranslationKey)).join(', ') });
}
