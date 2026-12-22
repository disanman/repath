/**
 * The schemas as they are sent. Every agent reads all of them before it does
 * anything, so they are said the short way: same meaning, fewer words.
 */

import { z } from 'zod';
import { BRIEF } from '../core/language';

type Json = Record<string, unknown>;

/** `schema` in JSON Schema. */
export function jsonOf(schema: z.ZodType, io: 'input' | 'output'): Json {
	const json = shorter(z.toJSONSchema(schema, { io }) as Json, io);
	// The dialect is the one MCP takes a schema to be in when it does not say.
	delete json.$schema;
	return json;
}

function shorter(schema: Json, io: 'input' | 'output'): Json {
	const inner = (value: unknown) => shorter(value as Json, io);
	const made: Json = {};
	for (const [key, value] of Object.entries(schema)) {
		// Every name in JSON is a string, and every whole number sent is a safe one.
		if (key === 'propertyNames' && isPlain(value as Json, 'string')) continue;
		if (key === 'maximum' && value === Number.MAX_SAFE_INTEGER) continue;
		// A guard against a text of megabytes. Nobody writes a value to a length.
		if (key === 'maxLength') continue;
		// That an answer has nothing else in it is of no use to who reads it.
		if (key === 'additionalProperties' && value === false && io === 'output') continue;
		if (key === 'properties') {
			made[key] = Object.fromEntries(Object.entries(value as Json).map(([name, of]) => [name, inner(of)]));
		} else if (key === 'items' || (key === 'additionalProperties' && typeof value === 'object')) {
			made[key] = inner(value);
		} else if (key === 'anyOf') {
			made[key] = (value as Json[]).map(inner);
		} else made[key] = value;
	}
	const { anyOf, ...rest } = made;
	const one = anyOf ? merged(anyOf as Json[]) : null;
	const whole = one ? { ...one, ...rest } : made;
	return whole[BRIEF] ? { type: whole.type, description: whole.description } : whole;
}

const isPlain = (schema: Json, type: string) => Object.keys(schema).length === 1 && schema.type === type;

/**
 * Alternatives as one schema, or null. Of different types they are, since a
 * keyword such as `maxLength` or `properties` is only about its own type.
 */
function merged(options: Json[]): Json | null {
	const types = options.flatMap(({ type }) => type ?? []) as string[];
	const apart = options.every(({ type }) => type !== undefined) && new Set(types).size === types.length;
	const listed = options.filter((option) => 'enum' in option);
	if (!apart || options.some((option) => 'anyOf' in option)) return null;
	// `enum` is about every type, so null has to be in the list too.
	if (listed.length > 0 && !(options.length === 2 && options.some((option) => isPlain(option, 'null')))) return null;
	const all = Object.assign({}, ...options, { type: types }) as Json;
	return listed.length > 0 ? { ...all, enum: [...(all.enum as unknown[]), null] } : all;
}
