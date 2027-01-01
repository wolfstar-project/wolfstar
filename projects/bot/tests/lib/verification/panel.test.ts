import { decodeSettingsMenuId } from '#lib/structures/settings-menu/ids';
import { decodeVerificationPanelId, parseVerificationToggleTarget } from '#lib/verification/ids';
import {
	createVerificationStageInput,
	formatVerificationTimeLimitMinutes,
	getChallengeChoices,
	getFailureChoices,
	parseFailureChoice,
	parseVerificationTimeLimitMinutes,
	renderVerificationPanel,
	renderVerificationStageModal,
	renderVerificationStagePage,
	VerificationStageInputs,
	VerificationTimeLimitInputLength
} from '#lib/verification/panel';
import type { VerificationPanelContext } from '#lib/verification/panel';
import type { Translator } from '#lib/structures/commands/utils';
import { ComponentType } from 'discord-api-types/v10';
import type { APIButtonComponentWithCustomId, APIInteractionResponseCallbackData } from 'discord-api-types/v10';
import { createInstance } from 'i18next';
import { MaximumVerificationRules, MaximumVerificationStages, VerificationTimeLimitLimits } from 'wolfstar-database';
import locale from '../../../src/locales/en-US/commands/verification.json';
import { createConfig, createRule, createStage, guildId, moderatorId, settings } from './fixtures';

const Owner = moderatorId;
const t: Translator = (key) => key;

function context(enabled: boolean, overrides: Partial<VerificationPanelContext> = {}): VerificationPanelContext {
	return {
		t,
		guildId,
		ownerId: Owner,
		config: createConfig([], { verificationEnabled: enabled }),
		readiness: {
			community: false,
			nativeOnboardingEnabled: false,
			message: 'None',
			roles: new Map(),
			permissions: { manageRoles: true, kickMembers: true, moderateMembers: true },
			captchaAvailable: false
		},
		counts: { stopped: 0, verified: 0, failed: 0, waiting: 0 },
		...overrides
	};
}

function findToggle(enabled: boolean) {
	const buttons = renderVerificationPanel(context(enabled))
		.components!.filter((component) => component.type === ComponentType.ActionRow)
		.flatMap((row) => row.components) as Array<APIButtonComponentWithCustomId>;
	// The content `StringIdParser` hands the handler: `<handler>.<sessionId>.<action>` without the handler.
	const toggle = buttons
		.map((button) => decodeVerificationPanelId(button.custom_id.split('.').slice(1)))
		.find((action) => action?.verb === 'toggle');
	return toggle!;
}

describe('the switch of the module', () => {
	test('GIVEN the module off THEN the button asks to turn it on, whatever it is when pressed', () => {
		expect(parseVerificationToggleTarget(findToggle(false).extra)).toBe(true);
	});

	test('GIVEN the module on THEN the button asks to turn it off', () => {
		expect(parseVerificationToggleTarget(findToggle(true).extra)).toBe(false);
	});

	test('GIVEN an ID with no target THEN it is refused', () => {
		expect(parseVerificationToggleTarget('')).toBeNull();
		expect(parseVerificationToggleTarget('maybe')).toBeNull();
	});
});

describe('the way back to the settings', () => {
	test('GIVEN the summary THEN a button shows the page of the module in the settings menu again', () => {
		const buttons = renderVerificationPanel(context(true))
			.components!.filter((component) => component.type === ComponentType.ActionRow)
			.flatMap((row) => row.components) as Array<APIButtonComponentWithCustomId>;
		const actions = buttons
			.filter((button) => button.custom_id.startsWith('conf.'))
			.map((button) => decodeSettingsMenuId(button.custom_id.split('.').slice(1)));

		expect(actions).toEqual([expect.objectContaining({ ownerId: Owner, verb: 'view', target: 'verification' })]);
	});
});

describe('the time limit in the modal', () => {
	test('GIVEN every time limit the dashboard can store THEN the modal shows it in its input, and reads it back the same', () => {
		const allowed = [0, ...Array.from({ length: VerificationTimeLimitLimits.maximum - 59 }, (_, index) => index + 60)];
		const broken = allowed.filter((seconds) => {
			const text = formatVerificationTimeLimitMinutes(seconds);
			return text.length > VerificationTimeLimitInputLength || parseVerificationTimeLimitMinutes(text) !== seconds;
		});
		expect(broken).toEqual([]);
	});

	test('GIVEN whole minutes THEN they show with no decimals', () => {
		expect(formatVerificationTimeLimitMinutes(600)).toBe('10');
		expect(formatVerificationTimeLimitMinutes(61)).toBe('1.02');
		expect(formatVerificationTimeLimitMinutes(100)).toBe('1.67');
	});

	test('GIVEN a comma, spaces or something else THEN it is read as minutes, or as no number', () => {
		expect(parseVerificationTimeLimitMinutes(' 1,5 ')).toBe(90);
		expect(Number.isNaN(parseVerificationTimeLimitMinutes('soon'))).toBe(true);
	});

	test('GIVEN a stage of 61 seconds THEN its modal starts with a value its input accepts', () => {
		const modal = renderVerificationStageModal({ t, ownerId: Owner, config: createConfig([]) }, 'editSubmit', '1', 'Button', {
			name: 'Rules',
			question: null,
			answers: [],
			maxAttempts: 3,
			timeLimit: 61
		});
		const input = modal.components
			.map((component) => (component.type === ComponentType.Label ? component.component : null))
			.find((component) => component?.type === ComponentType.TextInput && component.custom_id === VerificationStageInputs.timeLimit);
		expect(input).toMatchObject({ value: '1.02' });
		const { value, max_length } = input as { value: string; max_length: number };
		expect(value.length).toBeLessThanOrEqual(max_length);
	});
});

describe('createVerificationStageInput', () => {
	const values = { name: ' Rules ', question: '', answers: [''], maxAttempts: 3, timeLimit: 600 };

	test('GIVEN a new stage with the question and the answers left blank THEN it is a Button stage', () => {
		expect(createVerificationStageInput(values)).toMatchObject({ name: 'Rules', challenge: 'Button', question: null, answers: [] });
	});

	test('GIVEN a new stage with only spaces in the question THEN it is a Button stage too', () => {
		expect(createVerificationStageInput({ ...values, question: '  ', answers: [' ', ''] })).toMatchObject({ challenge: 'Button' });
	});

	test('GIVEN a question or an answer THEN it is a Question stage', () => {
		expect(createVerificationStageInput({ ...values, question: 'Who?', answers: ['me'] })).toMatchObject({
			challenge: 'Question',
			question: 'Who?',
			answers: ['me']
		});
		expect(createVerificationStageInput({ ...values, answers: ['me'] })).toMatchObject({ challenge: 'Question' });
	});
});

describe('the choices of the panel', () => {
	const button = createStage('1');

	test('GIVEN the captcha unavailable THEN it is offered only to the stage that has it', () => {
		expect(getChallengeChoices(button, [button], false)).toEqual(['Button', 'Emoji', 'Question', 'Trust']);
		expect(getChallengeChoices({ id: '1', challenge: 'Captcha' }, [], false)).toContain('Captcha');
		expect(getChallengeChoices(button, [button], true)).toContain('Captcha');
	});

	test('GIVEN a stage with the trust check THEN no other stage is offered it', () => {
		const trust = createStage('2', { challenge: 'Trust' });
		expect(getChallengeChoices(button, [button, trust], true)).not.toContain('Trust');
		expect(getChallengeChoices(trust, [button, trust], true)).toContain('Trust');
	});

	test('GIVEN a timeout the dashboard set THEN it is offered next to the usual ones, and read back', () => {
		const choices = getFailureChoices({ challenge: 'Button', failureAction: 'Timeout', failureTimeout: 1800 });
		expect(choices.find((choice) => choice.current)?.value).toBe('Timeout:1800');
		expect(parseFailureChoice('Timeout:1800')).toEqual({ action: 'Timeout', timeout: 1800 });
		expect(parseFailureChoice('Kick')).toEqual({ action: 'Kick', timeout: null });
		expect(parseFailureChoice('Ban')).toBeNull();
	});

	test('GIVEN a trust check THEN no timeout is offered', () => {
		const choices = getFailureChoices({ challenge: 'Trust', failureAction: 'None', failureTimeout: null });
		expect(choices.map((choice) => choice.value)).toEqual(['None', 'Kick']);
	});
});

describe('the limits of a message', () => {
	const i18n = createInstance();

	function measure(body: APIInteractionResponseCallbackData) {
		let count = 0;
		let characters = 0;
		const visit = (value: unknown) => {
			if (Array.isArray(value)) {
				return value.forEach(visit);
			}
			if (typeof value !== 'object' || value === null) {
				return;
			}
			const component = value as { type?: ComponentType; content?: string; components?: unknown };
			if (component.type !== undefined) {
				count++;
			}
			if (component.type === ComponentType.TextDisplay) {
				characters += component.content!.length;
			}
			visit(component.components);
		};
		visit(body.components);
		return { count, characters };
	}

	// The fullest a guild can have: every stage with every blocker and a long name, every rule with every condition.
	const stages = Array.from({ length: MaximumVerificationStages }, (_, index) =>
		createStage(String(index + 1), {
			name: 'S'.repeat(32),
			audience: 'Flagged',
			trigger: 'NativeOnboarding',
			challenge: index === 0 ? 'Captcha' : 'Question',
			question: 'Q'.repeat(200),
			answers: ['answer'],
			roleId: guildId,
			failureAction: 'Timeout',
			failureTimeout: 604_800
		})
	);
	const rules = Array.from({ length: MaximumVerificationRules }, (_, index) =>
		createRule({
			id: String(index + 1),
			name: 'R'.repeat(50),
			accountAgeMax: 86_400,
			defaultAvatar: true,
			generatedName: true,
			nameContains: 'N'.repeat(50),
			unverifiedBot: true,
			verify: true,
			roleId: guildId,
			directMessage: true,
			alertChannelId: guildId,
			hardAction: 'Ban'
		})
	);
	const full = (): VerificationPanelContext => ({
		...context(true),
		t: i18n.t.bind(i18n) as never,
		config: createConfig(stages, settings, rules),
		readiness: {
			...context(true).readiness,
			permissions: { manageRoles: false, kickMembers: false, moderateMembers: false }
		},
		counts: { stopped: 1000, verified: 1000, failed: 1000, waiting: 1000 },
		notice: 'N'.repeat(1000)
	});

	beforeAll(() => i18n.init({ lng: 'en-US', resources: { 'en-US': { 'commands/verification': locale } }, interpolation: { escapeValue: false } }));

	test('GIVEN every stage and every rule at their longest THEN the panel fits a message, and says how many rules it left out', () => {
		const panel = renderVerificationPanel(full());
		const { count, characters } = measure(panel);

		expect(count).toBeLessThanOrEqual(40);
		expect(characters).toBeLessThanOrEqual(4000);
		expect(JSON.stringify(panel)).toMatch(/\d+ more rules/);
	});

	test('GIVEN the page of a stage at its longest THEN it fits a message', () => {
		const { count, characters } = measure(renderVerificationStagePage(full(), stages[1], true));

		expect(count).toBeLessThanOrEqual(40);
		expect(characters).toBeLessThanOrEqual(4000);
	});
});
