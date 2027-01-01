import {
	getVerificationPageUrl,
	getVerificationStageUrl,
	renderVerificationDirectMessage,
	renderVerificationNotice,
	renderVerificationNoticeUpdate
} from '#lib/verification/render';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';
import { ButtonStyle, ComponentType } from 'discord-api-types/v10';
import { guildId } from './fixtures';

describe('renderVerificationNotice', () => {
	test('GIVEN the link to the captcha THEN the button opens the verification page of the guild', () => {
		const url = getVerificationPageUrl(guildId);
		const notice = renderVerificationNotice('Pass the captcha.', { kind: 'Link', label: 'Open the captcha', url });

		expect(url).toMatch(new RegExp(`^https?://[^/]+/verify/${guildId}$`));
		expect(notice.components).toEqual([
			{
				type: ComponentType.ActionRow,
				components: [{ type: ComponentType.Button, style: ButtonStyle.Link, label: 'Open the captcha', url }]
			}
		]);
	});

	test('GIVEN an action THEN the button is one of the bot, in the notice and in its update', () => {
		const button = { kind: 'Action', label: 'Continue', customId: 'verificationMember.start' } as const;
		const expected = { type: ComponentType.Button, style: ButtonStyle.Primary, label: 'Continue', custom_id: 'verificationMember.start' };

		expect(renderVerificationNotice('Next.', button).components[0]?.components).toEqual([expected]);
		expect(renderVerificationNoticeUpdate('Next.', button).components?.[1]).toEqual({ type: ComponentType.ActionRow, components: [expected] });
	});
});

describe('getVerificationStageUrl', () => {
	const message = { channelId: '700', messageId: '701' };

	test('GIVEN a stage the website serves THEN the member is sent to its page', () => {
		expect(getVerificationStageUrl(guildId, { challenge: 'Trust' }, message)).toBe(getVerificationPageUrl(guildId));
		expect(getVerificationStageUrl(guildId, { challenge: 'Captcha' }, message)).toBe(getVerificationPageUrl(guildId));
	});

	test('GIVEN a stage passed in Discord THEN the member is sent to the message, or to the page when it is not posted', () => {
		expect(getVerificationStageUrl(guildId, { challenge: 'Button' }, message)).toBe(`https://discord.com/channels/${guildId}/700/701`);
		expect(getVerificationStageUrl(guildId, { challenge: 'Button' }, { channelId: null, messageId: null })).toBe(getVerificationPageUrl(guildId));
	});
});

describe('renderVerificationDirectMessage', () => {
	const t: TFunction<AnyNamespace> = ((key: string, options?: { url?: string }) =>
		options?.url === undefined ? key : `${key} ${options.url}`) as never;
	const base = { server: 'Server', content: null, verifyUrl: null, appealUrl: null };

	test('GIVEN a member who is held THEN the message says where to pass the stage', () => {
		const text = renderVerificationDirectMessage(t, { ...base, outcome: 'Held', verifyUrl: 'https://example.com/verify' });
		expect(text).toBe('events/verification:directMessageStopped\n\nevents/verification:directMessageHeld https://example.com/verify');
	});

	test('GIVEN the text of the server THEN its name takes the place of {server}, and what was done follows', () => {
		const text = renderVerificationDirectMessage(t, { ...base, content: 'Hi from {server}', outcome: 'Kicked' });
		expect(text).toBe('Hi from Server\n\nevents/verification:directMessageKicked');
	});

	test('GIVEN a banned member of a server that takes appeals THEN the link of the appeal is last', () => {
		const text = renderVerificationDirectMessage(t, { ...base, outcome: 'Banned', appealUrl: 'https://example.com/appeal' });
		expect(text.split('\n\n').at(-1)).toBe('events/verification:directMessageAppeal https://example.com/appeal');
	});
});
