/**
 * The switches of the two modules the verification took the place of: it is on when either was.
 */
const Switches: ReadonlyArray<string> = ['join-guard.enabled', 'onboarding.enabled'];

/**
 * The settings of the Join Guard the verification kept, by the last part of their name.
 */
const KeptJoinGuardSettings = ['direct-message', 'direct-message-content', 'minimum-trust', 'captcha', 'connections', 'shared-bans'] as const;

/**
 * Renames the settings of the Join Guard and of the Onboarding a file exported before they became the verification holds.
 * A setting the file also has under its name of today keeps that value.
 *
 * @param section - The settings of the file, by name.
 */
export function upgradeVerificationSettings(section: ReadonlyMap<string, unknown>): Map<string, unknown> {
	const upgraded = new Map(section);
	const switches = Switches.filter((name) => section.has(name));
	if (switches.length > 0 && !section.has('verification.enabled')) {
		const values = switches.map((name) => section.get(name));
		// A value that is no boolean is kept, for the checks of the import to report:
		upgraded.set('verification.enabled', values.find((value) => typeof value !== 'boolean') ?? values.includes(true));
	}
	for (const name of Switches) {
		upgraded.delete(name);
	}

	for (const name of KeptJoinGuardSettings) {
		const old = `join-guard.${name}`;
		if (!section.has(old)) {
			continue;
		}

		const target = `verification.${name}`;
		if (!section.has(target)) {
			upgraded.set(target, section.get(old));
		}
		upgraded.delete(old);
	}

	return upgraded;
}
