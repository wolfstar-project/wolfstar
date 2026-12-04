import { envParseString } from '@wolfstar/env-utilities';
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

const DefaultCdnUrl = 'https://cdn.wolfstar.rocks';

/**
 * The types the CDN stores (`PROOF_CONTENT_TYPES` of wolfstar-project/cdn). A moderator may give any image or video,
 * `image/svg+xml` included, which can carry script: only these go to the CDN, and the CDN refuses the rest itself.
 */
const UploadableProofTypes = new Set([
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/avif',
	'video/mp4',
	'video/webm',
	'video/quicktime'
]);

const hasBytes = (data: Buffer, offset: number, bytes: readonly number[]) => bytes.every((byte, index) => data[offset + index] === byte);
const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

/**
 * Whether the first bytes of a file are those of the type it declares: Discord keeps the type the uploader chose, so the
 * bytes are the only thing that says what a file is.
 */
const SignatureOfProofType: ReadonlyMap<string, (data: Buffer) => boolean> = new Map([
	['image/png', (data) => hasBytes(data, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
	['image/jpeg', (data) => hasBytes(data, 0, [0xff, 0xd8, 0xff])],
	['image/gif', (data) => hasBytes(data, 0, ascii('GIF8'))],
	['image/webp', (data) => hasBytes(data, 0, ascii('RIFF')) && hasBytes(data, 8, ascii('WEBP'))],
	['image/avif', (data) => hasBytes(data, 4, ascii('ftyp'))],
	['video/mp4', (data) => hasBytes(data, 4, ascii('ftyp'))],
	['video/quicktime', (data) => hasBytes(data, 4, ascii('ftyp')) || hasBytes(data, 4, ascii('moov')) || hasBytes(data, 4, ascii('wide'))],
	['video/webm', (data) => hasBytes(data, 0, [0x1a, 0x45, 0xdf, 0xa3])]
]);

/**
 * The key `POST /proofs` of the CDN gives a file: 128 random bits and the extension of its type.
 */
const UploadedProofKey = /^proofs\/[a-f0-9]{32}\.[a-z0-9]{1,5}$/;

/**
 * Where a proof is uploaded to, from `CDN_UPLOAD_TOKEN`, `CDN_UPLOAD_URL` and `CDN_URL`, or `null` when there is no token.
 */
export function getProofUploadConfig(): { uploadUrl: string; publicUrl: string; token: string } | null {
	const token = envParseString('CDN_UPLOAD_TOKEN', '');
	if (!token) return null;

	const publicUrl = envParseString('CDN_URL', DefaultCdnUrl).replace(/\/+$/, '');
	const uploadUrl = envParseString('CDN_UPLOAD_URL', publicUrl).replace(/\/+$/, '');

	// The token and the file never travel in the clear: a host that is not https turns uploads off.
	if (!uploadUrl.startsWith('https://') || !publicUrl.startsWith('https://')) {
		container.logger.warn('[MODERATION] CDN_URL and CDN_UPLOAD_URL must be https links, so proofs are not uploaded');
		return null;
	}
	return { uploadUrl, publicUrl, token };
}

/**
 * Uploads the file of a proof to the CDN, which keeps it under a link nobody can guess, long after the link of the file
 * of the interaction stopped working.
 *
 * @returns The link of the file, `null` when uploads are off or the CDN did not take the file: the caller sends the file
 * itself then. The token is never logged.
 */
export async function uploadCaseProof(data: Buffer, contentType: string | undefined): Promise<string | null> {
	const config = getProofUploadConfig();
	if (config === null || contentType === undefined || !UploadableProofTypes.has(contentType)) return null;
	if (SignatureOfProofType.get(contentType)?.(data) !== true) return null;

	try {
		const response = await fetch(`${config.uploadUrl}/proofs`, {
			method: 'POST',
			headers: { authorization: `Bearer ${config.token}`, 'content-type': contentType, 'content-length': String(data.byteLength) },
			body: new Uint8Array(data),
			signal: AbortSignal.timeout(15_000)
		});
		if (response.status !== 201) {
			container.logger.warn(`[MODERATION] The CDN did not take the proof (${response.status})`);
			return null;
		}

		const { key } = (await response.json()) as { key?: unknown };
		if (typeof key !== 'string' || !UploadedProofKey.test(key)) {
			container.logger.warn('[MODERATION] The CDN returned an invalid proof key');
			return null;
		}
		return `${config.publicUrl}/${key}`;
	} catch (error) {
		container.logger.warn(`[MODERATION] Could not upload the proof to the CDN: ${(error as Error)?.name}`);
		return null;
	}
}
