import { decodeAntiNukeIncidentAction, encodeAntiNukeIncidentId, formatAntiNukeSeconds } from '#lib/moderation/antinuke/render';
import { decodeCustomIdContent } from '@wolfstar/http-framework-utilities';

describe('the custom IDs of an incident', () => {
	test('GIVEN the ID of a button THEN its verb and its incident are read back', () => {
		const customId = encodeAntiNukeIncidentId('1', 'giveBack', '42');
		// The framework splits the ID on its dots, and hands the handler of the first part the others:
		const [name, ...content] = customId.split('.');
		const decoded = decodeCustomIdContent(content);

		expect(name).toBe('antinuke');
		expect(decoded?.sessionId).toBe('1');
		expect(decodeAntiNukeIncidentAction(decoded!.action)).toEqual({ verb: 'giveBack', incidentId: '42' });
	});

	test('GIVEN an action that is not one of a button THEN nothing is read', () => {
		expect(decodeAntiNukeIncidentAction('ban:42')).toBeNull();
		expect(decodeAntiNukeIncidentAction('dismiss:abc')).toBeNull();
		expect(decodeAntiNukeIncidentAction('dismiss:42:1')).toBeNull();
	});
});

describe('formatAntiNukeSeconds', () => {
	test('GIVEN a number of seconds THEN it is written in the largest unit it is a whole number of', () => {
		expect(formatAntiNukeSeconds(90)).toBe('90s');
		expect(formatAntiNukeSeconds(300)).toBe('5m');
		expect(formatAntiNukeSeconds(7200)).toBe('2h');
		expect(formatAntiNukeSeconds(86_400)).toBe('1d');
	});
});
