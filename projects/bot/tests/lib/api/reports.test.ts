import { parseReportActionBody, parseReportClaimBody, parseReportDismissBody, parseReportNoteBody } from '#lib/api/reports';

describe('parseReportActionBody', () => {
	it('reads an action with its options', () => {
		expect(
			parseReportActionBody({
				action: 'timeout',
				duration: ' 2h ',
				reason: 'Spam',
				staffNote: 'Second time',
				notify: true,
				deleteMessage: true
			})
		).toEqual({
			data: { action: 'timeout', duration: '2h', reason: 'Spam', staffNote: 'Second time', notify: true, deleteMessage: true }
		});
	});

	it('reads what is left out as empty and off', () => {
		expect(parseReportActionBody({ action: 'warn' })).toEqual({
			data: { action: 'warn', duration: '', reason: '', staffNote: null, notify: false, deleteMessage: false }
		});
	});

	it('refuses an action a report cannot take', () => {
		expect(parseReportActionBody({ action: 'dismiss' }).errors).toEqual([expect.stringMatching(/^action: /)]);
	});

	it('lists every problem of the body', () => {
		const { errors } = parseReportActionBody({ action: 'ban', reason: 'x'.repeat(501), notify: 'yes' });
		expect(errors).toEqual([expect.stringMatching(/^reason: /), expect.stringMatching(/^notify: /)]);
	});

	it('refuses a body that is not an object', () => {
		expect(parseReportActionBody(['warn']).errors).toEqual(['body: The body must be an object.']);
	});
});

describe('parseReportDismissBody', () => {
	it('reads no body as no option', () => {
		expect(parseReportDismissBody(null)).toEqual({ data: { deleteMessage: false, blockReporter: false } });
	});

	it('reads the options', () => {
		expect(parseReportDismissBody({ deleteMessage: true, blockReporter: true })).toEqual({
			data: { deleteMessage: true, blockReporter: true }
		});
	});

	it('refuses an option that is not a switch', () => {
		expect(parseReportDismissBody({ blockReporter: 1 }).errors).toEqual([expect.stringMatching(/^blockReporter: /)]);
	});
});

describe('parseReportNoteBody', () => {
	it('reads the note, trimmed', () => {
		expect(parseReportNoteBody({ content: '  Seen before  ' })).toEqual({ data: { content: 'Seen before' } });
	});

	it('refuses a blank or missing note', () => {
		expect(parseReportNoteBody({ content: '   ' }).errors).toEqual(['content: Must not be empty.']);
		expect(parseReportNoteBody({}).errors).toEqual(['content: Must not be empty.']);
	});

	it('takes 1000 characters and refuses more', () => {
		expect(parseReportNoteBody({ content: 'x'.repeat(1000) }).data?.content).toHaveLength(1000);
		expect(parseReportNoteBody({ content: 'x'.repeat(1001) }).errors).toEqual([expect.stringMatching(/^content: /)]);
	});

	it('refuses a note that is not a text, and a body that is not an object', () => {
		expect(parseReportNoteBody({ content: 42 }).errors).toEqual(['content: Must be a text.']);
		expect(parseReportNoteBody(null).errors).toEqual(['body: The body must be an object.']);
	});
});

describe('parseReportClaimBody', () => {
	it('reads no body as a claim that takes nothing over', () => {
		expect(parseReportClaimBody(null)).toEqual({ data: { takeOverFrom: null } });
		expect(parseReportClaimBody({})).toEqual({ data: { takeOverFrom: null } });
	});

	it('reads who a take over is confirmed from', () => {
		expect(parseReportClaimBody({ takeOverFrom: '242043489611808769' })).toEqual({ data: { takeOverFrom: '242043489611808769' } });
	});

	it('refuses a take over that does not name a user', () => {
		for (const takeOverFrom of [true, 'yes', 42, '12']) {
			expect(parseReportClaimBody({ takeOverFrom }).errors).toEqual([expect.stringMatching(/^takeOverFrom: /)]);
		}
	});
});
