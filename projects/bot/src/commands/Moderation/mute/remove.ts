import { ModerationActions, SetUpModerationCommand } from '#lib/moderation';
import { applyModerationSubcommandBuilder } from '#lib/moderation/structures/ModerationCommand';
import { TypeVariation } from '#utils/moderationConstants';
import { ApplyOptions } from '@wolfstar/decorators';
import { RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';

type Type = TypeVariation.Mute;
type ValueType = null;

/**
 * `/mute remove`, see the `mute` parent command. It lifts the Discord timeout of a member who was muted with one (see
 * `isMuteTimeout`), which needs no muted role, and the muted role of any other. A member who has both, because the guild
 * changed `moderation.mute-timeout` in between, gets both lifted.
 */
@ApplyOptions<SetUpModerationCommand.Options<Type>>({ type: TypeVariation.Mute, isUndoAction: true })
@RegisterAsSubcommand('mute', (builder) =>
	applyModerationSubcommandBuilder(builder, {
		root: 'commands/moderation:muteRemove',
		type: TypeVariation.Mute,
		isUndoAction: true
	})
)
export class UserSetUpModerationCommand extends SetUpModerationCommand<Type, ValueType> {
	protected override async inhibit(interaction: SetUpModerationCommand.Interaction, context: SetUpModerationCommand.Parameters) {
		if (await this.isTimedOut(context)) return;
		await super.inhibit(interaction, context);
	}

	protected override async checkTargetCanBeModerated(
		interaction: SetUpModerationCommand.Interaction,
		context: SetUpModerationCommand.HandlerParameters<ValueType>
	) {
		const member = await super.checkTargetCanBeModerated(interaction, context);
		if (member && (await this.isTimedOut(context)) && !(await member.moderatable)) {
			throw context.t('commands/moderation:timeoutNotModeratable');
		}
		return member;
	}

	protected override async handle(interaction: SetUpModerationCommand.Interaction, context: SetUpModerationCommand.HandlerParameters<ValueType>) {
		if (!(await this.isTimedOut(context))) return super.handle(interaction, context);

		const data = await this.getActionData(interaction, context);
		const entry = await ModerationActions.timeout.undo(
			context.guild,
			{
				user: context.target,
				moderator: context.moderator,
				reason: context.reason,
				messageReference: context.messageReference
			},
			data as never
		);
		context.directMessageFailure = data.directMessageFailure ?? null;

		// The member may hold the muted role too, from a mute made before the setting changed: it is lifted as well, and its case is the one answered.
		if (await ModerationActions.mute.isActive(context.guild, context.target.id)) return super.handle(interaction, context);
		return entry;
	}

	/**
	 * Whether the member is under a Discord timeout, which is what the mute of the guild may have been.
	 */
	private isTimedOut(context: SetUpModerationCommand.Parameters) {
		return ModerationActions.timeout.isActive(context.guild, context.target.id);
	}
}
