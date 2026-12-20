import { decodeReportId, encodeReportId, type ReportAction } from '#lib/moderation/reports/ids';
import type { ReportSubject } from '#lib/moderation/reports/pending';
import {
	closeReport,
	getReportDismissOptions,
	getReportMenu,
	readReportMessageParts,
	renderReport,
	renderReportNoteModal,
	renderReportNotes,
	renderReportTakeOverPrompt,
	renderReportTracking,
	ReportFooterComponentId,
	updateReportTracking,
	renderReportActionModal,
	renderReportDismissModal,
	renderReportModal
} from '#lib/moderation/reports/render';
import { getReporterNotificationKey } from '#lib/moderation/reports/submit';
import { ButtonStyle, ComponentType, MessageFlags, type APIMessageTopLevelComponent, type APIOverflowMenuComponent } from 'discord-api-types/v10';
import type { Report } from 'wolfstar-database';

const guildId = '254360814063058944';
const targetId = '266624760782258186';
const reporterId = '242043489611808769';
const channelId = '254360814063058945';
const messageId = '254360814063058946';
const reportId = '42';

// Echoes the key and its options, the translations are not what is tested here:
const t = ((key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key)) as never;

const messageSubject: ReportSubject = {
	targetId,
	targetTag: '@target',
	message: { channelId, id: messageId, content: 'hello', attachments: [] }
};

function createReport(overrides: Partial<Report> = {}): Report {
	return {
		id: reportId,
		guildId,
		reporterId,
		targetId,
		targetTag: '@target',
		channelId,
		messageId,
		reason: 'spam',
		content: 'hello @everyone\nsecond line',
		attachments: ['https://cdn.discordapp.com/a.png'],
		anonymous: false,
		status: 'Open',
		action: null,
		caseId: null,
		moderatorId: null,
		createdAt: 1_700_000_000_000,
		closedAt: null,
		logChannelId: null,
		logMessageId: null,
		claimedBy: null,
		claimedAt: null,
		reopenedBy: null,
		reopenedAt: null,
		...overrides
	};
}

const userReport = { channelId: null, messageId: null, content: null, attachments: [] } satisfies Partial<Report>;

interface AnyComponent {
	type: ComponentType;
	content?: string;
	custom_id?: string;
	disabled?: boolean;
	options?: { value: string }[];
	accent_color?: number;
	components?: AnyComponent[];
	accessory?: AnyComponent;
	component?: AnyComponent;
}

function flatten(components: readonly unknown[]): AnyComponent[] {
	return (components as AnyComponent[]).flatMap((component) => [
		component,
		...flatten(component.components ?? []),
		...flatten(component.accessory ? [component.accessory] : []),
		...flatten(component.component ? [component.component] : [])
	]);
}

function getButtons(components: readonly unknown[]) {
	return flatten(components).filter((component) => component.type === ComponentType.Button);
}

function getText(components: readonly unknown[]) {
	return flatten(components)
		.filter((component) => component.type === ComponentType.TextDisplay)
		.map((component) => component.content)
		.join('\n');
}

describe('reports', () => {
	const getVerbs = (components: readonly unknown[]) =>
		getButtons(components)
			.filter((button) => button.custom_id !== undefined)
			.map((button) => decodeReportId(button.custom_id!.split('.').slice(1))!.verb);
	const getInput = (components: readonly unknown[], customId: string) => flatten(components).find((component) => component.custom_id === customId);

	describe('custom IDs', () => {
		test('GIVEN the action of a report THEN it survives the round trip the framework parser does', () => {
			const action: ReportAction = { verb: 'action', id: reportId, messageId: null, submit: true };
			const id = encodeReportId(action);

			expect(id).toBe(`report.${reportId}.action:0:1`);
			expect(decodeReportId(id.split('.').slice(1))).toEqual(action);
		});

		test('GIVEN the modal of a new report THEN it carries who and what is reported', () => {
			const action: ReportAction = { verb: 'new', id: targetId, messageId, submit: true };

			expect(decodeReportId(encodeReportId(action).split('.').slice(1))).toEqual(action);
		});

		test('GIVEN the longest IDs THEN the custom ID fits in 100 characters', () => {
			const long = '12345678901234567890';
			expect(encodeReportId({ verb: 'dismiss', id: long, messageId: long, submit: true }).length).toBeLessThanOrEqual(100);
		});

		test('GIVEN something else THEN it decodes to null', () => {
			expect(decodeReportId(null)).toBeNull();
			expect(decodeReportId([reportId, 'explode:0:0'])).toBeNull();
			expect(decodeReportId(['abc', 'action:0:0'])).toBeNull();
			expect(decodeReportId([reportId, 'action:nope:0'])).toBeNull();
			expect(decodeReportId([reportId, 'action'])).toBeNull();
			// The verbs of the buttons the report had before are no more:
			expect(decodeReportId([reportId, 'ban:0:0'])).toBeNull();
		});
	});

	describe('renderReport', () => {
		const avatarUrl = 'https://cdn.discordapp.com/avatars/1/a.png';

		test('GIVEN a message report THEN it has Take Action, Dismiss, History and the link to the message', () => {
			const message = renderReport(t, createReport(), null, { avatarUrl });
			const buttons = getButtons(message.components!) as unknown as { style: ButtonStyle; url?: string }[];

			expect(message.flags).toBe(MessageFlags.IsComponentsV2);
			expect(getVerbs(message.components!)).toEqual(['action', 'dismiss', 'claim', 'history']);
			expect(buttons.map((button) => button.style)).toEqual([
				ButtonStyle.Danger,
				ButtonStyle.Secondary,
				ButtonStyle.Secondary,
				ButtonStyle.Secondary,
				ButtonStyle.Link
			]);
			expect(buttons[4].url).toBe(`https://discord.com/channels/${guildId}/${channelId}/${messageId}`);
			expect(getText(message.components!)).toContain(`commands/report:title {"id":"${reportId}"}`);
		});

		test('GIVEN the avatar of the reported member THEN it is next to who is reported, and the report has no thumbnail without it', () => {
			const withAvatar = flatten(renderReport(t, createReport(), null, { avatarUrl }).components!);
			const section = withAvatar.find((component) => component.type === ComponentType.Section)!;

			expect(section.accessory).toEqual({ type: ComponentType.Thumbnail, media: { url: avatarUrl } });
			expect(getText([section])).toContain('commands/report:fieldReported');
			expect(flatten(renderReport(t, createReport(), null).components!).some((component) => component.type === ComponentType.Thumbnail)).toBe(
				false
			);
		});

		test('GIVEN a report THEN who is reported comes first, and who reported is a small line under what was reported', () => {
			const text = getText(renderReport(t, createReport(), null).components!);

			expect(text.indexOf('fieldReported')).toBeLessThan(text.indexOf('fieldReason'));
			expect(text.indexOf('fieldReason')).toBeLessThan(text.indexOf('fieldContent'));
			expect(text.indexOf('fieldContent')).toBeLessThan(text.indexOf('-# commands/report:reportedBy'));
		});

		test('GIVEN a user report THEN there is no message to link nor to quote', () => {
			const message = renderReport(t, createReport(userReport), null);

			expect(getVerbs(message.components!)).toEqual(['action', 'dismiss', 'claim', 'history']);
			expect(getButtons(message.components!)).toHaveLength(4);
			expect(getText(message.components!)).not.toContain('commands/report:fieldContent');
			expect(getText(message.components!)).not.toContain('commands/report:fieldMessage');
		});

		test('GIVEN an anonymous report THEN who made it is not in the message', () => {
			const message = renderReport(t, createReport({ anonymous: true }), null);

			expect(getText(message.components!)).toContain('commands/report:reportedByAnonymous');
			expect(JSON.stringify(message)).not.toContain(reporterId);
		});

		test('GIVEN what the member wrote THEN it is quoted and mentions nobody', () => {
			const message = renderReport(t, createReport(), null);

			expect(message.allowed_mentions).toEqual({ parse: [], roles: [] });
			// The echoing translator writes the options as JSON, so a new line is escaped:
			expect(getText(message.components!)).toContain('> hello @everyone\\n> second line');
		});

		test('GIVEN a message with no attachments THEN no media line is written', () => {
			expect(getText(renderReport(t, createReport({ attachments: [] }), null).components!)).not.toContain('fieldMedia');
			expect(getText(renderReport(t, createReport(), null).components!)).toContain('fieldMedia');
		});

		test('GIVEN a role THEN it is the only mention that notifies', () => {
			const roleId = '254360814063058947';
			const message = renderReport(t, createReport(), roleId);

			expect(message.allowed_mentions).toEqual({ parse: [], roles: [roleId] });
			expect(message.components![0]).toEqual({ type: ComponentType.TextDisplay, content: `<@&${roleId}>` });
		});

		test('GIVEN a long message and a long reason THEN the report fits in a message', () => {
			const message = renderReport(t, createReport({ content: 'x'.repeat(4000), reason: 'y'.repeat(2000) }), null);

			expect(getText(message.components!).length).toBeLessThan(4000);
		});
	});

	describe('closing', () => {
		const components = renderReport(t, createReport(), null).components as APIMessageTopLevelComponent[];

		test('GIVEN a report that is closed THEN its buttons are gone, the link included, and the status is under it', () => {
			const closed = closeReport(components, 'status line');

			expect(getButtons(closed)).toEqual([]);
			expect(getText(closed)).toContain('commands/report:title');
			expect(getText(closed).endsWith('status line')).toBe(true);
			expect(flatten(closed).find((component) => component.type === ComponentType.Container)!.accent_color).not.toBe(
				flatten(components).find((component) => component.type === ComponentType.Container)!.accent_color
			);
		});
	});

	describe('reporter notification', () => {
		test('GIVEN a report closed by a note THEN the reporter is told it was noted', () => {
			expect(getReporterNotificationKey('Actioned', 'note')).toBe('commands/report:notifyNoted');
		});

		test.each(['warn', 'timeout', 'kick', 'mute', 'softban', 'ban'] as const)(
			'GIVEN a report closed by %s THEN the reporter is told action was taken',
			(verb) => {
				expect(getReporterNotificationKey('Actioned', verb)).toBe('commands/report:notifyActioned');
			}
		);

		test('GIVEN a report closed by an action that is not named THEN the reporter is told action was taken', () => {
			expect(getReporterNotificationKey('Actioned')).toBe('commands/report:notifyActioned');
		});

		test('GIVEN a dismissed report THEN the reporter is told no action was taken', () => {
			expect(getReporterNotificationKey('Dismissed')).toBe('commands/report:notifyDismissed');
			expect(getReporterNotificationKey('Dismissed', 'note')).toBe('commands/report:notifyDismissed');
		});
	});

	describe('modals', () => {
		test('GIVEN a report THEN its modal asks for a reason and carries what is reported', () => {
			const modal = renderReportModal(t, messageSubject);
			const input = flatten(modal.components).find((component) => component.type === ComponentType.TextInput);

			expect(decodeReportId(modal.custom_id.split('.').slice(1))).toEqual({ verb: 'new', id: targetId, messageId, submit: true });
			expect(input).toMatchObject({ custom_id: 'reason', required: true });
			expect(modal.title.length).toBeLessThanOrEqual(45);
		});

		test('GIVEN Take Action THEN its modal picks the action, starts from the reason of the report, and fits in five components', () => {
			const modal = renderReportActionModal(t, createReport(), true);
			const action = getInput(modal.components, 'action') as unknown as {
				type: ComponentType;
				required: boolean;
				options: { value: string }[];
			};

			expect(decodeReportId(modal.custom_id.split('.').slice(1))).toEqual({ verb: 'action', id: reportId, messageId: null, submit: true });
			expect(modal.components).toHaveLength(5);
			expect(modal.title.length).toBeLessThanOrEqual(45);
			expect(action.type).toBe(ComponentType.RadioGroup);
			expect(action.required).toBe(true);
			expect(action.options.map((option) => option.value)).toEqual(['warn', 'timeout', 'mute', 'kick', 'softban', 'ban', 'note']);
			expect(getInput(modal.components, 'reason')).toMatchObject({ required: false, value: 'spam' });
			expect(getInput(modal.components, 'duration')).toMatchObject({ required: false });
		});

		test('GIVEN Take Action THEN the member is told as the server tells by default, and only a message can be deleted', () => {
			const options = (report: Report, notify: boolean) =>
				(
					getInput(renderReportActionModal(t, report, notify).components, 'options') as unknown as {
						options: { value: string; default?: boolean }[];
					}
				).options;

			expect(options(createReport(), true)).toEqual([
				expect.objectContaining({ value: 'notify', default: true }),
				expect.objectContaining({ value: 'delete' })
			]);
			expect(options(createReport(userReport), false)).toEqual([expect.objectContaining({ value: 'notify', default: false })]);
		});

		test('GIVEN Dismiss THEN it offers what is left to do, and nothing for a user report whose reporter is blocked', () => {
			const values = (report: Report, blocked: boolean) => getReportDismissOptions(t, report, blocked).map((option) => option.value);

			expect(values(createReport(), false)).toEqual(['delete', 'block']);
			expect(values(createReport(), true)).toEqual(['delete']);
			expect(values(createReport(userReport), false)).toEqual(['block']);
			expect(values(createReport(userReport), true)).toEqual([]);
		});

		test('GIVEN the modal of Dismiss THEN it carries the verb and its options can all be left unticked', () => {
			const modal = renderReportDismissModal(t, createReport(), getReportDismissOptions(t, createReport(), false));

			expect(decodeReportId(modal.custom_id.split('.').slice(1))).toEqual({ verb: 'dismiss', id: reportId, messageId: null, submit: true });
			expect(getInput(modal.components, 'options')).toMatchObject({
				type: ComponentType.CheckboxGroup,
				required: false,
				min_values: 0,
				max_values: 2
			});
		});
	});
	describe('tools', () => {
		const moderatorId = '242043489611808770';
		const otherId = '242043489611808771';
		const getMenuVerbs = (menu: APIOverflowMenuComponent) =>
			menu.groups
				.flatMap((group) => group.components)
				.map((item) => ('custom_id' in item ? decodeReportId(item.custom_id.split('.').slice(1))!.verb : null));
		const getFooter = (components: readonly unknown[]) =>
			flatten(components).find((component) => (component as { id?: number }).id === ReportFooterComponentId) as AnyComponent & {
				accessory: APIOverflowMenuComponent;
			};

		test('GIVEN the take over of a claim THEN its button carries who held the claim', () => {
			const action: ReportAction = { verb: 'takeOver', id: reportId, messageId: moderatorId, submit: false };

			expect(decodeReportId(encodeReportId(action).split('.').slice(1))).toEqual(action);
		});

		test('GIVEN an open report THEN its footer has the menu that adds and lists notes, and no reopen', () => {
			const footer = getFooter(renderReport(t, createReport(), null).components!);

			expect(footer.type).toBe(ComponentType.Section);
			expect(footer.accessory.type).toBe(ComponentType.OverflowMenu);
			expect(getMenuVerbs(footer.accessory)).toEqual(['note', 'notes']);
		});

		test('GIVEN a dismissed report THEN only it is offered to be reopened, since an actioned one has a case', () => {
			expect(getMenuVerbs(getReportMenu(t, { id: reportId, status: 'Dismissed' }))).toEqual(['note', 'notes', 'reopen']);
			expect(getMenuVerbs(getReportMenu(t, { id: reportId, status: 'Actioned' }))).toEqual(['note', 'notes']);
		});

		test('GIVEN a claimed report THEN the button says it is claimed and the footer says by whom, with the note count', () => {
			const report = createReport({ claimedBy: moderatorId, claimedAt: 1_700_000_100_000 });
			const message = renderReport(t, report, null, { noteCount: 2 });
			const claim = getButtons(message.components!).find((button) => button.custom_id?.endsWith('.claim:0:0'));

			expect((claim as unknown as { label: string }).label).toBe('commands/report:buttonClaimed');
			expect(getText([getFooter(message.components!)])).toContain(`commands/report:trackingClaimed {"moderator":"<@${moderatorId}>"`);
			expect(getText([getFooter(message.components!)])).toContain('commands/report:trackingNotes {"count":2}');
		});

		test('GIVEN nothing to track THEN there is no tracking line', () => {
			expect(renderReportTracking(t, createReport(), 0)).toBeNull();
			expect(getText([getFooter(renderReport(t, createReport(), null).components!)])).not.toContain('tracking');
		});

		test('GIVEN a report that is closed THEN the claim stays as a record and the menu becomes the one of the closed report', () => {
			const components = renderReport(t, createReport({ claimedBy: moderatorId, claimedAt: 1 }), null)
				.components as APIMessageTopLevelComponent[];
			const closed = closeReport(components, 'status line', getReportMenu(t, { id: reportId, status: 'Dismissed' }));

			expect(getButtons(closed)).toEqual([]);
			expect(getMenuVerbs(getFooter(closed).accessory)).toEqual(['note', 'notes', 'reopen']);
			expect(getText(closed)).toContain('trackingClaimed');
			expect(getText(closed).endsWith('status line')).toBe(true);
		});

		test('GIVEN a closed report that gets a note THEN its tracking line changes and its status stays', () => {
			const components = renderReport(t, createReport(), null).components as APIMessageTopLevelComponent[];
			const closed = closeReport(components, 'status line', getReportMenu(t, { id: reportId, status: 'Actioned' }));
			const updated = updateReportTracking(closed, renderReportTracking(t, createReport(), 1));

			expect(getText(updated)).toContain('commands/report:trackingNotes {"count":1}');
			expect(getText(updated).endsWith('status line')).toBe(true);
			// Written again, the line is replaced and not added twice:
			expect(getText(updateReportTracking(updated, renderReportTracking(t, createReport(), 3))).match(/trackingNotes/g)).toHaveLength(1);
			expect(getText(updateReportTracking(updated, null))).not.toContain('trackingNotes');
		});

		test('GIVEN the message of a report THEN the role and the avatar it was sent with are read back', () => {
			const roleId = '254360814063058947';
			const avatarUrl = 'https://cdn.discordapp.com/avatars/1/a.png';
			const components = renderReport(t, createReport(), roleId, { avatarUrl }).components as APIMessageTopLevelComponent[];

			expect(readReportMessageParts(components)).toEqual({ roleId, avatarUrl });
			expect(readReportMessageParts(renderReport(t, createReport(), null).components as APIMessageTopLevelComponent[])).toEqual({
				roleId: null,
				avatarUrl: null
			});
		});

		test('GIVEN the modal of a note THEN it carries the report and takes 1000 characters at most', () => {
			const modal = renderReportNoteModal(t, createReport());

			expect(decodeReportId(modal.custom_id.split('.').slice(1))).toEqual({ verb: 'note', id: reportId, messageId: null, submit: true });
			expect(getInput(modal.components, 'content')).toMatchObject({ required: true, max_length: 1000 });
		});

		test('GIVEN the notes of a report THEN the newest come first, only to who asked, and what does not fit is counted', () => {
			const note = (id: number, content: string) => ({ id: String(id), reportId, guildId, authorId: otherId, content, createdAt: id * 1000 });
			const few = renderReportNotes(t, createReport(), [note(1, 'first'), note(2, 'second')]);

			expect(few.flags! & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
			expect(few.allowed_mentions).toEqual({ parse: [] });
			expect(getText(few.components!).indexOf('second')).toBeLessThan(getText(few.components!).indexOf('first'));

			const many = renderReportNotes(
				t,
				createReport(),
				Array.from({ length: 50 }, (_, index) => note(index + 1, 'x'.repeat(1000)))
			);
			expect(getText(many.components!).length).toBeLessThan(4000);
			expect(getText(many.components!)).toMatch(/commands\/report:notesHidden \{"count":4[0-9]\}/);
		});

		test('GIVEN a report another moderator claimed THEN the prompt names them and takes the claim over from them only', () => {
			const prompt = renderReportTakeOverPrompt(t, createReport({ claimedBy: otherId, claimedAt: 1 }));
			const button = getButtons(prompt.components!)[0];

			expect(getText(prompt.components!)).toContain(`<@${otherId}>`);
			expect(decodeReportId(button.custom_id!.split('.').slice(1))).toEqual({
				verb: 'takeOver',
				id: reportId,
				messageId: otherId,
				submit: false
			});
		});
	});
});
