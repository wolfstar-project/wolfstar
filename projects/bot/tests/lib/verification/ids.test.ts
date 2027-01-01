import { decodeVerificationMemberId, decodeVerificationPanelId, encodeVerificationMemberId, encodeVerificationPanelId } from '#lib/verification/ids';
import { guildId, moderatorId } from './fixtures';

// The content `StringIdParser` hands the handler: the custom ID without the name of the handler.
const contentOf = (customId: string) => customId.split('.').slice(1);

describe('the custom IDs of the panel', () => {
	test('GIVEN a component of the panel THEN it carries the revision it showed', () => {
		const action = { ownerId: moderatorId, verb: 'up', revision: 7, stageId: '42', extra: '' } as const;
		expect(decodeVerificationPanelId(contentOf(encodeVerificationPanelId(action)))).toEqual(action);
	});

	test('GIVEN a verb that is not one, or no revision THEN it is refused', () => {
		expect(decodeVerificationPanelId([moderatorId, 'nothing:7:42:'])).toBeNull();
		expect(decodeVerificationPanelId([moderatorId, 'up:-1:42:'])).toBeNull();
		expect(decodeVerificationPanelId([moderatorId, 'up'])).toBeNull();
	});
});

describe('the custom IDs of the members', () => {
	test.each([
		{ verb: 'start', guildId },
		{ verb: 'emoji', rowId: '99', stageId: '3', attempts: 2, index: 4 },
		{ verb: 'ask', rowId: '99', stageId: '3', attempts: 0 },
		{ verb: 'answer', rowId: '99', stageId: '3', attempts: 1 }
	] as const)('GIVEN the component $verb THEN it is read back with the stage and the attempts it was shown for', (action) => {
		const customId = encodeVerificationMemberId(action);
		expect(customId.length).toBeLessThanOrEqual(100);
		expect(decodeVerificationMemberId(contentOf(customId))).toEqual(action);
	});

	test('GIVEN the button of a message the Onboarding posted before the merge THEN it starts the verification', () => {
		expect(decodeVerificationMemberId(contentOf(`onboardingVerify.${guildId}.start`))).toEqual({ verb: 'start', guildId });
	});

	test('GIVEN a challenge the Onboarding showed before the merge, whose ID has no stage THEN it is refused', () => {
		expect(decodeVerificationMemberId(['99', 'emoji:2:4'])).toBeNull();
		expect(decodeVerificationMemberId(['99', 'ask:2'])).toBeNull();
	});
});
