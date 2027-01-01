import { getCurrentStage, getVerificationEmojiChallenge, getVerificationFailureReason, isOfCurrentStay } from '#lib/verification/flow';
import type { VerificationFailureReason } from '#lib/verification/flow';
import { decodeVerificationMemberId, encodeVerificationMemberId } from '#lib/verification/ids';
import type { VerificationMemberAction } from '#lib/verification/ids';
import { VerificationEventsRoot } from '#lib/verification/log';
import {
	advanceVerificationLocked,
	failVerificationStageLocked,
	fetchVerificationGuildMember,
	passVerificationStageLocked,
	recordWrongVerificationAnswerLocked
} from '#lib/verification/members';
import type { VerificationStep } from '#lib/verification/members';
import {
	getVerificationPageUrl,
	VerificationAnswerInputId,
	renderVerificationEmojiChallenge,
	renderVerificationNotice,
	renderVerificationNoticeUpdate,
	renderVerificationQuestionModal
} from '#lib/verification/render';
import type { VerificationNoticeButton } from '#lib/verification/render';
import { readVerificationConfig, withVerificationMemberLock } from '#lib/verification/store';
import type { GuildVerificationConfig } from '#lib/verification/store';
import { createTranslator } from '#lib/structures/commands/utils';
import type { TranslationKey, Translator } from '#lib/structures/commands/utils';
import { InteractionHandler, ModalSubmitInteraction } from '@wolfstar/http-framework';
import { getDefaultExpiredReply } from '@wolfstar/http-framework-utilities';
import type { Guild, GuildMember } from '@wolfstar/plugin-gateway';
import { getSupportedUserLanguageT } from '@wolfstar/plugin-i18next';
import { MessageFlags } from 'discord-api-types/v10';
import type { APIInteractionResponseCallbackData, APIModalInteractionResponseCallbackData, Snowflake } from 'discord-api-types/v10';
import { getModalValue } from 'wolfstar-shared';
import { fetchVerificationMember, isVerificationAnswerCorrect } from 'wolfstar-database';
import type { VerificationMember, VerificationStage } from 'wolfstar-database';

const Root = VerificationEventsRoot;

type ComponentInteraction = Exclude<InteractionHandler.Interaction, InteractionHandler.ModalInteraction>;

/**
 * What the handler answers with: a private message, the challenge in place of the message clicked, or a modal.
 */
type Answer =
	| { readonly kind: 'Reply'; readonly body: APIInteractionResponseCallbackData }
	| { readonly kind: 'Update'; readonly body: APIInteractionResponseCallbackData }
	| { readonly kind: 'Modal'; readonly body: APIModalInteractionResponseCallbackData };

/**
 * Handles the members' side of the verification, see `lib/verification`: the button of the verification message, which
 * starts or shows the member's stage, the emojis of an `Emoji` stage and the modal of a `Question` stage.
 *
 * @remarks Every change of a member's row runs under the lock of the member, and a component carries the stage
 * and the attempts the row had when it was shown: a click on an older one is refused, so nobody answers the same
 * challenge twice, nor a stage with the answer of another.
 */
export class UserInteractionHandler extends InteractionHandler {
	public override async run(interaction: InteractionHandler.Interaction, content: unknown) {
		const action = decodeVerificationMemberId(content);
		const { guildId } = interaction;
		if (action === null || guildId === undefined) {
			return interaction.reply({ content: getDefaultExpiredReply(), flags: MessageFlags.Ephemeral });
		}

		const t = createTranslator(getSupportedUserLanguageT(interaction));
		const answer = await this.handle(interaction, action, guildId, t);
		switch (answer.kind) {
			case 'Modal':
				return (interaction as ComponentInteraction).showModal(answer.body);
			case 'Update':
				return interaction instanceof ModalSubmitInteraction ? interaction.reply(answer.body) : interaction.update(answer.body);
			case 'Reply':
				return interaction.reply(answer.body);
		}
	}

	private async handle(
		interaction: InteractionHandler.Interaction,
		action: VerificationMemberAction,
		guildId: Snowflake,
		t: Translator
	): Promise<Answer> {
		const reply = (key: TranslationKey, options?: Record<string, string | number>, button: VerificationNoticeButton | null = null): Answer => ({
			kind: 'Reply',
			body: renderVerificationNotice(t(key, options), button)
		});

		const config = await readVerificationConfig(guildId);
		if (!config.settings.verificationEnabled) {
			return reply(`${Root}:off`);
		}

		const member = await fetchVerificationGuildMember(guildId, interaction.user.id);
		if (member === null) {
			return reply(`${Root}:notMember`);
		}

		if (action.verb === 'start') {
			if (action.guildId !== guildId) {
				return { kind: 'Reply', body: renderVerificationNotice(getDefaultExpiredReply()) };
			}
			return this.start(member, interaction.user.id, config, t);
		}

		return withVerificationMemberLock(guildId, interaction.user.id, async () => {
			const row = await fetchVerificationMember(this.container.prisma.orm, action.rowId);
			if (
				row === null ||
				row.guildId !== guildId ||
				row.userId !== interaction.user.id ||
				row.status !== 'Waiting' ||
				row.stageStartedAt === null ||
				row.stageId !== action.stageId ||
				row.attempts !== action.attempts ||
				!isOfCurrentStay(row, member.joinedTimestamp)
			) {
				return reply(`${Root}:stale`);
			}

			// A stage deleted or switched off since the challenge was shown takes no answer: the button shows the next one.
			const stage = getCurrentStage(config.stages, row);
			if (stage === null || stage.id !== row.stageId) {
				return reply(`${Root}:stale`);
			}

			const guild = await this.container.gatewayClient.guilds.fetch(guildId);
			const failure = getVerificationFailureReason(stage, row, Date.now());
			if (failure !== null) {
				return this.fail(guild, config, stage, row, failure, t);
			}

			switch (action.verb) {
				case 'ask':
					return stage.challenge === 'Question'
						? { kind: 'Modal', body: renderVerificationQuestionModal(t, stage, row) }
						: reply(`${Root}:stale`);
				case 'emoji': {
					if (stage.challenge !== 'Emoji') {
						return reply(`${Root}:stale`);
					}
					const { target } = getVerificationEmojiChallenge(row);
					return this.answer(guild, member, config, stage, row, action.index === target, t, true);
				}
				case 'answer': {
					if (stage.challenge !== 'Question' || !(interaction instanceof ModalSubmitInteraction)) {
						return reply(`${Root}:stale`);
					}
					const text = getModalValue(interaction.data.components, VerificationAnswerInputId) ?? '';
					return this.answer(guild, member, config, stage, row, isVerificationAnswerCorrect(stage.answers, text), t, false);
				}
			}
		});
	}

	/**
	 * The button of the verification message: it starts the member's stage when it can start, one they failed again, and
	 * shows its challenge.
	 */
	private async start(member: GuildMember, userId: Snowflake, config: GuildVerificationConfig, t: Translator): Promise<Answer> {
		return withVerificationMemberLock(member.guildId, userId, async () => {
			const step = await advanceVerificationLocked(member, config, { retry: true });
			const reply = (key: TranslationKey, options?: Record<string, string | number>): Answer => ({
				kind: 'Reply',
				body: renderVerificationNotice(t(key, options))
			});
			if (step === null || step.kind === 'Done') {
				return reply(`${Root}:done`);
			}
			if (step.kind === 'AwaitNativeOnboarding') {
				return reply(`${Root}:awaitNative`, { stage: step.stage.name });
			}
			if (step.kind === 'Failed') {
				return reply(`${Root}:failedFinal`, { stage: step.stageName });
			}
			if (step.kind === 'Refused') {
				return reply(`${Root}:notLetIn`);
			}

			const { stage, row } = step;
			const guild = await this.container.gatewayClient.guilds.fetch(member.guildId);
			const failure = getVerificationFailureReason(stage, row, Date.now());
			if (failure !== null) {
				return this.fail(guild, config, stage, row, failure, t);
			}

			switch (stage.challenge) {
				case 'Button':
					return this.answer(guild, member, config, stage, row, true, t, false);
				case 'Emoji':
					return { kind: 'Reply', body: renderVerificationEmojiChallenge(t, stage, row) };
				case 'Question':
					return { kind: 'Modal', body: renderVerificationQuestionModal(t, stage, row) };
				case 'Captcha':
				case 'Trust':
					// The website checks the member, and asks the bot to pass them (`lib/verification/requests.ts`):
					return {
						kind: 'Reply',
						body: renderVerificationNotice(
							t(stage.challenge === 'Captcha' ? `${Root}:captcha` : `${Root}:trust`, { stage: stage.name }),
							{
								kind: 'Link',
								label: t(stage.challenge === 'Captcha' ? `${Root}:captchaButton` : `${Root}:trustButton`),
								url: getVerificationPageUrl(stage.guildId)
							}
						)
					};
			}
		});
	}

	/**
	 * Fails a member whose time ran out, or who used every attempt while Discord refused the failure action, which is
	 * tried again. Called under the lock of the member.
	 */
	private async fail(
		guild: Guild,
		config: GuildVerificationConfig,
		stage: VerificationStage,
		row: VerificationMember,
		reason: VerificationFailureReason,
		t: Translator
	): Promise<Answer> {
		const result = await failVerificationStageLocked(guild, config, stage, row, reason);
		// A refused action leaves the member waiting: it is taken later, so they are told the same as when it was taken.
		const key: TranslationKey = result === 'Stale' ? `${Root}:stale` : reason === 'TimeLimit' ? `${Root}:expired` : `${Root}:failedFinal`;
		return { kind: 'Reply', body: renderVerificationNotice(t(key, { stage: stage.name })) };
	}

	/**
	 * Passes the member, or counts a wrong answer. Called under the lock of the member.
	 *
	 * @param update - Whether the answer takes the place of the message clicked, the emoji challenge.
	 */
	private async answer(
		guild: Guild,
		member: GuildMember,
		config: GuildVerificationConfig,
		stage: VerificationStage,
		row: VerificationMember,
		correct: boolean,
		t: Translator,
		update: boolean
	): Promise<Answer> {
		const respond = (content: string, button: VerificationNoticeButton | null = null): Answer =>
			update
				? { kind: 'Update', body: renderVerificationNoticeUpdate(content, button) }
				: { kind: 'Reply', body: renderVerificationNotice(content, button) };

		if (correct) {
			const result = await passVerificationStageLocked(member, config, stage, row);
			if (result.kind === 'Stale') {
				return respond(t(`${Root}:stale`));
			}
			if (result.kind === 'RoleRefused') {
				// The row still waits: the button shows the challenge again, so the member answers once the role can be given.
				const button: VerificationNoticeButton = {
					kind: 'Action',
					label: t(`${Root}:answerAgain`),
					customId: encodeVerificationMemberId({ verb: 'start', guildId: stage.guildId })
				};
				return respond(t(`${Root}:roleRefused`, { stage: stage.name }), button);
			}
			return respond(...this.describeNext(t, stage, result.next));
		}

		const left = await recordWrongVerificationAnswerLocked(guild, config, stage, row);
		if (left === null) {
			return respond(t(`${Root}:stale`));
		}
		if (left === 0) {
			return respond(t(`${Root}:failed`, { stage: stage.name }));
		}

		const notice = t(`${Root}:wrong`, { count: left });
		const next = { ...row, attempts: row.attempts + 1 };
		if (stage.challenge === 'Emoji') {
			return { kind: 'Update', body: { ...renderVerificationEmojiChallenge(t, stage, next, notice), flags: MessageFlags.IsComponentsV2 } };
		}
		return respond(notice, {
			kind: 'Action',
			label: t(`${Root}:answerAgain`),
			customId: encodeVerificationMemberId({ verb: 'ask', rowId: row.id, stageId: stage.id, attempts: next.attempts })
		});
	}

	/**
	 * What the member is told once they passed a stage: they are in, or what comes next.
	 */
	private describeNext(t: Translator, stage: VerificationStage, next: VerificationStep): [string, VerificationNoticeButton | null] {
		if (next.kind !== 'AwaitNativeOnboarding' && next.kind !== 'Waiting') {
			return [t(`${Root}:passedDone`, { stage: stage.name }), null];
		}
		if (next.kind === 'AwaitNativeOnboarding') {
			return [t(`${Root}:passedAwaitNative`, { stage: stage.name, next: next.stage.name }), null];
		}

		const button: VerificationNoticeButton = {
			kind: 'Action',
			label: t(`${Root}:continue`),
			customId: encodeVerificationMemberId({ verb: 'start', guildId: stage.guildId })
		};
		return [t(`${Root}:passedNext`, { stage: stage.name, next: next.stage.name }), button];
	}
}
