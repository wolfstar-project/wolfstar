import { Serializer } from '#lib/database';
import type { Awaitable } from '@sapphire/utilities';
import { isTimeFormat, TimeFormats, type TimeFormat } from 'wolfstar-database';

export class UserSerializer extends Serializer<TimeFormat> {
	public parse(input: string, { t, entry }: Serializer.UpdateContext) {
		const value = input.trim().toLowerCase();
		const format = TimeFormats.find((possible) => possible.toLowerCase() === value);
		return format === undefined ? this.error(t('serializers:invalidTimeFormat', { name: entry.name, possibles: TimeFormats })) : this.ok(format);
	}

	public isValid(value: TimeFormat): Awaitable<boolean> {
		return isTimeFormat(value);
	}

	public override stringify(value: TimeFormat, { t }: Serializer.UpdateContext): string {
		return t(`serializers:timeFormat${value}`);
	}
}
