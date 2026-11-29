import { formatUnexpectedErrorDetails, renderUnexpectedError } from '#utils/unexpectedError';
import { MessageFlags } from 'discord-api-types/v10';

const words = {
	title: 'Something went wrong',
	body: "I couldn't complete /whois user.",
	recovery: 'Try again.',
	reportLabel: 'Report ID',
	detailsLabel: 'Technical details'
};

test('an ordinary error explains the failure without inventing a report', () => {
	const result = renderUnexpectedError(words);
	expect(JSON.stringify(result)).toContain(words.body);
	expect(JSON.stringify(result)).not.toContain('Report ID');
	expect(result.flags).toBe(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
	expect(result.allowed_mentions).toEqual({ parse: [] });
});

test('an owner error separates the report and bounded technical detail', () => {
	const result = renderUnexpectedError({ ...words, report: 'event-123', details: 'GatewayError: missing user' });
	expect(JSON.stringify(result)).toContain('event-123');
	expect(JSON.stringify(result)).toContain('GatewayError: missing user');
});

test('diagnostics strip credentials, query strings and code fences and never include a stack', () => {
	const error = new Error('GET https://discord.com/api/webhooks/123/secret?token=hidden ```\nAuthorization: Bearer sensitive');
	error.stack = 'private stack';
	const result = formatUnexpectedErrorDetails(error);
	expect(result).not.toMatch(/secret|hidden|sensitive|```|private stack/);
	expect(result).toContain('Error');
	expect(formatUnexpectedErrorDetails(new Error('x'.repeat(5000))).length).toBeLessThanOrEqual(800);
});
