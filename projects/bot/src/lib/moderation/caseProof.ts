import { container } from '@wolfstar/http-framework';
import type { APIAttachment } from 'discord-api-types/v10';

/**
 * The largest proof a moderator gives, 10 MB: what a bot uploads to a guild with no boost.
 */
export const MaximumCaseProofSize = 10 * 1024 * 1024;

/**
 * The hosts Discord serves the attachments of an interaction from.
 */
const AttachmentHosts = new Set(['cdn.discordapp.com', 'media.discordapp.net']);

export type ProofFailureKey =
	| 'commands/case:proofNoChannel'
	| 'commands/case:proofTooLarge'
	| 'commands/case:proofInvalidType'
	| 'commands/case:proofFailed';

/**
 * Whether a file can be the proof of a case: an image or a video the bot can upload again.
 *
 * @returns Why it cannot be, or `null` when it can.
 */
export function getCaseProofProblem(attachment: Pick<APIAttachment, 'size' | 'content_type'>): ProofFailureKey | null {
	if (attachment.size > MaximumCaseProofSize) return 'commands/case:proofTooLarge';
	if (!/^(?:image|video)\//.test(attachment.content_type ?? '')) return 'commands/case:proofInvalidType';
	return null;
}

export type ProofDownload = { ok: true; data: Buffer } | { ok: false; key: ProofFailureKey };

/**
 * The downloads that were made, by file: the proof a moderator gives is read for the direct message of the case and
 * again for the moderation log, which is one download.
 */
const proofDownloads = new WeakMap<APIAttachment, Promise<ProofDownload>>();

/**
 * Downloads the file of a proof from Discord, the one time per file.
 *
 * @returns The bytes, or why the file cannot be a proof.
 */
export function downloadCaseProof(attachment: APIAttachment): Promise<ProofDownload> {
	let download = proofDownloads.get(attachment);
	if (download === undefined) {
		download = readCaseProof(attachment);
		proofDownloads.set(attachment, download);
	}
	return download;
}

async function readCaseProof(attachment: APIAttachment): Promise<ProofDownload> {
	const problem = getCaseProofProblem(attachment);
	if (problem !== null) return { ok: false, key: problem };

	try {
		const url = new URL(attachment.url);
		if (url.protocol !== 'https:' || !AttachmentHosts.has(url.hostname)) return { ok: false, key: 'commands/case:proofFailed' };

		const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
		if (!response.ok) return { ok: false, key: 'commands/case:proofFailed' };

		const data = Buffer.from(await response.arrayBuffer());
		if (data.byteLength > MaximumCaseProofSize) return { ok: false, key: 'commands/case:proofTooLarge' };
		return { ok: true, data };
	} catch (error) {
		container.logger.debug(`[MODERATION] Could not download the proof ${attachment.id}:`, error);
		return { ok: false, key: 'commands/case:proofFailed' };
	}
}
