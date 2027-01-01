/**
 * Why something asked of the verification could not be done. The website reads it from the `error` column of a request,
 * as `<code>: <detail>`, so the codes are a contract with it.
 */
export const VerificationFailureCodes = [
	'InvalidRequest',
	'UnknownGuild',
	'NotMember',
	'Stale',
	'Expired',
	'MissingPermissions',
	'NotAllowed',
	'RoleNotManageable',
	'NoChannel',
	'UnknownChannel',
	'Refused',
	'Failed'
] as const;
export type VerificationFailureCode = (typeof VerificationFailureCodes)[number];

export interface VerificationFailure {
	readonly code: VerificationFailureCode;
	readonly detail: string;
}

export type VerificationResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: VerificationFailure };

export function verificationOk<T>(value: T): VerificationResult<T> {
	return { ok: true, value };
}

export function verificationErr<T = never>(code: VerificationFailureCode, detail: string): VerificationResult<T> {
	return { ok: false, error: { code, detail } };
}
