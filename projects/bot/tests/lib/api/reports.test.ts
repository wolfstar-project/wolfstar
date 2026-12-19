import { parseReportActionBody, parseReportDismissBody } from '#lib/api/reports';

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
