import type { ProjectionExpr } from '@prisma/orm-family-sql/relational-core/ast';
import { CastExpr } from '@prisma/orm-family-sql/relational-core/ast';
import type { CodecCallContext, CodecInstanceContext, DataTypeValue } from '@prisma/orm-framework/components/codec';
import { CodecImpl } from '@prisma/orm-framework/components/codec';
import type { JsonValue } from '@prisma/orm-framework/contract/types';
import { PostgresCodecDescriptor, definePostgresCodecs } from '@prisma/orm-target-postgres/target/codec-descriptor';
import { pgJsonb } from '@prisma/orm-target-postgres/target/data-types';

/**
 * Adapted from `prisma-orm-extension-typed-json`, MIT License, Copyright (c) 2026 Omar Dulaimi (see `LICENSE`). The package stopped at
 * the release candidate 5 of Prisma 8, so the part the contract uses lives here.
 */

/**
 * The ID the contract, its migrations and the contract of the website store: it cannot change.
 */
export const TypedJsonCodecId = 'typed/json@1' as const;

/**
 * The parameter of a `typed.<Name>` column: the TypeScript type of what it holds.
 */
export interface TypedJsonParams {
	readonly tsType: string;
}

/**
 * A global name such as `PrismaJson.AppealAnswers`, which is written as it is in the emitted `contract.d.ts`: anything
 * else could break the file, or name something it does not import.
 */
const TypeNamePattern = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

type ParamsSchema = PostgresCodecDescriptor<TypedJsonParams>['paramsSchema'];

const paramsSchema: ParamsSchema = {
	'~standard': {
		version: 1,
		vendor: 'wolfstar-database',
		validate(value) {
			const tsType = (value as Partial<TypedJsonParams> | null)?.tsType;
			if (typeof tsType === 'string' && TypeNamePattern.test(tsType)) {
				return { value: { tsType } };
			}

			return { issues: [{ message: 'tsType must be the name of a global type, such as PrismaJson.AppealAnswers', path: ['tsType'] }] };
		}
	}
};

/**
 * A `jsonb` value whose type is only known to TypeScript: it is not checked when it is read nor when it is written.
 */
export class TypedJsonCodec extends CodecImpl<typeof TypedJsonCodecId, readonly ['equality'], string | JsonValue, JsonValue> {
	public constructor(descriptor: TypedJsonDescriptor) {
		super(descriptor, pgJsonb);
	}

	public async toWire(value: JsonValue, _ctx: CodecCallContext): Promise<string> {
		return JSON.stringify(value);
	}

	public async fromWire(wire: string | JsonValue, _ctx: CodecCallContext): Promise<JsonValue> {
		return typeof wire === 'string' ? (JSON.parse(wire) as JsonValue) : wire;
	}

	public toDataTypeValue(value: JsonValue): DataTypeValue {
		return this.dataTypeValueOf(value);
	}

	public fromDataTypeValue(value: DataTypeValue): JsonValue {
		return value.value;
	}
}

export class TypedJsonDescriptor extends PostgresCodecDescriptor<TypedJsonParams> {
	public override readonly codecId = TypedJsonCodecId;
	public override readonly dataType = pgJsonb.id;
	public override readonly jsonType = 'any' as const;
	public override readonly traits = ['equality'] as const;
	public override readonly paramsSchema: ParamsSchema = paramsSchema;

	public override renderOutputType(params: TypedJsonParams): string {
		return params.tsType;
	}

	public override factory(_params: TypedJsonParams): (ctx: CodecInstanceContext) => TypedJsonCodec {
		return () => new TypedJsonCodec(this);
	}

	/** The text of the document, which `fromWire` parses as it does in a row: a document that is a string would come without its quotes. */
	protected override jsonProjection(expression: ProjectionExpr): ProjectionExpr {
		return CastExpr.as(expression, 'text');
	}
}

export const codecDescriptors = definePostgresCodecs([new TypedJsonDescriptor()]);
