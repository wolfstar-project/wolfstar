/**
 * The button of the verification messages posted before the Join Guard and the Onboarding became one module, whose
 * custom ID is `onboardingVerify.<guildId>.start`: those messages stay in the channels of the servers, so it is handled
 * as the button of today. See `decodeVerificationMemberId`.
 */
export { UserInteractionHandler } from './verificationMember.ts';
