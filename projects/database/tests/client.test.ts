import { createDatabase } from '../src/client.ts';

describe('database client', () => {
	// Nothing listens there: a write that is let through fails to connect, with another error.
	const db = createDatabase('postgres://localhost:1/none');
	const forms = db.sql.public.AppealForm;

	afterAll(() => db.close());

	test('GIVEN a DELETE or an UPDATE of the SQL builder without a WHERE THEN it is refused', async () => {
		await expect(db.execute(forms.delete().build())).rejects.toThrow('DELETE without a WHERE');
		await expect(db.execute(forms.update({ name: 'form' }).build())).rejects.toThrow('UPDATE without a WHERE');
	});

	test('GIVEN one with a WHERE THEN it is sent', async () => {
		const plan = forms
			.delete()
			.where((form, fns) => fns.eq(form.id, 1n))
			.build();
		await expect(db.execute(plan)).rejects.not.toThrow('without a WHERE');
	});

	test('GIVEN a write of the ORM without a filter THEN it is refused', async () => {
		await expect(async () => await db.orm.public.AppealForm.where({}).deleteAll()).rejects.toMatchObject({ code: 'ORM.WHERE_MISSING' });
	});
});
