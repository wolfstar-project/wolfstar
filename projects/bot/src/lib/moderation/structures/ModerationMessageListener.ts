import { readSettings } from '#lib/database';
import { sendAutoModerationRuleLog } from '#lib/moderation/automod/log';
import { embedToLogOptions, getAutomodReviewLabel, getAutomodReviewMenu, isEmbedLog, withAutomodReviewMenu } from '#lib/moderation/automod/review';
import { formatAutoModerationResponse } from '#lib/moderation/automod/response';
import {
	addAutoModerationRuleStrike,
	getAutoModerationRuleAdder,
	readAutoModerationRules,
	removeAutoModerationRuleStrike
} from '#lib/moderation/automod/rules';
import type { AdderError } from '#lib/database/utils/Adder';
import { ModerationActions } from '#lib/moderation/actions/index';
import { applyMute } from '#lib/moderation/actions/mute';
import { fetchGuildT } from '#lib/moderation/common';
import { attachOwnDeleteMark, markOwnMessageDelete } from '#lib/moderation/logs/ownDeletes';
import { AutoModerationOnInfraction } from '#lib/moderation/structures/AutoModerationOnInfraction';
import { Events } from '#lib/types/Enums';
import type { GuildMessage } from '#lib/types';
import { floatPromise, resolveGuild } from '#common';
import { minutes, seconds } from 'wolfstar-shared';
import { claim, releaseClaim } from '#utils/claims';
import { describeMessage } from '#utils/debug';
import { createLogMessage, deleteMessage, getModeration, isModerator, readTimeFormat } from '#utils/functions';
import { usesAutomodReviewMenu } from '#utils/experiments';
import { createTranslator } from '#lib/structures/commands/utils';
import type { EmbedBuilder } from '@discordjs/builders';
import { channelMention } from '@discordjs/formatters';
import type { Awaitable, Nullish } from '@sapphire/utilities';
import { Listener } from '@wolfstar/http-framework';
import { canSendMessages, isTextBasedChannel } from '@wolfstar/http-framework-utilities/gateway';
import type { Message } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import { resolveAutoModerationRulePunishment, type AutoModerationRule, type AutoModerationRuleType } from 'wolfstar-database';

/**
 * How long an alert is on the screen, and how long a member who infringes the same rule in the same channel is not told
 * again.
 */
const AlertCooldownSeconds = 60;

/**
 * The base of the listeners that run the auto-moderation rules of a type on the messages the members send
 * (`src/listeners/moderation/messages`), which all listen to {@linkcode Events.GuildUserMessage}.
 *
 * @remarks
 *
 * A guild has as many rules of a type as it wants. They are tried oldest first, and the first one the message
 * infringes ({@linkcode ModerationMessageListener.preProcess} returns a value) is the only one applied: its soft
 * actions (delete, alert, log), then the infraction is added to its threshold, and its hard action is taken once the
 * threshold is reached, or right away when the rule has none.
 */
export abstract class ModerationMessageListener<T = unknown, Type extends AutoModerationRuleType = AutoModerationRuleType> extends Listener {
	private readonly type: Type;
	private readonly reasonLanguageKey: ModerationMessageListener.ReasonKey;
	private readonly reasonLanguageKeyWithMaximum: `${ModerationMessageListener.ReasonKey}WithMaximum`;

	public constructor(context: ModerationMessageListener.LoaderContext, options: ModerationMessageListener.Options<Type>) {
		super(context, { ...options, event: Events.GuildUserMessage });

		this.type = options.type;
		this.reasonLanguageKey = options.reasonLanguageKey;
		this.reasonLanguageKeyWithMaximum = options.reasonLanguageKeyWithMaximum;
	}

	public async run(message: GuildMessage) {
		// The module of the auto-moderation turns every rule off, whatever each of them says:
		const settings = await readSettings(message.guildId);
		if (!settings.modulesAutomod) return;

		const rules = (await readAutoModerationRules(message.guildId)).filter(
			(rule): rule is AutoModerationRule<Type> => rule.type === this.type && rule.enabled && this.checkRule(rule, message)
		);
		if (rules.length === 0) return;

		// Without the member the roles and the moderator level cannot be checked, so nobody is moderated by guess:
		const { member } = message;
		if (member === null || (await isModerator(member))) {
			this.debug(message, `left alone by ${rules.length} rules, the author ${member === null ? 'has no member' : 'is a moderator'}`);
			return;
		}

		for (const rule of rules) {
			const preProcessed = await this.preProcess(message, rule);
			if (preProcessed === null) continue;

			this.debug(message, `infringes the rule ${rule.id}`);
			// One rule per message: a second one of the same type would delete and punish for the same thing again.
			return this.processInfraction(message, rule, preProcessed);
		}

		this.debug(message, `infringes none of ${rules.length} rules`);
	}

	protected async processInfraction(message: GuildMessage, rule: AutoModerationRule<Type>, preProcessed: T) {
		const settings = await readSettings(message.guildId);

		const logChannelId = settings.moderationChannel;
		const t = await fetchGuildT({ id: message.guildId });
		await this.processSoftPunishment(message, logChannelId, t, rule.softAction, preProcessed, rule);

		const adder = getAutoModerationRuleAdder(rule);
		this.debug(message, `soft actions ${rule.softAction} of the rule ${rule.id} done, threshold ${adder ? adder.maximum : 'none'}`);
		if (!adder) return this.processHardPunishment(message, rule, t, 0, 0);

		const points = typeof preProcessed === 'number' ? preProcessed : 1;
		try {
			adder.add(message.author.id, points);
		} catch (error) {
			await this.processHardPunishment(message, rule, t, (error as AdderError).amount, adder.maximum);
		}
	}

	/**
	 * Takes the soft actions of a rule. The alert says the custom response of the rule when it has one, the line of the
	 * type otherwise, and the log goes to the channel of the rule when it has one, to `logChannelId` otherwise.
	 *
	 * @param rule - The rule that was infringed, when the soft actions are the ones of a rule.
	 */
	protected async processSoftPunishment(
		message: GuildMessage,
		logChannelId: string | Nullish,
		language: TFunction<AnyNamespace>,
		bitfield: number,
		preProcessed: T,
		rule?: AutoModerationRule<Type>
	) {
		if (AutoModerationOnInfraction.has(bitfield, AutoModerationOnInfraction.flags.Delete) && (await message.deletable)) {
			floatPromise(this.deleteInfringingMessage(message, language, preProcessed, rule));
		}

		if (
			AutoModerationOnInfraction.has(bitfield, AutoModerationOnInfraction.flags.Alert) &&
			(await canSendMessages(await message.fetchChannel()))
		) {
			floatPromise(rule?.response ? this.sendCustomAlert(message, rule) : this.onAlert(message, language, preProcessed));
		}

		if (AutoModerationOnInfraction.has(bitfield, AutoModerationOnInfraction.flags.Log)) {
			floatPromise(
				rule?.logChannelId ? this.onRuleLog(message, rule, language, preProcessed) : this.onLog(message, logChannelId, language, preProcessed)
			);
		}
	}

	/**
	 * Deletes the message that infringed a rule, marked as a deletion of the auto-moderation first, so its log says who
	 * deleted it. `onDelete` deletes it with `deleteMessage`, which forgets the mark when the deletion fails; what else
	 * `onDelete` does (the direct message of a few rules) failing does not undo a deletion that was made.
	 */
	private async deleteInfringingMessage(
		message: GuildMessage,
		language: TFunction<AnyNamespace>,
		preProcessed: T,
		rule?: AutoModerationRule<Type>
	) {
		const mark = rule ? await markOwnMessageDelete(message.channelId, message.id, { kind: 'automod', ruleId: rule.id }) : null;
		if (mark !== null) attachOwnDeleteMark(message, mark);
		return this.onDelete(message, language, preProcessed);
	}

	protected async processHardPunishment(
		message: GuildMessage,
		rule: AutoModerationRule<Type>,
		language: TFunction<AnyNamespace>,
		points: number,
		maximum: number
	) {
		// `None` takes no hard action, so the member is not counted, and the steps of an escalation the rule kept wait for
		// another action to be picked:
		if (rule.hardAction === 'None') {
			this.debug(message, `the rule ${rule.id} takes no hard action`);
			return;
		}

		// A member who keeps reaching the threshold moves up the escalation of the rule:
		const strikes = await addAutoModerationRuleStrike(rule, message.author.id);
		const { action, duration } = resolveAutoModerationRulePunishment(rule, strikes);
		this.debug(message, `hard action ${action} of the rule ${rule.id}, duration ${duration}, strike ${strikes}`);

		try {
			switch (action) {
				case 'None':
					break;
				case 'Warning':
					await this.onWarning(message, language, points, maximum, duration);
					break;
				case 'Kick':
					await this.onKick(message, language, points, maximum);
					break;
				case 'Mute':
					await this.onMute(message, language, points, maximum, duration);
					break;
				case 'Softban':
					await this.onSoftBan(message, language, points, maximum);
					break;
				case 'Ban':
					await this.onBan(message, language, points, maximum, duration);
					break;
				case 'VoiceKick':
					await this.onVoiceKick(message, language, points, maximum);
					break;
			}
		} catch (error) {
			this.debug(message, `the hard action ${action} of the rule ${rule.id} failed`);
			// The hard action was not taken, so the member does not move up the escalation for it:
			await removeAutoModerationRuleStrike(rule, message.author.id);
			throw error;
		}
	}

	protected async onWarning(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number, duration: number | null) {
		await this.createActionAndSend(message, async () =>
			ModerationActions.warning.apply(await this.fetchGuild(message), {
				user: message.author,
				reason: this.#getReason(t, points, maximum),
				duration
			})
		);
	}

	protected async onKick(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number) {
		await this.createActionAndSend(message, async () =>
			ModerationActions.kick.apply(await this.fetchGuild(message), { user: message.author, reason: this.#getReason(t, points, maximum) })
		);
	}

	/**
	 * Mutes the member, with a Discord timeout or the muted role as the guild set it up (see `applyMute`).
	 */
	protected async onMute(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number, duration: number | null) {
		await this.createActionAndSend(message, async () =>
			applyMute(await this.fetchGuild(message), {
				user: message.author,
				reason: this.#getReason(t, points, maximum),
				duration
			})
		);
	}

	protected async onSoftBan(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number) {
		await this.createActionAndSend(message, async () =>
			ModerationActions.softban.apply(
				await this.fetchGuild(message),
				{ user: message.author, reason: this.#getReason(t, points, maximum) },
				{ context: seconds.fromMinutes(5) }
			)
		);
	}

	protected async onBan(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number, duration: number | null) {
		await this.createActionAndSend(message, async () =>
			ModerationActions.ban.apply(await this.fetchGuild(message), {
				user: message.author,
				reason: this.#getReason(t, points, maximum),
				duration
			})
		);
	}

	protected async onVoiceKick(message: GuildMessage, t: TFunction<AnyNamespace>, points: number, maximum: number) {
		await this.createActionAndSend(message, async () =>
			ModerationActions.voiceKick.apply(await this.fetchGuild(message), {
				user: message.author,
				reason: this.#getReason(t, points, maximum)
			})
		);
	}

	protected async createActionAndSend(message: GuildMessage, performAction: () => unknown): Promise<void> {
		const unlock = (await getModeration(message.guildId)).createLock();
		try {
			await performAction();
		} finally {
			// Released whatever becomes of the action, a lock that is kept would hold every log of the guild back:
			unlock();
		}
	}

	/**
	 * Sends the log of a rule to the channel of the rule, see `sendAutoModerationRuleLog`.
	 */
	protected async onRuleLog(message: GuildMessage, rule: AutoModerationRule<Type>, language: TFunction<AnyNamespace>, value: T): Promise<void> {
		await sendAutoModerationRuleLog(await this.fetchGuild(message), rule, this.makeLogMessage.bind(this, message, language, value));
	}

	protected async onLog(message: GuildMessage, logChannelId: string | Nullish, language: TFunction<AnyNamespace>, value: T): Promise<void> {
		this.container.client.emit(
			Events.GuildMessageLog,
			await this.fetchGuild(message),
			logChannelId,
			'moderationChannel',
			this.makeLogMessage.bind(this, message, language, value)
		);
	}

	/**
	 * The log of an infringement, which is what {@linkcode onLogMessage} makes with the menu a moderator acts on it with
	 * at its bottom, see `lib/moderation/automod/review.ts`.
	 *
	 * @remarks The menu is a component, and a message that has components of this kind is made of components only: the
	 * embeds the rules make are written as a message of components (the same colour, text, footer and time) first.
	 */
	protected async makeLogMessage(message: GuildMessage, language: TFunction<AnyNamespace>, value: T) {
		const made = await this.onLogMessage(message, language, value);
		// The menu is an experiment, a server that is not in it keeps the log it had:
		if (!usesAutomodReviewMenu(message.guildId)) {
			return made;
		}

		const log = isEmbedLog(made)
			? createLogMessage({
					...embedToLogOptions(made),
					author: message.author.toJSON(),
					timeFormat: await readTimeFormat(message.guildId)
				})
			: made;

		const t = createTranslator(language);
		const menu = getAutomodReviewMenu(t, {
			guildId: message.guildId,
			channelId: message.channelId,
			messageId: message.id,
			userId: message.author.id
		});
		return withAutomodReviewMenu(log, menu, getAutomodReviewLabel(t));
	}

	/**
	 * The guild a message was sent in, from the message when the gateway resolved it, from the cache otherwise.
	 *
	 * @param message - The message to get the guild of.
	 */
	protected async fetchGuild(message: GuildMessage) {
		return message.guild ?? (await resolveGuild(message.guildId));
	}

	/**
	 * The name of the channel a message was sent in, for the footer of the logs.
	 *
	 * @param message - The message to get the name of the channel of.
	 */
	protected async fetchChannelName(message: GuildMessage): Promise<string> {
		const channel = await message.fetchChannel();
		return ('name' in channel ? channel.name : null) ?? message.channelId;
	}

	/**
	 * Sends a message to the channel of a message, and deletes it once the timer is up.
	 *
	 * @remarks
	 *
	 * This is what `sendTemporaryMessage(message, content)` did before the commands became interactions, the function
	 * of `#utils/functions` replies to an interaction now.
	 *
	 * @param message - The message whose channel the content is sent to.
	 * @param content - The content of the message, in which nobody is pinged.
	 * @param timer - The time after which the message is deleted.
	 */
	protected async sendTemporaryMessage(message: GuildMessage, content: string, timer = minutes(1)): Promise<Message | null> {
		const channel = await message.fetchChannel();
		if (!isTextBasedChannel(channel)) return null;

		const response = await channel.send({ content, allowed_mentions: { users: [], roles: [] } });
		floatPromise(deleteMessage(response, timer));
		return response;
	}

	/**
	 * Sends the alert of a rule to the channel of a message, which is deleted a minute later.
	 *
	 * @remarks
	 *
	 * A member who keeps sending what the rule does not allow is told once for as long as the alert is on the screen,
	 * the same minute: the bot answering every message with the same line is spam of its own. Their messages are still
	 * deleted, logged and counted.
	 *
	 * @param message - The message that infringed the rule.
	 * @param t - The translation function of the guild.
	 * @param key - The key of the alert, which takes the mention of the author as `user`.
	 * @returns The alert, `null` when it was not sent.
	 */
	protected sendAlert(message: GuildMessage, t: TFunction<AnyNamespace>, key: ModerationMessageListener.AlertKey) {
		// The alerts also take the emojis every translation gets by default, which the typed options do not know about:
		const content = (t as unknown as (key: string, options: Record<string, unknown>) => string)(key, { user: message.author.toString() });
		return this.sendAlertContent(message, key, content);
	}

	/**
	 * Sends the custom response of a rule as its alert, see `formatAutoModerationResponse`. It is told once a minute
	 * for each member, as the alert of the type is, and claimed apart from it, since it is of the rule.
	 */
	protected sendCustomAlert(message: GuildMessage, rule: AutoModerationRule<Type>) {
		const content = formatAutoModerationResponse(rule.response ?? '', {
			user: message.author.toString(),
			rule: rule.name,
			channel: channelMention(message.channelId)
		});
		return this.sendAlertContent(message, `rule-${rule.id}`, content);
	}

	/**
	 * Sends an alert, once a minute for each member and each alert in a channel, see {@linkcode sendAlert}.
	 *
	 * @param key - What the alert is, which tells it apart from the other alerts of the channel in the claim.
	 * @param content - What it says.
	 */
	private async sendAlertContent(message: GuildMessage, key: string, content: string) {
		const claimKey = `automod-alert:${message.guildId}:${message.channelId}:${message.author.id}:${key}`;
		const token = await claim(claimKey, AlertCooldownSeconds);
		if (token === null) {
			this.debug(message, `alert ${key} left out, the author was told less than ${AlertCooldownSeconds} seconds ago`);
			return null;
		}

		try {
			return await this.sendTemporaryMessage(message, content, seconds(AlertCooldownSeconds));
		} catch (error) {
			// An alert that could not be sent does not keep the next one out, unless its claim ended and is another's now:
			await releaseClaim(claimKey, token);
			throw error;
		}
	}

	protected abstract preProcess(message: GuildMessage, rule: AutoModerationRule<Type>): Promise<T | null> | T | null;
	protected abstract onDelete(message: GuildMessage, language: TFunction<AnyNamespace>, value: T): Awaitable<unknown>;
	protected abstract onAlert(message: GuildMessage, language: TFunction<AnyNamespace>, value: T): Awaitable<unknown>;
	protected abstract onLogMessage(
		message: GuildMessage,
		language: TFunction<AnyNamespace>,
		value: T
	): Awaitable<ModerationMessageListener.LogMessage>;

	private debug(message: GuildMessage, what: string) {
		this.container.logger.debug(`[AutoMod] ${this.type} ${describeMessage(message)}: ${what}`);
	}

	private checkRule(rule: AutoModerationRule, message: GuildMessage) {
		if (rule.ignoredChannels.includes(message.channelId)) return false;
		if (message.member === null) return false;
		if (rule.ignoredRoles.length === 0) return true;

		const { roleIds } = message.member;
		return !rule.ignoredRoles.some((id) => roleIds.includes(id));
	}

	#getReason(t: TFunction<AnyNamespace>, points: number, maximum: number) {
		return maximum === 0 ? t(this.reasonLanguageKey) : t(this.reasonLanguageKeyWithMaximum, { amount: points, maximum });
	}
}

export declare namespace ModerationMessageListener {
	/**
	 * The keys of the reasons of the cases the rules create, each has a `WithMaximum` variant for the rules that have
	 * a threshold.
	 */
	type ReasonKey =
		| `events/moderation:${'attachments' | 'capitals' | 'invites' | 'links' | 'newlines' | 'phishing' | 'stickers' | 'words' | 'zalgo'}`
		| `events/moderation:rule${NamedRuleType}`;

	/**
	 * The types of rule whose keys are named after them (`rule<Type>`, `rule<Type>Alert`, `rule<Type>Footer`), see
	 * `AutoModerationRuleListener`.
	 */
	type NamedRuleType =
		| 'Duplicates'
		| 'Characters'
		| 'Emojis'
		| 'MessageDuplicates'
		| 'MessageSpam'
		| 'ImageSpam'
		| 'LinksCooldown'
		| 'MassMentions'
		| 'MentionsCooldown'
		| 'Spoilers'
		| 'MaskedLinks'
		| 'StickersCooldown'
		| 'Polls';

	/**
	 * The keys of the alerts the rules send to the channel when a message infringes them.
	 */
	type AlertKey =
		| `events/moderation:${'attachmentFilter' | 'capsFilter' | 'inviteFilterAlert' | 'nolink' | 'newlineFilter' | 'phishingFilter' | 'stickerFilter' | 'wordFilter' | 'zalgoFilter'}`
		| `events/moderation:rule${NamedRuleType}Alert`;

	/**
	 * What a rule logs: an embed, or a message made of components (see {@linkcode createLogMessage}).
	 */
	type LogMessage = EmbedBuilder | ReturnType<typeof createLogMessage>;

	interface Options<Type extends AutoModerationRuleType = AutoModerationRuleType> extends Listener.Options {
		/**
		 * The type of the rules the listener runs.
		 */
		type: Type;
		reasonLanguageKey: ReasonKey;
		reasonLanguageKeyWithMaximum: `${ReasonKey}WithMaximum`;
	}
	type JSON = Listener.JSON;
	type LoaderContext = Listener.LoaderContext;
}
