import { BitField, enumToObject } from '@sapphire/bitfield';
import { objectEntries, omitKeysFromObject } from '@sapphire/utilities';
import { GuildSystemChannelFlags, PermissionFlagsBits } from 'discord-api-types/v10';

export const PermissionsBits = new BitField(omitKeysFromObject(PermissionFlagsBits, 'ManageEmojisAndStickers'));
export const PermissionsBitsList = objectEntries(PermissionsBits.flags);
export function toPermissionsArray(bits: bigint) {
	return PermissionsBits.toArray(bits);
}

// `None` (0) is no flag: a bit field rejects a zero value.
export const SystemChannelFlag = new BitField(omitKeysFromObject(enumToObject(GuildSystemChannelFlags), 'None'));
export const SystemChannelFlagList = objectEntries(SystemChannelFlag.flags);
export function toChannelsArray(bits: number) {
	return SystemChannelFlag.toArray(bits);
}
