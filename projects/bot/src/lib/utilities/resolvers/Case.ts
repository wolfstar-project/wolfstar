import type { ModerationManager } from '#lib/moderation';
import { getModeration } from '#utils/functions';
import { err, ok, type Result } from '@sapphire/result';
import { isCaseHash } from 'wolfstar-database';
import { UserError } from '@wolfstar/http-framework';
import type { GuildResolvable } from '@wolfstar/plugin-gateway';
import type { AnyNamespace, TFunction } from '@wolfstar/plugin-i18next';

const IntegerPattern = /^-?\d+$/;

export async function resolveCaseId(parameter: string, t: TFunction<AnyNamespace>, guild: GuildResolvable): Promise<Result<number, UserError>> {
	const maximum = await (await getModeration(guild)).getCurrentId();
	if (maximum === 0) return err(new UserError({ identifier: 'arguments:caseNoEntries' }));

	const latestOptions = t('arguments:caseLatestOptions', { returnObjects: true }) as unknown as readonly string[];
	if (latestOptions.includes(parameter)) return ok(maximum);

	if (!IntegerPattern.test(parameter)) return err(new UserError({ identifier: 'arguments:caseUnknownEntry', context: { parameter } }));

	const value = Number(parameter);
	if (value < 1) return err(new UserError({ identifier: 'arguments:integerTooSmall', context: { parameter, minimum: 1, maximum } }));
	if (value > maximum) return err(new UserError({ identifier: 'arguments:integerTooLarge', context: { parameter, minimum: 1, maximum } }));

	return ok(value);
}

export async function resolveCase(
	parameter: string,
	t: TFunction<AnyNamespace>,
	guild: GuildResolvable
): Promise<Result<ModerationManager.Entry, UserError>> {
	// The ID of a case starts with a letter, so it is never the number of one:
	if (isCaseHash(parameter)) {
		const entry = await (await getModeration(guild)).fetchByHash(parameter);
		return entry ? ok(entry) : err(new UserError({ identifier: 'arguments:caseUnknownEntry', context: { parameter } }));
	}

	const result = await resolveCaseId(parameter, t, guild);
	return result.match({
		ok: async (value) => {
			const entry = await (await getModeration(guild)).fetch(value);
			return entry ? ok(entry) : err(new UserError({ identifier: 'arguments:caseUnknownEntry', context: { parameter } }));
		},
		err: (error) => err(error)
	});
}
