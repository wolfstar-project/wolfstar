import { renderWhoisProfile, type WhoisIdentity, type WhoisList, type WhoisSection } from './profile';

type MemberProfile = WhoisIdentity & { kind: 'member'; account: string; joined: string; roles: WhoisList; permissions?: WhoisSection };
type UserProfile = WhoisIdentity & { kind: 'user'; account: string };

export function renderWhoisUser(data: MemberProfile | UserProfile) {
	const sections: WhoisSection[] = [{ kind: 'text', text: data.account }];
	if (data.kind === 'member') {
		sections.push({ kind: 'text', text: data.joined }, { kind: 'list', ...data.roles });
		if (data.permissions) sections.push(data.permissions);
	}
	return renderWhoisProfile({ ...data, sections });
}

export function renderWhoisServer(data: WhoisIdentity & { facts: readonly string[]; roles: WhoisList }) {
	return renderWhoisProfile({
		...data,
		sections: [
			...data.facts.map((text) => ({ kind: 'text' as const, text })),
			{ kind: 'list', ...data.roles, maxEntries: data.roles.entries.length > 15 ? 14 : 15 }
		]
	});
}

export function renderWhoisRole(data: WhoisIdentity & { facts: string; permissions: WhoisList }) {
	return renderWhoisProfile({
		...data,
		sections: [
			{ kind: 'text', text: data.facts },
			{ kind: 'list', ...data.permissions, separator: '\n' }
		]
	});
}

export function renderWhoisChannel(data: WhoisIdentity & { facts: readonly string[]; topic?: { title: string; text: string } }) {
	return renderWhoisProfile({
		...data,
		ephemeral: true,
		sections: [{ kind: 'text', text: data.facts.join('\n') }, ...(data.topic ? [{ kind: 'text' as const, ...data.topic }] : [])]
	});
}

type EmojiProfile = WhoisIdentity & ({ kind: 'unicode'; codePoints: string } | { kind: 'custom'; facts: readonly string[]; roles?: WhoisList });
export function renderWhoisEmoji(data: EmojiProfile) {
	const sections: WhoisSection[] =
		data.kind === 'unicode'
			? [{ kind: 'text', text: data.codePoints }]
			: [{ kind: 'text', text: data.facts.join('\n') }, ...(data.roles ? [{ kind: 'list' as const, ...data.roles }] : [])];
	return renderWhoisProfile({ ...data, sections });
}
