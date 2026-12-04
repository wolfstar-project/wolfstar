import { ModerationActions, SetUpModerationCommand } from '#lib/moderation';
import { applyModerationSubcommandBuilder } from '#lib/moderation/structures/ModerationCommand';
import { TypeVariation } from '#utils/moderationConstants';
import { ApplyOptions } from '@wolfstar/decorators';
import { RegisterAsSubcommand } from '@wolfstar/plugin-subcommands-advanced';

type Type = TypeVariation.Mute;
type ValueType = null;

/**
 * `/mute remove`, see the `mute` parent command. It lifts the Discord timeout of a member who was muted with one (see
 * `isMuteTimeout`), which needs no muted role, and the muted role of any other.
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
		return entry;
	}

	/**
	 * Whether the member is under a Discord timeout, which is what the mute of the guild may have been.
	 */
	private isTimedOut(context: SetUpModerationCommand.Parameters) {
		return ModerationActions.timeout.isActive(context.guild, context.target.id);
	}
}
