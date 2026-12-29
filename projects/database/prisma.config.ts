import 'varlock/auto-load';
import { definePrismaConfig } from 'prisma/config';
import { defineConfig as definePostgresConfig, postgres15, postgresDriver } from '@prisma/orm-postgres/config';
import { typedJsonControl } from './src/typed-json/control.js';

export default definePrismaConfig({
	orm: definePostgresConfig({
		contract: {
			path: 'src/contract.prisma',
			// The oldest PostgreSQL a deployed database runs:
			requiredCapabilities: [...postgres15, ...postgresDriver]
		},
		output: 'src/generated/prisma',
		extensions: [typedJsonControl],
		db: {
			connection: process.env['DATABASE_URL'] ?? ''
		}
	})
});
