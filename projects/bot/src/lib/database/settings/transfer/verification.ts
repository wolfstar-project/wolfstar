/**
 * The switches of the two modules the verification took the place of.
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
	if (!section.has('verification.enabled')) {
		upgradeSwitches(section, upgraded);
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

/**
 * Writes whether the verification is on from what an old file says of the two modules.
 *
 * @remarks It follows the migration: on when either module was, and when the Anti-Raid sent members to the checkpoint
 * with the Join Guard off. It is off only when the file says both were, since a file of before the Onboarding knows
 * nothing of it. A value that is no boolean is written as it is, for the checks of the import to report.
 */
function upgradeSwitches(section: ReadonlyMap<string, unknown>, upgraded: Map<string, unknown>) {
	const values = Switches.flatMap((name) => (section.has(name) ? [section.get(name)] : []));
	const invalid = values.find((value) => typeof value !== 'boolean');
	const raidCheckpoint = section.get('anti-raid.enabled') === true && section.get('join-guard.checkpoint') === true;
	if (invalid !== undefined) {
		upgraded.set('verification.enabled', invalid);
	} else if (values.includes(true) || raidCheckpoint) {
		upgraded.set('verification.enabled', true);
	} else if (values.length === Switches.length) {
		upgraded.set('verification.enabled', false);
	}
}
